import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { getAudioContext } from '../../audio/context';
import { JobCancelled, monoOf, runJob } from '../../dsp/client';
import type { MelodyExtractResult } from '../../types/dsp';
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
  | { kind: 'analysing'; stage: string; value: number }
  | { kind: 'error'; message: string };

/**
 * MP3 (or any browser-decodable audio) -> monophonic melody draft on the
 * score. Decoding uses Web Audio; analysis runs in a worker.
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
  const [vocalOnly, setVocalOnly] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [result, setResult] = useState<MelodyExtractResult | null>(null);

  const [targetId, setTargetId] = useState(activeTrackId);
  const [startBar, setStartBar] = useState(1);
  const [octave, setOctave] = useState<'auto' | number>('auto');
  const [applyTempo, setApplyTempo] = useState(true);
  const [applyKey, setApplyKey] = useState(true);

  useEffect(() => () => cancelRef.current?.(), []);
  const target = tracks.find((t) => t.id === targetId) ?? tracks.find((t) => t.id === activeTrackId) ?? tracks[0];
  const pitched = tracks.filter((t) => t.clef !== 'percussion');

  const choose = async (f: File) => {
    cancelRef.current?.();
    setResult(null);
    setPhase({ kind: 'decoding' });
    try {
      const buffer = await getAudioContext().decodeAudioData(await f.arrayBuffer());
      setFile({ name: f.name, buffer });
      setStartSec(0);
      setEndSec(Math.floor(buffer.duration * 10) / 10);
      setPhase({ kind: 'idle' });
    } catch {
      setFile(null);
      setPhase({ kind: 'error', message: tr('This file could not be decoded. Use an MP3, WAV, OGG or M4A file.') });
    }
  };

  const analyse = async () => {
    if (!file) return;
    setResult(null);
    const sr = file.buffer.sampleRate;
    const stereo = vocalOnly && file.buffer.numberOfChannels >= 2;
    const job = runJob(
      {
        kind: 'melody',
        // Copies: the arrays are transferred to the worker.
        pcm: stereo ? file.buffer.getChannelData(0).slice() : monoOf(file.buffer),
        right: stereo ? file.buffer.getChannelData(1).slice() : undefined,
        sampleRate: sr,
        options: {
          startSec,
          endSec,
          fixedBpm: tempoMode === 'project' ? tempo : null,
          gridTicks: grid,
          minMidi: 40,
          maxMidi: 84,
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
      setTargetId(activeTrackId);
    } catch (err) {
      setPhase(err instanceof JobCancelled ? { kind: 'idle' } : { kind: 'error', message: (err as Error).message });
    } finally {
      cancelRef.current = null;
    }
  };

  /** Octave shift that moves the melody's median into the target voice's range. */
  const shift = useMemo(() => {
    if (!result || !target) return 0;
    if (octave !== 'auto') return octave * 12;
    const mids = result.notes.map((n) => n.midi).sort((a, b) => a - b);
    const med = mids[mids.length >> 1] ?? 60;
    const r = rangeFor(target.range, target.clef);
    return 12 * Math.round(((r.low + r.high) / 2 - med) / 12);
  }, [result, target, octave]);

  const plan = useMemo(() => {
    if (!result || !target) return null;
    const project = useEditor.getState().project;
    const cap = capacityOf(project);
    const lastTick = Math.max(0, ...result.notes.map((n) => n.endTick));
    const bars = Math.max(1, Math.ceil(lastTick / cap));
    const from = Math.max(0, startBar - 1);
    const overwrite = trackHasNotes(target, from, Math.min(measureCount, from + bars));
    const r = target.range;
    const outside = r
      ? result.notes.filter((n) => n.midi + shift < r.low || n.midi + shift > r.high).length
      : 0;
    return { bars, from, overwrite, outside };
  }, [result, target, startBar, shift, measureCount]);

  const place = () => {
    if (!result || !target || !plan) return;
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
    applyTrackWrites([{ trackId: target.id, measures }], plan.from, {
      tempo: applyTempo && tempoMode === 'detect' ? result.bpm : undefined,
      keySignature: applyKey ? key : undefined,
      status: tr('Placed {n} notes in {name}, bars {from}-{to}. Ctrl+Z undoes.', {
        n: result.notes.length,
        name: target.name,
        from: plan.from + 1,
        to: plan.from + plan.bars,
      }),
    });
    useEditor.getState().setActiveTrack(target.id);
  };

  const busy = phase.kind === 'decoding' || phase.kind === 'analysing';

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
        {file && (
          <>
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
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={vocalOnly && file.buffer.numberOfChannels >= 2}
                disabled={busy || file.buffer.numberOfChannels < 2}
                onChange={(e) => setVocalOnly(e.target.checked)}
              />
              {t('Vocal emphasis (keep the centre of the stereo mix)')}
            </label>
            <Note>
              {file.buffer.numberOfChannels < 2
                ? t('Only for stereo files: this file is mono.')
                : t('Lowers instruments panned to the sides and the bass range before analysing. Helps when the accompaniment drowns the singer; centre-panned drums and bass stay. Try it on and off and compare.')}
            </Note>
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

      {result && target && plan && (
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
            <select className={`${inputCls} flex-1`} value={target.id} onChange={(e) => setTargetId(e.target.value)}>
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
              {t('{name} already has notes in bars {from}-{to}; they will be replaced.', { name: target.name, from: plan.from + 1, to: plan.from + plan.bars })}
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
