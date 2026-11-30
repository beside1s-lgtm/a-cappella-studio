import { useEditor } from '../store/projectStore';
import { isAudible, mixOf, useMixer } from '../store/mixerStore';
import { buildTimeline } from '../audio/timeline';
import { DEFAULT_MIX, recordingAlignSec } from '../types/playback';
import { takeAudio } from './stems';
import { encodeWavInWorker, safeName } from './download';
import { t as tr } from '../i18n';

/**
 * Finished song: every voice's recording mixed into one stereo WAV, the way
 * the mixer plays it (volume, mute / solo, correction and auto level), from
 * bar 1 to the end of the last take.
 *
 * Voices are aligned exactly as in playback (recordingAlignSec) and summed in
 * one OfflineAudioContext. The result is then normalised so its peak sits at
 * -1 dBFS (never clipped; quiet mixes are raised by at most 12 dB).
 *
 * Only recordings are mixed. The MIDI guide runs on the live audio context
 * (Tone.js and the SoundFont player), so voices without a take are left out
 * and named in the result.
 */

export interface MixdownResult {
  blob: Blob;
  fileName: string;
  /** Voices in the mix, with what was applied to each. */
  used: { name: string; notes: string[] }[];
  /** Voices left out, with the reason. */
  skipped: { name: string; reason: string }[];
  durationSec: number;
  /** Gain applied to the whole mix by normalising, in dB. */
  normalizeDb: number;
}

type Progress = (label: string, value: number) => void;

const SAMPLE_RATE = 44100;
const PEAK_DBFS = -1;
const MAX_BOOST_DB = 12;
/** A take that keeps running after the music has ended is cut this long after the last bar. */
const TAIL_SEC = 4;
const FADE_IN_SEC = 0.01;
const FADE_OUT_SEC = 1.5;

export async function buildMixdown(progress?: Progress): Promise<MixdownResult> {
  const project = useEditor.getState().project;
  const active = useEditor.getState().activeTrackId;
  const m = useMixer.getState();
  const ids = project.tracks.map((t) => t.id);
  // "All voices" mode: the mute and solo buttons count; the practice modes do not.
  const audible = { mixes: m.mixes, mode: 'all' as const, recordingTrackId: null };

  const used: MixdownResult['used'] = [];
  const skipped: MixdownResult['skipped'] = [];
  const parts: { source: AudioBuffer; gain: number; align: number }[] = [];
  const list = project.tracks.filter((t) => {
    const rec = m.recordings[t.id];
    if (!rec) skipped.push({ name: t.name, reason: tr('no recording') });
    else if (mixOf(m, t.id).source !== 'recording') skipped.push({ name: t.name, reason: tr('set to play the guide sound') });
    else if (!isAudible(t.id, audible, active, ids)) skipped.push({ name: t.name, reason: tr('muted') });
    else return true;
    return false;
  });
  if (!list.length) throw new Error(tr('No voice has a recording to mix yet'));

  for (let k = 0; k < list.length; k++) {
    const t = list[k];
    const rec = m.recordings[t.id];
    const notes: string[] = [];
    const { source, gain } = await takeAudio(t.id, rec, t.name, 'processed', notes, (label, v) =>
      progress?.(label, ((k + v) / list.length) * 0.6),
    );
    const volume = mixOf(m, t.id).volume;
    if (volume !== DEFAULT_MIX.volume) notes.push(tr('volume {v}%', { v: Math.round(volume * 100) }));
    parts.push({ source, gain: gain * volume, align: recordingAlignSec(rec) });
    used.push({ name: t.name, notes });
  }

  const songSec = buildTimeline(project).totalSec;
  const lastEnd = Math.max(...parts.map((p) => p.align + p.source.duration));
  const cut = lastEnd > songSec + TAIL_SEC;
  const durationSec = Math.min(lastEnd, songSec + TAIL_SEC);
  const length = Math.ceil(durationSec * SAMPLE_RATE);
  if (length <= 0) throw new Error(tr('Every recording lies before bar 1'));

  progress?.(tr('Mixing the voices'), 0.65);
  const offline = new OfflineAudioContext(2, length, SAMPLE_RATE);
  for (const p of parts) {
    if (p.align + p.source.duration <= 0) continue;
    const node = offline.createBufferSource();
    node.buffer = p.source;
    const g = offline.createGain();
    g.gain.value = p.gain;
    node.connect(g).connect(offline.destination);
    node.start(Math.max(0, p.align), Math.max(0, -p.align));
  }
  const rendered = await offline.startRendering();
  const channels = [rendered.getChannelData(0).slice(), rendered.getChannelData(1).slice()];

  progress?.(tr('Setting the level'), 0.8);
  let peak = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
  let normalizeDb = 0;
  if (peak > 0) {
    normalizeDb = Math.min(MAX_BOOST_DB, PEAK_DBFS - 20 * Math.log10(peak));
    const scale = Math.pow(10, normalizeDb / 20);
    const fadeIn = Math.round(FADE_IN_SEC * SAMPLE_RATE);
    const fadeOut = Math.round((cut ? FADE_OUT_SEC : FADE_IN_SEC) * SAMPLE_RATE);
    for (const ch of channels) {
      const n = ch.length;
      for (let i = 0; i < n; i++) {
        let f = scale;
        if (i < fadeIn) f *= i / fadeIn;
        if (i >= n - fadeOut) f *= (n - 1 - i) / fadeOut;
        ch[i] *= f;
      }
    }
  }

  progress?.(tr('Encoding WAV'), 0.85);
  const { bytes } = await encodeWavInWorker({ kind: 'wav', channels, sampleRate: SAMPLE_RATE, bitDepth: 16 });
  progress?.(tr('Done'), 1);
  return {
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }),
    fileName: `${safeName(project.title, 'arrangement')}_mix.wav`,
    used,
    skipped,
    durationSec,
    normalizeDb,
  };
}
