import { useEditor } from '../store/projectStore';
import { isAudible, mixOf, useMixer } from '../store/mixerStore';
import { recordingAlignSec, type VoiceRecording } from '../types/playback';
import type { VoiceTrack } from '../types/score';
import { instrumentOf } from '../lib/instruments';
import { getAudioContext, outputLatency, resumeAudio } from './context';
import { buildTimeline, firstSlotStart, lastSlotEnd, positionAt, type SongTimeline } from './timeline';
import { unwarpSec, warpSec } from './holds';
import { dbAt, dbToGain, fpSettleDb, stressPeakDb } from '../lib/dynamics';
import { isSamulPreset } from '../samulnori/strokes';
import { createGuideVoice, scheduleClick, type GuideVoice } from './guideInstruments';
import { listPresets, parseSoundFont, pickDefaultPreset, presetForProgram, SoundFontPlayer } from './soundfont';
import { OverdubRecorder } from './recorder';
import { uid } from '../lib/factory';
import { useTools } from '../store/toolsStore';
import { levelGainDb } from '../types/dsp';
import { processedCache } from '../dsp/processedCache';
import { t as tr } from '../i18n';

/**
 * Transport engine: master clock, lookahead scheduler, mixer graph, overdub
 * recording and video sync. It is independent of React; UI reads it through
 * getPlayhead() inside requestAnimationFrame and through the mixer store.
 *
 * Graph per voice:
 *   guide voice -> dyn -> stress -> midiIn --\
 *                                            > out (volume x audible) -> bus -> master -> speakers
 *   take buffer -> recIn -------------------/   (recIn = source switch x auto-level gain)
 *
 * dyn = the part's dynamics curve (levels, hairpins), stress = accents / sf / fp
 * of single notes; both are automated during playback and sit at 1 otherwise.
 *
 * master -> limiter (optional) -> speakers. Take buffers are the corrected
 * version from processedCache when one exists for that exact take.
 */

const LOOKAHEAD_SEC = 0.25;
const TICK_MS = 25;
const START_DELAY_SEC = 0.12;
const MIN_TAKE_SEC = 0.3;

interface Channel {
  /** Score dynamics (levels and hairpins), automated during playback; 1 = mf. */
  dyn: GainNode;
  /** Emphasis of single notes (accent, sf, sfz, fp), on top of dyn. */
  stress: GainNode;
  midiIn: GainNode;
  recIn: GainNode;
  out: GainNode;
  voice: GuideVoice | null;
  voiceKey: string;
}

interface Click {
  sec: number;
  accent: boolean;
  countIn: boolean;
}

class TransportEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private limiter!: DynamicsCompressorNode;
  private limiterOn: boolean | null = null;
  /** Ramped to 0 on stop so already-scheduled guide notes do not ring on. */
  private bus!: GainNode;
  private clickOut!: GainNode;
  private channels = new Map<string, Channel>();

  private timeline: SongTimeline | null = null;
  private running = false;
  private fromSec = 0;
  private loopEndSec: number | null = null;
  private loopStartMeasure = 0;
  private loopRemaining = 1;
  private countInBeatsCount = 0;
  private testPaused = false;
  private pendingRecorderResume = false;
  private resumeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Song time (s) of the first recorded sample; kept across test pause/resume. */
  private recordStartSongSec = 0;
  private songStartCtx = 0;
  private noteIndex = new Map<string, number>();
  private clicks: Click[] = [];
  private clickIndex = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private raf = 0;
  private restSec = 0;
  /** Bumped by stop() so a start() still awaiting setup knows it was cancelled. */
  private session = 0;

  private decoded = new Map<string, AudioBuffer>();
  private takeSources = new Map<string, { src: AudioBufferSourceNode; rec: VoiceRecording }>();
  private videos = new Map<string, HTMLVideoElement>();

  private soundfont: SoundFontPlayer | null = null;
  private recorder: OverdubRecorder | null = null;
  private recordTrackId: string | null = null;
  private recordStartCtx = 0;

  constructor() {
    useMixer.subscribe((s, prev) => {
      if (s.mixes !== prev.mixes || s.mode !== prev.mode || s.recordingTrackId !== prev.recordingTrackId) this.applyMix();
      if (s.recordings !== prev.recordings) this.onRecordingsChanged();
    });
    useEditor.subscribe((s, prev) => {
      if (s.activeTrackId !== prev.activeTrackId || s.project.tracks !== prev.project.tracks) this.applyMix();
      // A voice switched to a sound the SoundFont has not decoded yet.
      if (s.project.tracks !== prev.project.tracks && this.soundfont && soundKey(s.project.tracks) !== soundKey(prev.project.tracks)) {
        void this.prepareUsedPresets();
      }
    });
    useTools.subscribe((s, prev) => {
      if (s.level !== prev.level || s.levels !== prev.levels) this.applyMix();
    });
    // A new or removed correction swaps the buffer of a take that is playing.
    processedCache.subscribe((trackId) => {
      const playing = this.takeSources.get(trackId);
      if (!playing || !this.running) return;
      this.stopTake(trackId);
      this.startTake(trackId, playing.rec);
    });
  }

  /* ---------------------------------------------------------------- */
  /* Graph                                                             */
  /* ---------------------------------------------------------------- */

  private ensureGraph(): AudioContext {
    if (this.ctx) return this.ctx;
    const ctx = getAudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    // Fast, high-ratio compressor used as an output limiter against clipping.
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.12;
    this.limiter.connect(ctx.destination);
    this.wireOutput();
    this.bus = ctx.createGain();
    this.bus.connect(this.master);
    this.clickOut = ctx.createGain();
    this.clickOut.gain.value = 0.5;
    this.clickOut.connect(this.master);
    return ctx;
  }

  private wireOutput() {
    const on = useTools.getState().level.limiter;
    if (!this.ctx || on === this.limiterOn) return;
    this.limiterOn = on;
    this.master.disconnect();
    this.master.connect(on ? this.limiter : this.ctx.destination);
  }

  /** Linear auto-level gain for a voice's current take (1 when off or not measured yet). */
  private levelGain(trackId: string, rec: VoiceRecording | undefined): number {
    const t = useTools.getState();
    const lv = t.levels[trackId];
    if (!t.level.autoLevel || !rec || !lv || lv.recordingId !== rec.id) return 1;
    return Math.pow(10, levelGainDb(lv, t.level.targetDbfs) / 20);
  }

  /** SoundFont preset a voice plays (its instrument, else the panel's fallback preset). */
  private presetFor(track: VoiceTrack): number {
    const g = useMixer.getState().guide;
    if (g.kind !== 'soundfont') return -1;
    return presetForProgram(g.presets, instrumentOf(track), g.presetIndex);
  }

  /** Decodes the samples of every preset the voices use, so playback never waits on decoding. */
  private async prepareUsedPresets() {
    const player = this.soundfont;
    if (!player) return;
    const jobs = new Map<number, { low: number; high: number }>();
    const probes: [number, number][] = [];
    for (const t of useEditor.getState().project.tracks) {
      if (t.clef === 'percussion') continue;
      const p = this.presetFor(t);
      if (p < 0) continue;
      const r = t.range ?? { low: 36, high: 84 };
      probes.push([p, t.range ? Math.round((t.range.low + t.range.high) / 2) : 64]);
      const cur = jobs.get(p);
      jobs.set(p, { low: Math.min(cur?.low ?? 127, r.low - 12), high: Math.max(cur?.high ?? 0, r.high + 12) });
    }
    useMixer.setState({ guideLoading: true });
    try {
      await Promise.all([...jobs].map(([p, r]) => player.prepare(p, Math.max(0, r.low), Math.min(127, r.high))));
      // Loudness of each voice's sound, so the guide voices can be matched (guideInstruments.ts).
      await Promise.all(probes.map(([p, m]) => player.measureLevel(p, m).catch(() => 0)));
    } finally {
      useMixer.setState({ guideLoading: false });
    }
  }

  private channel(trackId: string, track: VoiceTrack): Channel {
    const clef = track.clef;
    const ctx = this.ensureGraph();
    let ch = this.channels.get(trackId);
    if (!ch) {
      ch = {
        dyn: ctx.createGain(),
        stress: ctx.createGain(),
        midiIn: ctx.createGain(),
        recIn: ctx.createGain(),
        out: ctx.createGain(),
        voice: null,
        voiceKey: '',
      };
      ch.dyn.connect(ch.stress).connect(ch.midiIn);
      ch.midiIn.connect(ch.out);
      ch.recIn.connect(ch.out);
      ch.out.connect(this.bus);
      this.channels.set(trackId, ch);
    }
    const g = useMixer.getState().guide;
    const program = instrumentOf(track);
    const preset = this.presetFor(track);
    const key = `${clef}|${isSamulPreset(track.preset) ? track.preset : ''}|${g.kind === 'soundfont' ? `${g.name}:${preset}` : `synth:${program}`}`;
    if (ch.voiceKey !== key) {
      ch.voice?.dispose();
      ch.voice = createGuideVoice(
        clef,
        ch.dyn,
        this.soundfont && g.kind === 'soundfont' ? { player: this.soundfont, preset } : null,
        program,
        track.range ? Math.round((track.range.low + track.range.high) / 2) : 64,
        track.preset,
      );
      ch.voiceKey = key;
    }
    return ch;
  }

  /** Pushes volume / mute / solo / mode / source state into the gain nodes. */
  private applyMix() {
    if (!this.ctx) return;
    this.wireOutput();
    const now = this.ctx.currentTime;
    const m = useMixer.getState();
    const ed = useEditor.getState();
    const ids = ed.project.tracks.map((t) => t.id);
    for (const t of ed.project.tracks) {
      const ch = this.channel(t.id, t);
      const mix = mixOf(m, t.id);
      const audible = isAudible(t.id, m, ed.activeTrackId, ids);
      const useTake = mix.source === 'recording' && !!m.recordings[t.id];
      ch.out.gain.setTargetAtTime(audible ? mix.volume : 0, now, 0.015);
      ch.midiIn.gain.setTargetAtTime(useTake ? 0 : 1, now, 0.01);
      ch.recIn.gain.setTargetAtTime(useTake ? this.levelGain(t.id, m.recordings[t.id]) : 0, now, 0.01);
    }
    for (const [id, ch] of this.channels) {
      if (!ids.includes(id)) {
        ch.voice?.dispose();
        ch.out.disconnect();
        this.channels.delete(id);
      }
    }
  }

  private shouldScheduleMidi(trackId: string): boolean {
    const m = useMixer.getState();
    const ed = useEditor.getState();
    const mix = mixOf(m, trackId);
    if (mix.source === 'recording' && m.recordings[trackId]) return false;
    return isAudible(trackId, m, ed.activeTrackId, ed.project.tracks.map((t) => t.id));
  }

  /* ---------------------------------------------------------------- */
  /* Takes                                                             */
  /* ---------------------------------------------------------------- */

  /** Original take audio, decoded once and cached per take id. */
  decodeTake(rec: VoiceRecording): Promise<AudioBuffer | null> {
    return this.decode(rec);
  }

  /** Corrected audio when it belongs to this exact take, otherwise the original. */
  private bufferFor(rec: VoiceRecording): AudioBuffer | undefined {
    const p = processedCache.get(rec.trackId);
    if (p && p.recordingId === rec.id) return p.buffer;
    return this.decoded.get(rec.id);
  }

  private async decode(rec: VoiceRecording): Promise<AudioBuffer | null> {
    const hit = this.decoded.get(rec.id);
    if (hit) return hit;
    try {
      const buf = await this.ensureGraph().decodeAudioData(await rec.audioBlob.arrayBuffer());
      this.decoded.set(rec.id, buf);
      return buf;
    } catch (err) {
      console.warn('Could not decode take', err);
      return null;
    }
  }

  private onRecordingsChanged() {
    const recs = useMixer.getState().recordings;
    const live = new Set(Object.values(recs).map((r) => r.id));
    for (const id of this.decoded.keys()) if (!live.has(id)) this.decoded.delete(id);
    // Restart takes whose sync offset changed (or that were removed) while playing.
    for (const [trackId, { rec }] of this.takeSources) {
      if (recs[trackId] !== rec) {
        this.stopTake(trackId);
        const next = recs[trackId];
        if (!this.running || !next) continue;
        if (this.bufferFor(next)) this.startTake(trackId, next);
        else {
          // Another kept take was chosen while playing: decode it, then join in.
          const session = this.session;
          void this.decode(next).then(() => {
            if (this.running && session === this.session && useMixer.getState().recordings[trackId] === next && !this.takeSources.has(trackId)) {
              this.startTake(trackId, next);
            }
          });
        }
      }
    }
    this.syncVideos();
  }

  private startTake(trackId: string, rec: VoiceRecording) {
    const ctx = this.ctx;
    const buf = this.bufferFor(rec);
    if (!ctx || !buf || trackId === this.recordTrackId) return;
    const track = useEditor.getState().project.tracks.find((t) => t.id === trackId);
    if (!track) return;
    const ch = this.channel(trackId, track);
    const refCtx = Math.max(ctx.currentTime + 0.03, this.songStartCtx);
    const takeTime = this.fromSec + (refCtx - this.songStartCtx) - recordingAlignSec(rec);
    if (takeTime >= buf.duration) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ch.recIn);
    if (takeTime < 0) src.start(refCtx - takeTime, 0);
    else src.start(refCtx, takeTime);
    this.takeSources.set(trackId, { src, rec });
  }

  private stopTake(trackId: string) {
    const t = this.takeSources.get(trackId);
    if (!t) return;
    try {
      t.src.stop();
    } catch {
      /* not started */
    }
    t.src.disconnect();
    this.takeSources.delete(trackId);
  }

  /* ---------------------------------------------------------------- */
  /* Transport                                                         */
  /* ---------------------------------------------------------------- */

  /** Song position (s) the listener currently hears, or null when stopped. */
  getPlayheadSec(): number | null {
    if (!this.running || !this.ctx) return null;
    return this.fromSec + (this.ctx.currentTime - outputLatency(this.ctx) - this.songStartCtx);
  }

  /**
   * Song position the listener was hearing at an AudioContext time (e.g. the capture
   * time of a microphone sample), or null when stopped.
   */
  songSecAtCtx(ctxTime: number): number | null {
    if (!this.running || !this.ctx) return null;
    return this.fromSec + (ctxTime - outputLatency(this.ctx) - this.songStartCtx);
  }

  getPlayhead(): { measureIndex: number; tick: number } | null {
    const paused = useMixer.getState().pausedSec;
    if (!this.running && paused !== null && this.timeline) return positionAt(this.timeline, paused);
    const sec = this.getPlayheadSec();
    if (sec === null || !this.timeline) return null;
    return positionAt(this.timeline, Math.max(this.fromSec, sec));
  }

  isRunning() {
    return this.running;
  }

  /** Plays from the start of a bar, discarding any paused position. */
  async play(fromMeasure: number) {
    if (this.running || useMixer.getState().transport !== 'stopped') return;
    useMixer.setState({ pausedSec: null });
    await this.start(fromMeasure, false);
  }

  /** Pauses playback, keeping the position for resume(). Recording just stops. */
  pause() {
    const m = useMixer.getState();
    if (m.transport !== 'playing') {
      this.stop();
      return;
    }
    const sec = this.getPlayheadSec();
    this.stop();
    useMixer.setState({ pausedSec: sec === null ? null : Math.max(this.fromSec, sec) });
  }

  /** Continues from the paused position (or from the given bar when not paused). */
  async resume(fallbackMeasure: number) {
    const m = useMixer.getState();
    if (this.running || m.transport !== 'stopped') return;
    const at = m.pausedSec;
    useMixer.setState({ pausedSec: null });
    await this.start(fallbackMeasure, false, at ?? undefined);
  }

  /** Active microphone MediaStream while recording/testing, or null. */
  getLiveStream(): MediaStream | null {
    return this.recorder?.stream ?? null;
  }

  /** Input latency reported by the active microphone track in seconds (0 if unknown). */
  getInputLatencySec(): number {
    const settings = this.recorder?.stream.getAudioTracks()[0]?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined;
    return typeof settings?.latency === 'number' && Number.isFinite(settings.latency) ? settings.latency : 0;
  }

  /** Current timeline built for playback/recording, or null when idle. */
  getTimeline(): SongTimeline | null {
    return this.timeline;
  }

  /** Timing metadata for syncing visual countdowns 1:1 with scheduled pre-count clicks. */
  getCountInInfo(): { songStartCtx: number; beatSec: number; beatsPerMeasure: number; ctxTime: number } | null {
    if (!this.ctx || !this.timeline || !this.running) return null;
    return {
      songStartCtx: this.songStartCtx,
      beatSec: this.timeline.beatSec,
      beatsPerMeasure: this.countInBeatsCount,
      ctxTime: this.ctx.currentTime,
    };
  }

  /** Pauses an active test session without finalizing the recording take. */
  pauseTest() {
    if (!this.running || !this.ctx) return;
    const sec = this.getPlayheadSec();
    this.session++;
    this.running = false;
    clearInterval(this.timer);
    cancelAnimationFrame(this.raf);
    this.bus.gain.cancelScheduledValues(this.ctx.currentTime);
    this.bus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.015);
    for (const id of [...this.takeSources.keys()]) this.stopTake(id);
    this.recorder?.pause();
    this.testPaused = true;
    this.pendingRecorderResume = false;
    useMixer.setState({
      pausedSec: sec === null ? this.fromSec : Math.max(this.fromSec, sec),
      transport: 'stopped',
    });
  }

  /** Resumes a paused test session with a short pre-count using the existing click scheduler. */
  async resumeTest(countInBeats = 2) {
    if (!this.testPaused) return;
    const at = useMixer.getState().pausedSec ?? this.fromSec;
    this.testPaused = false;
    useMixer.setState({ pausedSec: null });
    await this.start(0, true, at, 1, countInBeats, true);
  }

  /** Stops and forgets the paused position. */
  halt() {
    this.testPaused = false;
    this.pendingRecorderResume = false;
    this.stop();
    useMixer.setState({ pausedSec: null });
  }

  /** Cancels a test run: stops the transport and throws the take away (mic released, nothing saved). */
  abortTest() {
    this.testPaused = false;
    this.pendingRecorderResume = false;
    this.discardRecorder();
    this.stop();
    useMixer.setState({ pausedSec: null });
  }

  private discardRecorder() {
    const rec = this.recorder;
    if (!rec) return;
    this.recorder = null;
    this.recordTrackId = null;
    useMixer.setState({ recordingTrackId: null, liveStream: null });
    void rec
      .stop()
      .catch(() => undefined)
      .finally(() => rec.release());
  }

  async record(trackId: string, fromMeasure: number) {
    const m = useMixer.getState();
    if (this.running || m.transport !== 'stopped') return;
    // A paused test still holds its recorder: drop it so the mic is not left open.
    this.testPaused = false;
    this.pendingRecorderResume = false;
    this.discardRecorder();
    useMixer.setState({ transport: 'starting', message: null, pausedSec: null });
    let recorder: OverdubRecorder;
    try {
      // Ask for the device before anything plays so the permission prompt is not timed.
      await resumeAudio();
      recorder = await OverdubRecorder.open(m.recordKind);
    } catch (err) {
      useMixer.setState({ transport: 'stopped', message: (err as Error).message });
      return;
    }
    this.recorder = recorder;
    this.recordTrackId = trackId;
    useMixer.setState({
      recordingTrackId: trackId,
      liveStream: recorder.kind === 'video' ? recorder.stream : null,
    });
    await this.start(fromMeasure, true);
  }

  private async start(
    fromMeasure: number,
    recording: boolean,
    fromSec?: number,
    loopRemaining?: number,
    countInBeatsOverride?: number,
    resumeRecorder = false,
  ) {
    const session = ++this.session;
    useMixer.setState({ transport: 'starting' });
    const ctx = await resumeAudio();
    this.ensureGraph();
    const project = useEditor.getState().project;
    const tl = buildTimeline(project);
    this.timeline = tl;
    const { loopStartBar, loopEndBar, loopRepeatCount } = useMixer.getState();
    // A paused position may lie past the end if the score got shorter meanwhile.
    const resumeAt = fromSec !== undefined && fromSec < tl.totalSec - 0.05 ? fromSec : undefined;
    const mi =
      resumeAt !== undefined
        ? positionAt(tl, resumeAt).measureIndex
        : Math.max(0, Math.min(project.measureCount - 1, fromMeasure));
    this.fromSec = resumeAt ?? firstSlotStart(tl, mi);
    this.restSec = this.fromSec;
    this.loopStartMeasure = loopStartBar !== null ? Math.max(0, Math.min(project.measureCount - 1, loopStartBar - 1)) : 0;
    if (!recording && loopEndBar !== null) {
      const endMi = Math.max(0, Math.min(project.measureCount - 1, loopEndBar - 1));
      const end = lastSlotEnd(tl, endMi);
      this.loopEndSec = end > this.fromSec + 0.05 ? end : null;
    } else {
      this.loopEndSec = null;
    }
    this.loopRemaining = recording ? 1 : (loopRemaining ?? loopRepeatCount);

    // Decode every existing take up front so switching sources is instant.
    const recs = Object.values(useMixer.getState().recordings);
    await Promise.all(recs.map((r) => this.decode(r)));
    if (session !== this.session) return; // stopped while preparing
    this.applyMix();
    this.bus.gain.cancelScheduledValues(ctx.currentTime);
    this.bus.gain.setValueAtTime(1, ctx.currentTime);

    const beats = recording ? (countInBeatsOverride ?? tl.beatsPerMeasure) : 0;
    this.countInBeatsCount = beats;
    const countInSec = beats * tl.beatSec;
    this.songStartCtx = ctx.currentTime + START_DELAY_SEC + countInSec;
    this.clicks = buildClicks(tl, this.fromSec, beats);
    this.clickIndex = 0;
    this.noteIndex.clear();
    for (const t of tl.tracks) {
      let i = 0;
      while (i < t.notes.length && t.notes[i].start < this.fromSec - 1e-6) i++;
      this.noteIndex.set(t.trackId, i);
    }

    this.scheduleDynamics(tl);
    this.running = true;
    for (const r of recs) this.startTake(r.trackId, r);
    this.pendingRecorderResume = resumeRecorder;
    if (recording && this.recorder && !resumeRecorder) {
      this.recordStartCtx = await this.recorder.start(ctx);
      this.recordStartSongSec = this.fromSec + (this.recordStartCtx - this.songStartCtx);
    }
    if (resumeRecorder && this.recorder) {
      // Resume capture exactly when the singer hears the paused position again, so
      // the take stays continuous on the song clock (one recording, no gap).
      const delayMs = Math.max(0, (this.songStartCtx + outputLatency(ctx) - ctx.currentTime) * 1000);
      clearTimeout(this.resumeTimer);
      this.resumeTimer = setTimeout(() => {
        if (session !== this.session || !this.pendingRecorderResume) return;
        this.pendingRecorderResume = false;
        this.recorder?.resume();
      }, delayMs);
    }
    useMixer.setState({ transport: recording ? 'countIn' : 'playing' });
    this.tick();
    this.timer = setInterval(this.tick, TICK_MS);
    this.raf = requestAnimationFrame(this.frame);
  }

  private tick = () => {
    const ctx = this.ctx;
    const tl = this.timeline;
    if (!this.running || !ctx || !tl) return;
    const now = ctx.currentTime;
    const horizon = now + LOOKAHEAD_SEC;
    const toCtx = (sec: number) => this.songStartCtx + (sec - this.fromSec);
    const metronome = useMixer.getState().metronome;

    const endLimit = this.loopEndSec;

    while (this.clickIndex < this.clicks.length) {
      const c = this.clicks[this.clickIndex];
      if (endLimit !== null && c.sec >= endLimit - 1e-6) break;
      const at = toCtx(c.sec);
      if (at > horizon) break;
      this.clickIndex++;
      if (at >= now - 0.005 && (c.countIn || metronome)) scheduleClick(ctx, this.clickOut, at, c.accent);
    }

    for (const t of tl.tracks) {
      let i = this.noteIndex.get(t.trackId) ?? 0;
      const ch = this.channels.get(t.trackId);
      const schedule = ch?.voice && this.shouldScheduleMidi(t.trackId);
      while (i < t.notes.length) {
        const n = t.notes[i];
        if (endLimit !== null && n.start >= endLimit - 1e-6) break;
        const at = toCtx(n.start);
        if (at > horizon) break;
        i++;
        if (schedule && at >= now - 0.005) {
          try {
            ch!.voice!.play(n.midi, Math.max(at, now), n.dur, n.vel);
          } catch {
            // A monophonic Tone synth refuses a note scheduled before its last one
            // (dense hits right after a restart); skip that note, keep the clock running.
          }
        }
      }
      this.noteIndex.set(t.trackId, i);
    }

    const state = useMixer.getState().transport;
    if (state === 'countIn' && now >= this.songStartCtx) {
      useMixer.setState({ transport: 'recording' });
    }
    const stopAt = endLimit ?? tl.totalSec;
    const hasMore = this.loopRemaining === 0 || this.loopRemaining > 1;
    const tail = hasMore ? 0.02 : endLimit !== null ? 0.05 : 0.3;
    if (now >= toCtx(stopAt) + tail) {
      if (hasMore) {
        const nextRemaining = this.loopRemaining === 0 ? 0 : this.loopRemaining - 1;
        const nextFrom = this.loopStartMeasure;
        this.stop();
        void this.start(nextFrom, false, undefined, nextRemaining);
      } else {
        this.stop();
      }
    }
  };

  private frame = () => {
    if (!this.running) return;
    this.syncVideos();
    this.raf = requestAnimationFrame(this.frame);
  };

  /**
   * Writes every part's dynamics as gain automation from the start position
   * to the end of the song. Parts without dynamics stay at 1 (mf).
   */
  private scheduleDynamics(tl: SongTimeline) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    // Dynamics ticks are plain time; fermatas and caesuras bend it (audio/holds.ts).
    const fromTick = unwarpSec(tl.warp, this.fromSec) / tl.secPerTick;
    const at = (tick: number) => this.songStartCtx + (warpSec(tl.warp, tick * tl.secPerTick) - this.fromSec);
    for (const t of tl.tracks) {
      const ch = this.channels.get(t.trackId);
      if (!ch) continue;
      const dyn = ch.dyn.gain;
      const st = ch.stress.gain;
      dyn.cancelScheduledValues(0);
      st.cancelScheduledValues(0);
      dyn.setValueAtTime(1, now);
      st.setValueAtTime(1, now);
      const d = t.dynamics;
      if (!d) continue;
      dyn.setValueAtTime(dbToGain(dbAt(d.points, fromTick)), this.songStartCtx);
      for (const p of d.points) {
        if (p.tick <= fromTick) continue;
        const g = dbToGain(p.db);
        if (p.ramp) dyn.linearRampToValueAtTime(g, at(p.tick));
        else dyn.setValueAtTime(g, at(p.tick));
      }
      let last = this.songStartCtx;
      d.stresses.forEach((s, i) => {
        if (s.tick < fromTick) return;
        const t0 = Math.max(last, at(s.tick));
        const nextTick = d.stresses[i + 1]?.tick ?? Infinity;
        const end = Math.max(t0 + 0.01, at(Math.min(s.endTick, nextTick)) - 0.005);
        const peak = dbToGain(stressPeakDb(s));
        st.setValueAtTime(peak, t0);
        if (s.stress === 'fp') {
          const settle = dbToGain(fpSettleDb(s));
          st.linearRampToValueAtTime(settle, Math.min(end, t0 + 0.12));
          st.setValueAtTime(settle, end);
          st.linearRampToValueAtTime(1, end + 0.004);
          last = end + 0.004;
        } else {
          const hold = s.stress === 'accent' ? 0.02 : 0.07;
          const fall = s.stress === 'accent' ? 0.15 : 0.4;
          const h = Math.min(end, t0 + hold);
          st.setValueAtTime(peak, h);
          st.linearRampToValueAtTime(1, Math.max(h + 0.002, Math.min(end, t0 + fall)));
          last = Math.max(h + 0.002, Math.min(end, t0 + fall));
        }
      });
    }
  }

  stop() {
    this.session++;
    const ctx = this.ctx;
    const wasRunning = this.running;
    this.running = false;
    clearInterval(this.timer);
    clearTimeout(this.resumeTimer);
    cancelAnimationFrame(this.raf);
    if (ctx && wasRunning) {
      this.bus.gain.cancelScheduledValues(ctx.currentTime);
      this.bus.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
      // Back to plain level once the fade is over, for notes heard while editing.
      for (const ch of this.channels.values()) {
        for (const g of [ch.dyn.gain, ch.stress.gain]) {
          g.cancelScheduledValues(ctx.currentTime);
          g.setValueAtTime(1, ctx.currentTime + 0.15);
        }
      }
    }
    for (const id of [...this.takeSources.keys()]) this.stopTake(id);
    if (this.recorder) {
      useMixer.setState({ transport: 'saving' });
      void this.finishTake();
    } else {
      useMixer.setState({ transport: 'stopped' });
    }
    this.syncVideos();
  }

  private async finishTake() {
    const recorder = this.recorder!;
    const trackId = this.recordTrackId!;
    const ctx = this.ctx!;
    this.recorder = null;
    try {
      const take = await recorder.stop();
      recorder.release();
      if (!take.audioBlob.size) return; // cancelled before capture began
      const rec: VoiceRecording = {
        id: uid('take'),
        trackId,
        kind: take.videoBlob ? 'video' : 'audio',
        audioBlob: take.audioBlob,
        audioMimeType: take.audioMimeType,
        videoBlob: take.videoBlob,
        videoMimeType: take.videoMimeType,
        durationSec: 0,
        startSongSec: this.recordStartSongSec,
        latencyMs: Math.round((outputLatency(ctx) + take.inputLatency) * 1000),
        offsetMs: -useMixer.getState().liveSyncOffsetMs,
        createdAt: Date.now(),
      };
      const buf = await this.decode(rec);
      const exists = useEditor.getState().project.tracks.some((t) => t.id === trackId);
      if (!buf || buf.duration < MIN_TAKE_SEC || !exists) {
        this.decoded.delete(rec.id);
        useMixer.setState({ message: buf ? null : tr('The take could not be decoded') });
      } else {
        rec.durationSec = buf.duration;
        if (rec.videoBlob) rec.videoUrl = URL.createObjectURL(rec.videoBlob);
        useMixer.getState().putRecording(rec);
      }
    } catch (err) {
      recorder.release();
      useMixer.setState({ message: tr('Recording failed: {reason}', { reason: (err as Error).message }) });
    } finally {
      this.recordTrackId = null;
      useMixer.setState({ transport: 'stopped', recordingTrackId: null, liveStream: null });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Video sync (driven by requestAnimationFrame on the master clock)  */
  /* ---------------------------------------------------------------- */

  registerVideo(trackId: string, el: HTMLVideoElement) {
    this.videos.set(trackId, el);
    this.syncVideos();
  }

  unregisterVideo(trackId: string, el: HTMLVideoElement) {
    if (this.videos.get(trackId) === el) this.videos.delete(trackId);
  }

  private syncVideos() {
    if (!this.videos.size) return;
    const m = useMixer.getState();
    const ed = useEditor.getState();
    const ids = ed.project.tracks.map((t) => t.id);
    const song = this.getPlayheadSec() ?? this.restSec;
    for (const [trackId, el] of this.videos) {
      const rec = m.recordings[trackId];
      if (!rec?.videoUrl) continue;
      const target = song - recordingAlignSec(rec);
      const inRange = target >= 0 && target < rec.durationSec;
      // Silent voices pause their video: no decoding work for tracks nobody hears.
      const active = this.running && inRange && isAudible(trackId, m, ed.activeTrackId, ids);
      if (!active) {
        if (!el.paused) el.pause();
        const rest = Math.max(0, Math.min(rec.durationSec - 0.05, target));
        if (!this.running && Math.abs(el.currentTime - rest) > 0.05) el.currentTime = rest;
        continue;
      }
      if (el.paused) {
        el.currentTime = target;
        void el.play().catch(() => undefined);
      } else if (Math.abs(el.currentTime - target) > 0.12) {
        el.currentTime = target;
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Guide sound                                                       */
  /* ---------------------------------------------------------------- */

  async loadSoundFont(file: File) {
    useMixer.setState({ guideLoading: true, message: null });
    try {
      await this.useSoundFontData(await file.arrayBuffer(), file.name);
      saveGuidePref('custom');
    } catch (err) {
      useMixer.setState({ message: `SoundFont: ${(err as Error).message}` });
    } finally {
      useMixer.setState({ guideLoading: false });
    }
  }

  /**
   * The SoundFont shipped with the app (public/soundfonts, GeneralUser GS). It
   * is fetched on first use and kept in the browser's Cache Storage, so later
   * visits do not download it again.
   */
  async loadBuiltInSoundFont() {
    saveGuidePref('builtin');
    const g = useMixer.getState().guide;
    if (g.kind === 'soundfont' && g.name === BUILTIN_SOUNDFONT_NAME) return;
    useMixer.setState({ guideLoading: true, message: null });
    try {
      await this.useSoundFontData(await fetchCached(BUILTIN_SOUNDFONT_URL), BUILTIN_SOUNDFONT_NAME);
    } catch (err) {
      useMixer.setState({ message: tr('The default SoundFont could not be loaded ({reason}). The built-in synth is used.', { reason: (err as Error).message }) });
    } finally {
      useMixer.setState({ guideLoading: false });
    }
  }

  private async useSoundFontData(buf: ArrayBuffer, name: string) {
    const data = parseSoundFont(buf, name);
    const player = new SoundFontPlayer(this.ensureGraph(), data);
    const presets = listPresets(data);
    const presetIndex = pickDefaultPreset(presets);
    useMixer.setState({ guide: { kind: 'soundfont', name, presets, presetIndex } });
    this.soundfont = player;
    await this.prepareUsedPresets();
    this.applyMix();
  }

  /** At startup: load the default SoundFont in the background unless this browser chose the synth. */
  autoLoadGuide() {
    if (loadGuidePref() === 'synth') return;
    window.setTimeout(() => {
      const m = useMixer.getState();
      if (m.guide.kind === 'synth' && !m.guideLoading) void this.loadBuiltInSoundFont();
    }, 1500);
  }

  async setPreset(presetIndex: number) {
    const g = useMixer.getState().guide;
    if (g.kind !== 'soundfont' || !this.soundfont) return;
    useMixer.setState({ guide: { ...g, presetIndex } });
    await this.prepareUsedPresets();
    this.applyMix();
  }

  useBuiltInSynth() {
    saveGuidePref('synth');
    this.soundfont = null;
    useMixer.setState({ guide: { kind: 'synth' } });
    this.applyMix();
  }
}

/** Count-in (recording only) plus metronome clicks on every time-signature beat. */
function buildClicks(tl: SongTimeline, from: number, countInBeats: number): Click[] {
  const out: Click[] = [];
  if (countInBeats > 0) {
    for (let b = 0; b < countInBeats; b++) {
      out.push({ sec: from - (countInBeats - b) * tl.beatSec, accent: b === 0, countIn: true });
    }
  }
  // Bars in played order, so repeats click too.
  for (const slot of tl.slots) {
    if (slot.end <= from + 1e-6) continue;
    // Beats are counted in plain time, so a fermata spreads them and a caesura delays them.
    const plainStart = slot.plainStart ?? slot.start;
    const plainEnd = slot.plainEnd ?? slot.end;
    for (let b = 0; plainStart + b * tl.beatSec < plainEnd - 1e-6; b++) {
      const sec = warpSec(tl.warp, plainStart + b * tl.beatSec);
      if (sec >= from - 1e-6) out.push({ sec, accent: b === 0, countIn: false });
    }
  }
  return out;
}

export const engine = new TransportEngine();

if (import.meta.env.DEV) {
  (window as unknown as { __engine: TransportEngine }).__engine = engine;
}

export const BUILTIN_SOUNDFONT_NAME = 'GeneralUser GS';
const BUILTIN_SOUNDFONT_URL = `${import.meta.env.BASE_URL}soundfonts/GeneralUser-GS.sf2`;
const GUIDE_PREF_KEY = 'accacord.guideSound';
const SOUNDFONT_CACHE = 'accacord-soundfonts-v1';

/** Per-browser choice of guide sound (not project data): 'builtin' (default), 'synth' or 'custom'. */
function loadGuidePref(): string {
  try {
    return window.localStorage.getItem(GUIDE_PREF_KEY) ?? 'builtin';
  } catch {
    return 'builtin';
  }
}

function saveGuidePref(v: 'builtin' | 'synth' | 'custom') {
  try {
    window.localStorage.setItem(GUIDE_PREF_KEY, v);
  } catch {
    /* private mode: the choice is just not remembered */
  }
}

/** Fetches a static file through Cache Storage (falls back to a plain fetch where it is unavailable). */
async function fetchCached(url: string): Promise<ArrayBuffer> {
  const net = async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  };
  if (typeof caches === 'undefined') return (await net()).arrayBuffer();
  try {
    const cache = await caches.open(SOUNDFONT_CACHE);
    const hit = await cache.match(url);
    if (hit) return hit.arrayBuffer();
    const res = await net();
    await cache.put(url, res.clone());
    return res.arrayBuffer();
  } catch {
    return (await net()).arrayBuffer();
  }
}

/** Which sound each voice uses; changes when an instrument or the voice list changes. */
function soundKey(tracks: VoiceTrack[]): string {
  return tracks.map((t) => `${t.id}:${t.clef}:${instrumentOf(t)}`).join(',');
}
