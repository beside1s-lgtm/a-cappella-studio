import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { getAudioContext } from '../../audio/context';
import { JobCancelled, monoOf, runJob } from '../../dsp/client';
import type { MelodyExtractResult, StereoPan } from '../../types/dsp';
import type { KeySignature } from '../../types/score';
import { KEY_OPTIONS, midiToName } from '../../lib/music';
import {
  applyTrackWrites,
  beatTicksOf,
  capacityOf,
  notesToMeasures,
  trackHasNotes,
} from '../../arrange/scoreIO';
import { btnCls, inputCls, Note, primaryCls, Progress, rangeFor, Row, Section, Segment } from './ui';
import { t as tr, useT } from '../../i18n';

type Phase =
  | { kind: 'idle' }
  | { kind: 'decoding' }
  | { kind: 'capturing'; seconds: number }
  | { kind: 'analysing'; stage: string; value: number }
  | { kind: 'error'; message: string };

/** What to pull out of the mix. */
type Target = 'lead' | 'bass' | 'range';

/** Bass line search range: E1 (5-string / low E) to G3. */
const BASS_RANGE = { low: 28, high: 55 };
/** Main melody search range: E2 to C6. */
const LEAD_RANGE = { low: 40, high: 84 };
/** Ranges with a top at or below this use the bass profile. */
const BASS_PROFILE_TOP = 60;

/** Typical written-to-sounding ranges, as starting points for a custom range. */
const RANGE_PRESETS: { id: string; label: string; low: number; high: number }[] = [
  { id: 'male', label: 'Male voice', low: 40, high: 69 },
  { id: 'female', label: 'Female voice', low: 53, high: 84 },
  { id: 'guitar', label: 'Guitar', low: 40, high: 84 },
  { id: 'piano-high', label: 'Piano / keys (upper)', low: 55, high: 96 },
  { id: 'violin', label: 'Violin', low: 55, high: 96 },
  { id: 'cello', label: 'Cello', low: 36, high: 76 },
  { id: 'flute', label: 'Flute', low: 60, high: 96 },
  { id: 'trumpet', label: 'Trumpet', low: 54, high: 84 },
  { id: 'sax', label: 'Saxophone (alto / tenor)', low: 44, high: 81 },
];
/** Notes offered in the custom range selects: E1 to C7. */
const RANGE_NOTES = Array.from({ length: 96 - 28 + 1 }, (_, i) => 28 + i);

/** Longest tab capture; recording stops by itself after this. */
const MAX_CAPTURE_SEC = 15 * 60;

const canCaptureTab =
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices?.getDisplayMedia &&
  typeof MediaRecorder !== 'undefined';

function captureMime(): string | undefined {
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

interface Capture {
  stream: MediaStream;
  recorder: MediaRecorder;
  timer: number;
}

/**
 * MP3 (or any browser-decodable audio) -> monophonic melody draft on the
 * score. Decoding uses Web Audio; analysis runs in a worker.
 *
 * Audio can also come from another browser tab (YouTube, a streaming web
 * player, ...): the tab is shared with getDisplayMedia, its audio is
 * recorded in real time while it plays, and the recording is decoded like a
 * file. Nothing is downloaded from the service and nothing leaves the
 * computer.
 */
export function MelodyTool() {
  const { tracks, activeTrackId, tempo, keySignature, cursorMeasure, measureCount } = useEditor(
    useShallow((s) => ({
      tracks: s.project.tracks,
      activeTrackId: s.activeTrackId,
      tempo: s.project.tempo,
      keySignature: s.project.keySignature,
      cursorMeasure: s.cursor.measureIndex,
      measureCount: s.project.measureCount,
    })),
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const t = useT();
  const cancelRef = useRef<(() => void) | null>(null);
  const [file, setFile] = useState<{ name: string; buffer: AudioBuffer } | null>(null);
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(0);
  const [tempoMode, setTempoMode] = useState<'detect' | 'project'>('detect');
  const [grid, setGrid] = useState<24 | 48>(24);
  const [target, setTarget] = useState<Target>('lead');
  const [rangeLow, setRangeLow] = useState(40);
  const [rangeHigh, setRangeHigh] = useState(84);
  const [pan, setPan] = useState<'all' | StereoPan>('all');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [result, setResult] = useState<MelodyExtractResult | null>(null);

  const [targetId, setTargetId] = useState(activeTrackId);
  const [startBar, setStartBar] = useState(1);
  const [octave, setOctave] = useState<'auto' | number>('auto');
  const [applyTempo, setApplyTempo] = useState(true);
  const [applyKey, setApplyKey] = useState(true);

  const captureRef = useRef<Capture | null>(null);

  useEffect(
    () => () => {
      cancelRef.current?.();
      const c = captureRef.current;
      if (c) {
        captureRef.current = null;
        c.recorder.onstop = null;
        if (c.recorder.state !== 'inactive') c.recorder.stop();
        endCapture(c);
      }
    },
    [],
  );
  const voice = tracks.find((t) => t.id === targetId) ?? tracks.find((t) => t.id === activeTrackId) ?? tracks[0];
  const pitched = tracks.filter((t) => t.clef !== 'percussion');

  const load = async (name: string, data: Promise<ArrayBuffer>, failMessage: string) => {
    cancelRef.current?.();
    setResult(null);
    setPhase({ kind: 'decoding' });
    try {
      const buffer = await getAudioContext().decodeAudioData(await data);
      setFile({ name, buffer });
      setStartSec(0);
      setEndSec(Math.floor(buffer.duration * 10) / 10);
      setPhase({ kind: 'idle' });
    } catch {
      setFile(null);
      setPhase({ kind: 'error', message: failMessage });
    }
  };

  const choose = (f: File) =>
    load(f.name, f.arrayBuffer(), 'This file could not be decoded. Use an MP3, WAV, OGG or M4A file.');

  const stopCapture = () => {
    const c = captureRef.current;
    if (!c) return;
    window.clearInterval(c.timer);
    if (c.recorder.state !== 'inactive') c.recorder.stop();
    else {
      captureRef.current = null;
      endCapture(c);
    }
  };

  const startCapture = async () => {
    cancelRef.current?.();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        // Chrome only offers tab audio together with video.
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        // Hints for Chromium's picker; ignored elsewhere.
        preferCurrentTab: false,
        selfBrowserSurface: 'exclude',
        systemAudio: 'include',
      } as DisplayMediaStreamOptions);
    } catch (err) {
      // The user closed the picker: not an error worth showing.
      if ((err as DOMException)?.name !== 'NotAllowedError') {
        setPhase({ kind: 'error', message: 'Tab audio capture is not available in this browser. Use Chrome or Edge.' });
      }
      return;
    }
    const audio = stream.getAudioTracks();
    if (audio.length === 0) {
      stream.getTracks().forEach((track) => track.stop());
      setPhase({ kind: 'error', message: 'No audio was shared. Pick a browser tab and turn on "Share tab audio".' });
      return;
    }
    // Only the audio is recorded; the video track stays open because some
    // browsers end the whole share when it stops.
    const mimeType = captureMime();
    const recorder = new MediaRecorder(new MediaStream(audio), { mimeType, audioBitsPerSecond: 256_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      const c = captureRef.current;
      captureRef.current = null;
      if (c) endCapture(c);
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
      if (blob.size === 0) {
        setPhase({ kind: 'error', message: 'Nothing was recorded. Play the audio in the shared tab while capturing.' });
        return;
      }
      const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      void load(tr('Tab audio {time}', { time: stamp }), blob.arrayBuffer(), 'The recording could not be decoded. Try capturing again.');
    };
    // The browser's own "Stop sharing" button, or the shared tab closed.
    audio[0].addEventListener('ended', stopCapture);

    const started = performance.now();
    const timer = window.setInterval(() => {
      const seconds = (performance.now() - started) / 1000;
      if (seconds >= MAX_CAPTURE_SEC) stopCapture();
      else setPhase({ kind: 'capturing', seconds });
    }, 250);
    captureRef.current = { stream, recorder, timer };
    setResult(null);
    setPhase({ kind: 'capturing', seconds: 0 });
    recorder.start(1000);
  };

  const analyse = async () => {
    if (!file) return;
    setResult(null);
    const sr = file.buffer.sampleRate;
    const stereo = pan !== 'all' && file.buffer.numberOfChannels >= 2;
    const search = target === 'lead' ? LEAD_RANGE : target === 'bass' ? BASS_RANGE : { low: rangeLow, high: rangeHigh };
    const job = runJob(
      {
        kind: 'melody',
        // Copies: the arrays are transferred to the worker.
        pcm: stereo ? file.buffer.getChannelData(0).slice() : monoOf(file.buffer),
        right: stereo ? file.buffer.getChannelData(1).slice() : undefined,
        pan: pan === 'all' || !stereo ? undefined : pan,
        sampleRate: sr,
        options: {
          startSec,
          endSec,
          fixedBpm: tempoMode === 'project' ? tempo : null,
          gridTicks: grid,
          minMidi: search.low,
          maxMidi: search.high,
          profile: target === 'bass' || search.high <= BASS_PROFILE_TOP ? 'bass' : 'lead',
        },
      },
      (stage, value) => setPhase({ kind: 'analysing', stage, value }),
    );
    cancelRef.current = job.cancel;
    setPhase({ kind: 'analysing', stage: 'Starting', value: 0 });
    try {
      const { result: r } = await job.promise;
      setResult(r);
      setPhase({ kind: 'idle' });
      setStartBar(cursorMeasure + 1);
      setTargetId(target === 'lead' ? activeTrackId : closestVoice(tracks, r) ?? activeTrackId);
    } catch (err) {
      setPhase(err instanceof JobCancelled ? { kind: 'idle' } : { kind: 'error', message: (err as Error).message });
    } finally {
      cancelRef.current = null;
    }
  };

  /** Octave shift that moves the melody's median into the target voice's range. */
  const shift = useMemo(() => {
    if (!result || !voice) return 0;
    if (octave !== 'auto') return octave * 12;
    const r = rangeFor(voice.range, voice.clef);
    return 12 * Math.round(((r.low + r.high) / 2 - medianMidi(result)) / 12);
  }, [result, voice, octave]);

  const plan = useMemo(() => {
    if (!result || !voice) return null;
    const project = useEditor.getState().project;
    const cap = capacityOf(project);
    const lastTick = Math.max(0, ...result.notes.map((n) => n.endTick));
    const bars = Math.max(1, Math.ceil(lastTick / cap));
    const from = Math.max(0, startBar - 1);
    const overwrite = trackHasNotes(voice, from, Math.min(measureCount, from + bars));
    const r = voice.range;
    const outside = r
      ? result.notes.filter((n) => n.midi + shift < r.low || n.midi + shift > r.high).length
      : 0;
    return { bars, from, overwrite, outside };
  }, [result, voice, startBar, shift, measureCount]);

  const place = () => {
    if (!result || !voice || !plan) return;
    const project = useEditor.getState().project;
    const key: KeySignature =
      applyKey && KEY_OPTIONS.includes(result.keyGuess as KeySignature) ? (result.keyGuess as KeySignature) : project.keySignature;
    const shifted = result.notes.map((n) => ({ ...n, midi: n.midi + shift }));
    const measures = notesToMeasures(
      shifted.map((n) => ({ ...n, startTick: n.startTick + plan.from * capacityOf(project), endTick: n.endTick + plan.from * capacityOf(project) })),
      plan.from,
      plan.bars,
      capacityOf(project),
      beatTicksOf(project),
      key,
    );
    applyTrackWrites([{ trackId: voice.id, measures }], plan.from, {
      tempo: applyTempo && tempoMode === 'detect' ? result.bpm : undefined,
      keySignature: applyKey ? key : undefined,
      status: tr('Placed {n} notes in {name}, bars {from}-{to}. Ctrl+Z undoes.', {
        n: result.notes.length,
        name: voice.name,
        from: plan.from + 1,
        to: plan.from + plan.bars,
      }),
    });
    useEditor.getState().setActiveTrack(voice.id);
  };

  const capturing = phase.kind === 'capturing';
  const busy = phase.kind === 'decoding' || phase.kind === 'analysing' || capturing;

  return (
    <div className="space-y-3">
      <Section title="Source audio">
        <div className="flex items-center gap-2">
          <button type="button" className={btnCls} disabled={busy} onClick={() => fileRef.current?.click()}>
            {file ? t('Change file') : t('Choose MP3')}
          </button>
          <span className="min-w-0 flex-1 truncate text-xs text-slate-300" title={file?.name}>
            {file ? `${file.name} (${file.buffer.duration.toFixed(1)} s)` : t('No file loaded')}
          </span>
          {canCaptureTab && (
            <button type="button" className={btnCls} disabled={busy} onClick={() => void startCapture()}>
              {t('Capture tab audio')}
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".mp3,audio/mpeg,audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void choose(f);
            }}
          />
        </div>
        <Note>{t('The file is decoded and analysed on this computer. Nothing is uploaded and no API key is needed.')}</Note>
        {canCaptureTab && !capturing && !file && (
          <Note>
            {t('For YouTube or a streaming site: press Capture tab audio, pick that tab with "Share tab audio" on, then play the part you need. The sound is recorded here as it plays.')}
          </Note>
        )}
        {phase.kind === 'capturing' && (
          <div className="space-y-2 rounded border border-red-500/40 bg-red-500/10 p-2">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" aria-hidden />
              <span className="flex-1 text-xs text-slate-200">
                {t('Recording tab audio {time}', { time: formatClock(phase.seconds) })}
              </span>
              <button type="button" className={primaryCls} onClick={stopCapture}>
                {t('Stop and load')}
              </button>
            </div>
            <Note>{t('Play the song in the shared tab now. Recording stops by itself after {min} minutes.', { min: MAX_CAPTURE_SEC / 60 })}</Note>
          </div>
        )}
        {file && (
          <>
            <Row label="Extract">
              <Segment
                label="What to extract"
                value={target}
                options={[
                  { id: 'lead', label: 'Main melody' },
                  { id: 'bass', label: 'Bass line' },
                  { id: 'range', label: 'Pitch range' },
                ]}
                onChange={(v) => {
                  setTarget(v);
                  setResult(null);
                }}
              />
            </Row>
            {target === 'range' && (
              <>
                <Row label="Preset">
                  <select
                    className={`${inputCls} flex-1`}
                    value={RANGE_PRESETS.find((p) => p.low === rangeLow && p.high === rangeHigh)?.id ?? ''}
                    onChange={(e) => {
                      const p = RANGE_PRESETS.find((x) => x.id === e.target.value);
                      if (p) {
                        setRangeLow(p.low);
                        setRangeHigh(p.high);
                      }
                    }}
                  >
                    <option value="" disabled>
                      {t('Custom')}
                    </option>
                    {RANGE_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {t(p.label)} ({midiToName(p.low)}-{midiToName(p.high)})
                      </option>
                    ))}
                  </select>
                </Row>
                <Row label="Pitch range">
                  <select
                    className={`${inputCls} w-20`}
                    value={rangeLow}
                    aria-label={t('Lowest pitch')}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setRangeLow(v);
                      if (rangeHigh < v + 12) setRangeHigh(Math.min(96, v + 12));
                    }}
                  >
                    {RANGE_NOTES.filter((m) => m <= 84).map((m) => (
                      <option key={m} value={m}>
                        {midiToName(m)}
                      </option>
                    ))}
                  </select>
                  <span className="text-slate-500">~</span>
                  <select
                    className={`${inputCls} w-20`}
                    value={rangeHigh}
                    aria-label={t('Highest pitch')}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setRangeHigh(v);
                      if (rangeLow > v - 12) setRangeLow(Math.max(28, v - 12));
                    }}
                  >
                    {RANGE_NOTES.filter((m) => m >= 40).map((m) => (
                      <option key={m} value={m}>
                        {midiToName(m)}
                      </option>
                    ))}
                  </select>
                </Row>
              </>
            )}
            <Note>
              {target === 'lead'
                ? t('Follows the most prominent line, usually the lead vocal.')
                : target === 'bass'
                  ? t('Follows the lowest prominent line (E1-G3), the bass guitar or bass voice. Octave leaps are kept.')
                  : t('Follows the most prominent line inside the range. Narrow it to the instrument you want, and combine it with a stereo position if that instrument is panned.')}
            </Note>
            <Row label="Range (s)">
              <input
                type="number"
                className={`${inputCls} w-20`}
                min={0}
                step={0.5}
                value={startSec}
                onChange={(e) => setStartSec(Math.max(0, Number(e.target.value)))}
                aria-label={t('Start time in seconds')}
              />
              <span className="text-slate-500">{t('to')}</span>
              <input
                type="number"
                className={`${inputCls} w-20`}
                min={0}
                step={0.5}
                value={endSec}
                onChange={(e) => setEndSec(Math.min(file.buffer.duration, Number(e.target.value)))}
                aria-label={t('End time in seconds')}
              />
            </Row>
            <Row label="Tempo">
              <Segment
                label="Tempo source"
                value={tempoMode}
                options={[
                  { id: 'detect', label: 'Detect' },
                  { id: 'project', label: t('Project {bpm}', { bpm: tempo }) },
                ]}
                onChange={setTempoMode}
              />
            </Row>
            <Row label="Grid">
              <Segment
                label="Quantize grid"
                value={grid}
                options={[
                  { id: 48, label: '1/8' },
                  { id: 24, label: '1/16' },
                ]}
                onChange={setGrid}
              />
            </Row>
            {file.buffer.numberOfChannels >= 2 ? (
              <>
                <Row label="Stereo">
                  <Segment
                    label="Stereo position"
                    value={pan}
                    options={[
                      { id: 'all', label: 'Whole mix' },
                      { id: 'centre', label: 'Centre' },
                      { id: 'left', label: 'Left' },
                      { id: 'right', label: 'Right' },
                    ]}
                    onChange={setPan}
                  />
                </Row>
                {pan !== 'all' && (
                  <Note>
                    {pan === 'centre'
                      ? t('Keeps the centre of the mix, where the lead vocal and bass usually sit, and lowers instruments panned to the sides. Try it on and off and compare.')
                      : t('Keeps what is panned to that side, such as a guitar or keyboard placed away from the vocal. Instruments in the centre are lowered.')}
                  </Note>
                )}
              </>
            ) : (
              <Note>{t('Stereo position choices need a stereo file: this file is mono.')}</Note>
            )}
            <div className="flex items-center gap-2">
              <button type="button" className={primaryCls} disabled={busy || endSec - startSec < 1} onClick={analyse}>
                {t('Extract melody')}
              </button>
              {phase.kind === 'analysing' && (
                <button type="button" className={btnCls} onClick={() => cancelRef.current?.()}>
                  {t('Cancel')}
                </button>
              )}
            </div>
          </>
        )}
        {phase.kind === 'decoding' && <Note>{t('Decoding audio')}</Note>}
        {phase.kind === 'analysing' && <Progress value={phase.value} label={phase.stage} />}
        {phase.kind === 'error' && <Note tone="error">{t(phase.message)}</Note>}
      </Section>

      {result && voice && plan && (
        <Section title="Draft">
          <p className="text-xs text-slate-200">
            {t('{n} notes, {bars} bars, {bpm} BPM, key {key}', { n: result.notes.length, bars: plan.bars, bpm: result.bpm, key: result.keyGuess })}
          </p>
          <Note>
            {t('Range {low} to {high}. Bar 1 of the draft starts at {sec} s in the file.', {
              low: midiToName(Math.min(...result.notes.map((n) => n.midi)) + shift),
              high: midiToName(Math.max(...result.notes.map((n) => n.midi)) + shift),
              sec: result.originSec.toFixed(2),
            })}
          </Note>
          <Row label="Voice">
            <select className={`${inputCls} flex-1`} value={voice.id} onChange={(e) => setTargetId(e.target.value)}>
              {pitched.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Start bar">
            <input
              type="number"
              min={1}
              className={`${inputCls} w-16`}
              value={startBar}
              onChange={(e) => setStartBar(Math.max(1, Math.round(Number(e.target.value)) || 1))}
            />
          </Row>
          <Row label="Octave">
            <select
              className={`${inputCls} w-36`}
              value={String(octave)}
              onChange={(e) => setOctave(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}
            >
              <option value="auto">{t('Fit to voice range')}</option>
              <option value="-2">{t('Down 2 octaves')}</option>
              <option value="-1">{t('Down 1 octave')}</option>
              <option value="0">{t('As detected')}</option>
              <option value="1">{t('Up 1 octave')}</option>
              <option value="2">{t('Up 2 octaves')}</option>
            </select>
          </Row>
          {tempoMode === 'detect' && (
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input type="checkbox" checked={applyTempo} onChange={(e) => setApplyTempo(e.target.checked)} />
              {t('Set project tempo to {bpm}', { bpm: result.bpm })}
            </label>
          )}
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={applyKey} onChange={(e) => setApplyKey(e.target.checked)} />
            {t('Set key signature to {key} (now {current})', { key: result.keyGuess, current: keySignature })}
          </label>
          {plan.overwrite && (
            <Note tone="error">
              {t('{name} already has notes in bars {from}-{to}; they will be replaced.', { name: voice.name, from: plan.from + 1, to: plan.from + plan.bars })}
            </Note>
          )}
          {plan.outside > 0 && <Note>{t('{n} notes fall outside the recommended range and will be marked.', { n: plan.outside })}</Note>}
          <button type="button" className={primaryCls} onClick={place}>
            {t('Place on score')}
          </button>
          <Note>{t('The draft becomes ordinary notes: edit them with the keyboard, or undo with Ctrl+Z.')}</Note>
        </Section>
      )}
    </div>
  );
}

function medianMidi(r: MelodyExtractResult): number {
  const mids = r.notes.map((n) => n.midi).sort((a, b) => a - b);
  return mids[mids.length >> 1] ?? 60;
}

/** The pitched voice whose range centre lies nearest the extracted line. */
function closestVoice(
  tracks: { id: string; clef: string; range: { low: number; high: number } | null }[],
  r: MelodyExtractResult,
): string | undefined {
  const med = medianMidi(r);
  let best: string | undefined;
  let bestDist = Infinity;
  for (const tr of tracks) {
    if (tr.clef === 'percussion') continue;
    const rg = rangeFor(tr.range, tr.clef);
    const d = Math.abs((rg.low + rg.high) / 2 - med);
    if (d < bestDist) {
      bestDist = d;
      best = tr.id;
    }
  }
  return best;
}

function endCapture(c: Capture) {
  window.clearInterval(c.timer);
  c.stream.getTracks().forEach((track) => track.stop());
}

function formatClock(sec: number): string {
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
