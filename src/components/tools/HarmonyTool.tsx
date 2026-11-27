import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { KEY_FIFTHS } from '../../lib/music';
import { parseChord } from '../../harmony/chords';
import { HARMONY_PROVIDERS, localRulesProvider } from '../../harmony/providers';
import { JobCancelled, runJob } from '../../dsp/client';
import type { ExistingPolicy, HarmonyRequest, HarmonyRhythm } from '../../types/dsp';
import type { KeySignature, VoiceTrack } from '../../types/score';
import {
  applyTrackWrites,
  beatTicksOf,
  capacityOf,
  notesToMeasures,
  trackHasNotes,
  trackToGridNotes,
} from '../../arrange/scoreIO';
import { pickParts, presetsToAdd } from '../../arrange/ensemble';
import { VOICE_PRESETS } from '../../lib/factory';
import { btnCls, inputCls, Note, primaryCls, rangeFor, Row, Section, Segment } from './ui';
import { t as tr, useT } from '../../i18n';

const KEY_PC: Record<KeySignature, number> = {
  Cb: 11, Gb: 6, Db: 1, Ab: 8, Eb: 3, Bb: 10, F: 5, C: 0, G: 7, D: 2, A: 9, E: 4, B: 11, 'F#': 6, 'C#': 1,
};

/**
 * Chord-aware harmony for the current voice list. Works with any number of
 * voices in any order; each part stays inside its own recommended range.
 */
export function HarmonyTool() {
  const { tracks, activeTrackId, measureCount, keySignature } = useEditor(
    useShallow((s) => ({
      tracks: s.project.tracks,
      activeTrackId: s.activeTrackId,
      measureCount: s.project.measureCount,
      keySignature: s.project.keySignature,
    })),
  );
  const recordings = useMixer((s) => s.recordings);
  const t = useT();
  const [melodyId, setMelodyId] = useState(activeTrackId);
  const melody = tracks.find((t) => t.id === melodyId && t.clef !== 'percussion') ?? tracks.find((t) => t.clef !== 'percussion');
  const [fromBar, setFromBar] = useState(1);
  const [toBar, setToBar] = useState(measureCount);
  const [slots, setSlots] = useState<1 | 2>(1);
  const [chords, setChords] = useState<string[]>([]);
  const [rhythm, setRhythm] = useState<HarmonyRhythm>('block');
  const [syllable, setSyllable] = useState('oo');
  const [copyLyrics, setCopyLyrics] = useState(true);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [policy, setPolicy] = useState<ExistingPolicy>('skip');
  /** Ensemble size including the melody; 'custom' leaves the check boxes alone. */
  const [parts, setParts] = useState<'custom' | 2 | 3 | 4>('custom');
  const [providerId, setProviderId] = useState(localRulesProvider.id);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<{ tone: 'ok' | 'error'; lines: string[] } | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);

  // Follow the score length; keep the chosen range inside it.
  useEffect(() => {
    setToBar((v) => Math.min(Math.max(v, 1), measureCount));
    setFromBar((v) => Math.min(Math.max(v, 1), measureCount));
  }, [measureCount]);
  const from = Math.min(fromBar, toBar) - 1;
  const to = Math.max(fromBar, toBar);
  const nSlots = (to - from) * slots;

  useEffect(() => {
    setChords((c) => Array.from({ length: nSlots }, (_, i) => c[i] ?? ''));
  }, [nSlots]);

  const candidates = tracks.filter((t) => t.id !== melody?.id && t.clef !== 'percussion');
  const statusOf = (t: VoiceTrack) => ({ notes: trackHasNotes(t, from, to), take: !!recordings[t.id] });
  const targets = candidates.filter((t) => {
    if (excluded.has(t.id)) return false;
    const st = statusOf(t);
    return policy === 'overwrite' || (!st.notes && !st.take);
  });
  const skipped = candidates.filter((t) => !excluded.has(t.id) && !targets.includes(t));

  const melodyRange = melody ? rangeFor(melody.range, melody.clef) : { low: 60, high: 72 };
  const melodyCentre = (melodyRange.low + melodyRange.high) / 2;
  const candidateKey = candidates.map((c) => `${c.id}:${c.range?.low}-${c.range?.high}`).join(',');
  // Duet / trio / quartet: check the voices nearest below the melody, uncheck the rest.
  useEffect(() => {
    if (parts === 'custom') return;
    const picks = pickParts(
      candidates.map((c) => ({ id: c.id, ...rangeFor(c.range, c.clef) })),
      melodyCentre,
      parts - 1,
    );
    setExcluded(new Set(candidates.filter((c) => !picks.some((p) => p.id === c.id)).map((c) => c.id)));
    // candidateKey stands for `candidates` (a new array every render).
  }, [parts, melody?.id, melodyCentre, candidateKey]);
  const included = candidates.filter((c) => !excluded.has(c.id));
  const missing = parts === 'custom' ? 0 : Math.max(0, parts - 1 - included.length);
  const toAdd = missing
    ? presetsToAdd(
        melodyCentre,
        included.map((c) => rangeFor(c.range, c.clef)),
        missing,
        parts === 'custom' ? 0 : parts - 1,
      )
    : [];
  const addMissing = () => {
    const add = useEditor.getState().addPresetTrack;
    toAdd.forEach((p) => add(p));
  };
  const badChord = chords.findIndex((c) => c.trim() && !parseChord(c));

  const buildRequest = (): HarmonyRequest | null => {
    if (!melody) return null;
    const project = useEditor.getState().project;
    const cap = capacityOf(project);
    const notes = trackToGridNotes(melody, cap, from, to);
    const mr = melody.range ?? (notes.length
      ? { low: Math.min(...notes.map((n) => n.midi)), high: Math.max(...notes.map((n) => n.midi)) }
      : rangeFor(null, melody.clef));
    return {
      tonicPc: KEY_PC[project.keySignature],
      preferFlats: KEY_FIFTHS[project.keySignature] < 0,
      measureTicks: cap,
      beatTicks: beatTicksOf(project),
      fromMeasure: from,
      toMeasure: to,
      slotsPerMeasure: slots,
      chords,
      melody: { low: mr.low, high: mr.high, notes },
      voices: targets.map((t) => ({ trackId: t.id, name: t.name, ...rangeFor(t.range, t.clef) })),
      rhythm,
      syllable: syllable.trim(),
      copyLyrics,
    };
  };

  const suggest = async () => {
    const req = buildRequest();
    if (!req) return;
    setBusy(true);
    const job = runJob({ kind: 'suggest', request: req });
    cancelRef.current = job.cancel;
    try {
      const { chords: suggested } = await job.promise;
      setChords((c) => suggested.map((s, i) => (c[i]?.trim() ? c[i] : s)));
    } catch (err) {
      if (!(err instanceof JobCancelled)) setReport({ tone: 'error', lines: [(err as Error).message] });
    } finally {
      setBusy(false);
      cancelRef.current = null;
    }
  };

  const generate = async () => {
    const req = buildRequest();
    const provider = HARMONY_PROVIDERS.find((p) => p.id === providerId) ?? localRulesProvider;
    if (!req) return;
    if (!req.voices.length) {
      setReport({ tone: 'error', lines: [tr('No voice to write: every voice is excluded or skipped.')] });
      return;
    }
    setBusy(true);
    setReport(null);
    const job = provider.generate(req);
    cancelRef.current = job.cancel;
    try {
      const result = await job.promise;
      const project = useEditor.getState().project;
      const cap = capacityOf(project);
      const writes = result.voices.map((v) => ({
        trackId: v.trackId,
        measures: notesToMeasures(v.notes, from, to - from, cap, beatTicksOf(project), project.keySignature),
      }));
      const names = targets.map((v) => v.name);
      applyTrackWrites(writes, from, {
        status: tr('Harmony written to {names} (bars {from}-{to}). Ctrl+Z undoes.', { names: names.join(', '), from: from + 1, to }),
      });
      setChords(result.chords);
      setReport({
        tone: 'ok',
        lines: [
          tr('Wrote {names}.', { names: names.join(', ') }),
          ...(skipped.length ? [tr('Skipped (already has notes or a take): {names}.', { names: skipped.map((v) => v.name).join(', ') })] : []),
          ...result.warnings.map((w) => tr(w)),
        ],
      });
    } catch (err) {
      if (!(err instanceof JobCancelled)) setReport({ tone: 'error', lines: [(err as Error).message] });
    } finally {
      setBusy(false);
      cancelRef.current = null;
    }
  };

  const slotLabel = useMemo(
    () => (i: number) => `${from + Math.floor(i / slots) + 1}${slots === 2 ? (i % 2 ? 'b' : 'a') : ''}`,
    [from, slots],
  );

  if (!melody) return <Note>{t('Add a pitched voice first.')}</Note>;

  return (
    <div className="space-y-3">
      <Section title="Melody and bars">
        <Row label="Melody">
          <select className={`${inputCls} flex-1`} value={melody.id} onChange={(e) => setMelodyId(e.target.value)}>
            {tracks
              .filter((t) => t.clef !== 'percussion')
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        </Row>
        <Row label="Bars">
          <input
            type="number"
            min={1}
            max={measureCount}
            className={`${inputCls} w-16`}
            value={fromBar}
            onChange={(e) => setFromBar(Math.max(1, Math.min(measureCount, Math.round(Number(e.target.value)) || 1)))}
          />
          <span className="text-slate-500">{t('to')}</span>
          <input
            type="number"
            min={1}
            max={measureCount}
            className={`${inputCls} w-16`}
            value={toBar}
            onChange={(e) => setToBar(Math.max(1, Math.min(measureCount, Math.round(Number(e.target.value)) || 1)))}
          />
        </Row>
      </Section>

      <Section
        title={t('Chords (key {key})', { key: keySignature })}
        aside={
          <div className="flex gap-1">
            <button type="button" className={btnCls} disabled={busy} onClick={suggest} title={t('Fill empty slots from the melody')}>
              {t('Suggest')}
            </button>
            <button type="button" className={btnCls} disabled={busy} onClick={() => setChords((c) => c.map(() => ''))}>
              {t('Clear')}
            </button>
          </div>
        }
      >
        <Row label="Changes">
          <Segment
            label="Chord changes per bar"
            value={slots}
            options={[
              { id: 1, label: 'Per bar' },
              { id: 2, label: 'Half bar' },
            ]}
            onChange={setSlots}
          />
        </Row>
        <div className="grid max-h-48 grid-cols-4 gap-1 overflow-y-auto pr-1">
          {chords.map((c, i) => {
            const bad = c.trim() !== '' && !parseChord(c);
            return (
              <label key={i} className="flex flex-col">
                <span className="text-[10px] text-slate-500">{slotLabel(i)}</span>
                <input
                  value={c}
                  placeholder={t('auto')}
                  onChange={(e) => setChords((all) => all.map((v, j) => (j === i ? e.target.value : v)))}
                  className={`${inputCls} w-full ${bad ? 'border-red-500' : ''}`}
                  aria-label={t('Chord for bar {bar}', { bar: slotLabel(i) })}
                />
              </label>
            );
          })}
        </div>
        <Note>{t('Type chords such as C, Am, F/A, G7, Dm7, Bb, Csus4. Empty slots are chosen from the melody.')}</Note>
        {badChord >= 0 && <Note tone="error">{t('Chord {bar} is not recognised.', { bar: slotLabel(badChord) })}</Note>}
      </Section>

      <Section title="Voices">
        <Row label="Parts">
          <Segment
            label="Number of parts including the melody"
            value={parts}
            options={[
              { id: 'custom', label: 'Custom' },
              { id: 2, label: 'Duet' },
              { id: 3, label: 'Trio' },
              { id: 4, label: 'Quartet' },
            ]}
            onChange={setParts}
          />
        </Row>
        {parts !== 'custom' && (
          <Note>
            {t('{n} part(s) under the melody, nearest first. Duets and trios move in 3rds and 6ths with the melody.', { n: parts - 1 })}
          </Note>
        )}
        {missing > 0 && (
          <div className="flex items-center gap-2">
            <Note tone="error">{t('{n} more voice(s) needed.', { n: missing })}</Note>
            <button type="button" className={btnCls} onClick={addMissing}>
              {t('Add {names}', { names: toAdd.map((p) => t(VOICE_PRESETS[p].name)).join(', ') })}
            </button>
          </div>
        )}
        <Row label="Rhythm">
          <Segment
            label="Harmony rhythm"
            value={rhythm}
            options={[
              { id: 'block', label: 'Sustain' },
              { id: 'pulse', label: 'Beats' },
              { id: 'follow', label: 'Melody' },
            ]}
            onChange={setRhythm}
          />
        </Row>
        {rhythm === 'follow' ? (
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={copyLyrics} onChange={(e) => setCopyLyrics(e.target.checked)} />
            {t('Copy the melody lyrics')}
          </label>
        ) : (
          <Row label="Syllable">
            <input className={`${inputCls} w-24`} value={syllable} onChange={(e) => setSyllable(e.target.value)} />
          </Row>
        )}
        <ul className="space-y-1">
          {candidates.map((c) => {
            const st = statusOf(c);
            const r = rangeFor(c.range, c.clef);
            const included = !excluded.has(c.id);
            const willSkip = included && !targets.includes(c);
            return (
              <li key={c.id} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={included}
                  onChange={(e) => {
                    setParts('custom');
                    setExcluded((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.delete(c.id);
                      else n.add(c.id);
                      return n;
                    });
                  }}
                  aria-label={t('Include {name}', { name: c.name })}
                />
                <span className={`flex-1 ${willSkip ? 'text-slate-500 line-through' : 'text-slate-200'}`}>{c.name}</span>
                <span className="font-mono text-[10px] text-slate-500">
                  {r.low}-{r.high}
                </span>
                {st.notes && <span className="rounded bg-slate-700 px-1 text-[10px] text-slate-300">{t('notes')}</span>}
                {st.take && <span className="rounded bg-emerald-900/60 px-1 text-[10px] text-emerald-300">{t('take')}</span>}
              </li>
            );
          })}
          {!candidates.length && <Note>{t('Add more voices to harmonise.')}</Note>}
        </ul>
        <Row label="Existing">
          <Segment
            label="Voices that already have notes or a take"
            value={policy}
            options={[
              { id: 'skip', label: 'Skip' },
              { id: 'overwrite', label: 'Overwrite' },
            ]}
            onChange={setPolicy}
          />
        </Row>
        <Note>
          {policy === 'skip'
            ? t('Voices that already have notes in these bars, or a recorded take, are left untouched.')
            : t('Notes in these bars are replaced. Recorded takes are kept and can still be played.')}
        </Note>
      </Section>

      <Section title="Engine">
        <select className={`${inputCls} w-full`} value={providerId} onChange={(e) => setProviderId(e.target.value)}>
          {HARMONY_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id} disabled={!p.isReady()}>
              {t(p.label)}
              {p.isReady() ? '' : t(' - not connected')}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={primaryCls}
          disabled={busy || badChord >= 0 || !targets.length}
          onClick={generate}
        >
          {busy ? t('Working') : t('Generate for {n} voice(s)', { n: targets.length })}
        </button>
        {report && (
          <div className="space-y-0.5">
            {report.lines.map((l, i) => (
              <Note key={i} tone={report.tone === 'error' ? 'error' : i === 0 ? 'ok' : 'muted'}>
                {t(l)}
              </Note>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
