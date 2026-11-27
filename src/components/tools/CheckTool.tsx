import { useEffect, useMemo, useState } from 'react';
import { useEditor } from '../../store/projectStore';
import {
  analyse,
  buildModel,
  suggestFix,
  withPitch,
  type CheckModel,
  type HarmonyIssue,
  type IssueKind,
  type PitchFix,
} from '../../harmony/check';
import { midiToPitch } from '../../arrange/scoreIO';
import { pitchToName } from '../../lib/music';
import type { KeySignature, ScoreProject } from '../../types/score';
import { btnCls, Note, primaryCls, Section } from './ui';
import { t as tr, useT } from '../../i18n';

/**
 * Harmony check: finds parallel fifths / octaves, unresolved dissonances and
 * voice crossings in the written parts, asks about each one, and applies the
 * suggested pitch change on request. Dissonance is never fixed without asking,
 * since it is often intended. "Keep" choices are remembered per project in
 * this browser.
 */

type Filter = 'parallel' | 'dissonance' | 'crossing';

const FILTER_OF: Record<IssueKind, Filter> = {
  parallel5: 'parallel',
  parallel8: 'parallel',
  dissonance: 'dissonance',
  crossing: 'crossing',
};

const KIND_LABEL: Record<IssueKind, string> = {
  parallel5: 'Parallel fifths',
  parallel8: 'Parallel octaves',
  dissonance: 'Unresolved dissonance',
  crossing: 'Voice crossing',
};

const KIND_TONE: Record<IssueKind, string> = {
  parallel5: 'bg-amber-500/15 text-amber-200 border-amber-500/40',
  parallel8: 'bg-amber-500/15 text-amber-200 border-amber-500/40',
  dissonance: 'bg-rose-500/15 text-rose-200 border-rose-500/40',
  crossing: 'bg-sky-500/15 text-sky-200 border-sky-500/40',
};

const INTERVAL: Record<number, string> = {
  1: 'minor 2nd',
  2: 'major 2nd',
  5: 'perfect 4th',
  6: 'tritone',
  10: 'minor 7th',
  11: 'major 7th',
};

const storeKey = (projectId: string) => `acs.harmonyCheck.kept.${projectId}`;

function loadKept(projectId: string): Set<string> {
  try {
    const raw = localStorage.getItem(storeKey(projectId));
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveKept(projectId: string, kept: Set<string>) {
  try {
    localStorage.setItem(storeKey(projectId), JSON.stringify([...kept]));
  } catch {
    /* storage blocked: the choice lasts for this session only */
  }
}

/** Writes pitch changes into the score as one edit (one undo step). */
function writeFixes(model: CheckModel, fixes: PitchFix[], status: string) {
  const p = useEditor.getState().project;
  const byTrack = new Map<string, { refs: { mi: number; ei: number }[]; to: number }[]>();
  for (const f of fixes) {
    const v = model.voices[f.voice];
    const list = byTrack.get(v.trackId) ?? [];
    list.push({ refs: v.notes[f.note].refs, to: f.to });
    byTrack.set(v.trackId, list);
  }
  const tracks = p.tracks.map((t) => {
    const changes = byTrack.get(t.id);
    if (!changes) return t;
    const measures = t.measures.slice();
    const copied = new Set<number>();
    for (const c of changes) {
      const pitch = midiToPitch(c.to, p.keySignature);
      for (const { mi, ei } of c.refs) {
        if (!copied.has(mi)) {
          measures[mi] = { ...measures[mi], events: measures[mi].events.slice() };
          copied.add(mi);
        }
        const e = measures[mi].events[ei];
        if (e?.kind === 'note') measures[mi].events[ei] = { ...e, pitch: { ...pitch } };
      }
    }
    return { ...t, measures };
  });
  const project: ScoreProject = { ...p, tracks };
  useEditor.setState({ project, status, statusTone: 'info' });
}

export function CheckTool() {
  const t = useT();
  const project = useEditor((s) => s.project);
  const [active, setActive] = useState(false);
  const [filters, setFilters] = useState<Record<Filter, boolean>>({ parallel: true, dissonance: true, crossing: true });
  const [kept, setKept] = useState<Set<string>>(() => loadKept(project.id));
  const [fixes, setFixes] = useState<Map<string, PitchFix | null>>(new Map());

  useEffect(() => setKept(loadKept(project.id)), [project.id]);

  // Re-checks after every edit while the results are shown.
  const model = useMemo(() => (active ? buildModel(project) : null), [active, project]);
  const all = useMemo(() => (model ? analyse(model) : []), [model]);
  const shown = all.filter((i) => filters[FILTER_OF[i.kind]] && !kept.has(i.key));
  const keptCount = all.filter((i) => kept.has(i.key)).length;

  // Fix suggestions are searched a few at a time so the panel stays responsive.
  useEffect(() => {
    if (!model) return;
    let cancelled = false;
    const out = new Map<string, PitchFix | null>();
    setFixes(new Map());
    let i = 0;
    const step = () => {
      if (cancelled) return;
      const t0 = performance.now();
      while (i < all.length && performance.now() - t0 < 12) {
        out.set(all[i].key, suggestFix(model, all[i]));
        i++;
      }
      setFixes(new Map(out));
      if (i < all.length) window.setTimeout(step, 0);
    };
    window.setTimeout(step, 0);
    return () => {
      cancelled = true;
    };
  }, [model, all]);

  const keep = (issue: HarmonyIssue) => {
    const next = new Set(kept).add(issue.key);
    setKept(next);
    saveKept(project.id, next);
  };

  const resetKept = () => {
    setKept(new Set());
    saveKept(project.id, new Set());
  };

  const goTo = (issue: HarmonyIssue) => {
    if (!model) return;
    const ref = issue.notes[0];
    const v = model.voices[ref.voice];
    const r = v.notes[ref.note].refs[0];
    useEditor.getState().setCursor(v.trackId, r.mi, r.ei + 1);
  };

  const key = project.keySignature as KeySignature;
  const name = (midi: number) => pitchToName(midiToPitch(midi, key));

  const applyOne = (issue: HarmonyIssue) => {
    const f = fixes.get(issue.key);
    if (!model || !f) return;
    const v = model.voices[f.voice];
    writeFixes(
      model,
      [f],
      tr('{voice}: {from} -> {to}. Ctrl+Z undoes.', { voice: v.name, from: name(v.notes[f.note].midi), to: name(f.to) }),
    );
  };

  /** Applies every suggested fix except dissonances (those are asked one by one), re-checking after each. */
  const applyStructural = () => {
    if (!model) return;
    let m = model;
    const done = new Map<string, PitchFix>();
    const tried = new Set<string>();
    for (let guard = 0; guard < 200; guard++) {
      const issues = analyse(m).filter(
        (i) => i.kind !== 'dissonance' && filters[FILTER_OF[i.kind]] && !kept.has(i.key) && !tried.has(i.key),
      );
      let applied = false;
      for (const is of issues) {
        tried.add(is.key);
        const f = suggestFix(m, is);
        if (!f) continue;
        m = withPitch(m, f.voice, f.note, f.to);
        done.set(`${f.voice}:${f.note}`, f);
        applied = true;
        break;
      }
      if (!applied) break;
    }
    if (!done.size) return;
    writeFixes(model, [...done.values()], tr('Applied {n} fixes. Ctrl+Z undoes them all.', { n: done.size }));
  };

  if (project.mode === 'samulnori') {
    return <Note>{t('The harmony check is for pitched scores. It does not apply to samulnori scores.')}</Note>;
  }

  const structuralFixable = shown.filter((i) => i.kind !== 'dissonance' && fixes.get(i.key)).length;
  const pending = model ? all.length - fixes.size : 0;
  const pos = (tick: number) => {
    if (!model) return '';
    const bar = Math.floor(tick / model.capacity) + 1;
    const beat = Math.round(((tick % model.capacity) / model.beatTicks) * 2) / 2 + 1;
    return t('Bar {bar}, beat {beat}', { bar, beat });
  };

  return (
    <div className="space-y-3">
      <Section title="Harmony check">
        <Note>
          {t('Looks for parallel fifths and octaves, dissonances that are not resolved, and parts that cross. Each finding is explained and you decide: fix it, or keep it as written.')}
        </Note>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-300">
          {(
            [
              ['parallel', 'Parallel 5ths / 8ves'],
              ['dissonance', 'Dissonance'],
              ['crossing', 'Voice crossing'],
            ] as [Filter, string][]
          ).map(([id, label]) => (
            <label key={id} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={filters[id]}
                onChange={(e) => setFilters((f) => ({ ...f, [id]: e.target.checked }))}
              />
              {t(label)}
            </label>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={primaryCls} onClick={() => setActive(true)} disabled={active}>
            {active ? t('Checking as you edit') : t('Check the score')}
          </button>
          {active && (
            <button type="button" className={btnCls} onClick={() => setActive(false)}>
              {t('Stop')}
            </button>
          )}
        </div>
        {model && model.voices.length < 2 && <Note tone="error">{t('At least two parts with notes are needed.')}</Note>}
      </Section>

      {model && model.voices.length >= 2 && (
        <Section
          title="Findings"
          aside={
            keptCount > 0 ? (
              <button type="button" className="text-[11px] text-slate-400 hover:text-slate-200" onClick={resetKept}>
                {t('Show {n} kept', { n: keptCount })}
              </button>
            ) : undefined
          }
        >
          {shown.length === 0 ? (
            <Note tone="ok">
              {keptCount > 0 ? t('Nothing left to review. Kept findings are hidden.') : t('No problems found.')}
            </Note>
          ) : (
            <>
              <p className="text-xs text-slate-200">{t('{n} to review', { n: shown.length })}</p>
              {structuralFixable > 0 && (
                <div className="space-y-1">
                  <button type="button" className={btnCls} onClick={applyStructural}>
                    {t('Apply suggested fixes except dissonances')}
                  </button>
                  <Note>{t('Dissonances are never fixed in bulk; each one is asked below.')}</Note>
                </div>
              )}
              {pending > 0 && <Note>{t('Looking for fixes ({n} left)', { n: pending })}</Note>}
              <ul className="space-y-2">
                {shown.map((is) => (
                  <IssueCard
                    key={is.key}
                    issue={is}
                    model={model}
                    fix={fixes.get(is.key)}
                    searching={!fixes.has(is.key)}
                    name={name}
                    pos={pos(is.start)}
                    onGo={() => goTo(is)}
                    onFix={() => applyOne(is)}
                    onKeep={() => keep(is)}
                  />
                ))}
              </ul>
            </>
          )}
        </Section>
      )}
    </div>
  );
}

function IssueCard({
  issue,
  model,
  fix,
  searching,
  name,
  pos,
  onGo,
  onFix,
  onKeep,
}: {
  issue: HarmonyIssue;
  model: CheckModel;
  fix: PitchFix | null | undefined;
  searching: boolean;
  name: (midi: number) => string;
  pos: string;
  onGo: () => void;
  onFix: () => void;
  onKeep: () => void;
}) {
  const t = useT();
  const v = (i: number) => model.voices[i].name;
  const first = issue.notes[0];
  const firstNote = model.voices[first.voice].notes[first.note];
  let text: string;
  switch (issue.kind) {
    case 'parallel5':
      text = t('{a} and {b} move the same way from one perfect fifth into another, so the two parts lose their independence.', {
        a: v(issue.voices[0]),
        b: v(issue.voices[1]),
      });
      break;
    case 'parallel8':
      text = t('{a} and {b} move in parallel octaves or unisons, so they sound like one part.', {
        a: v(issue.voices[0]),
        b: v(issue.voices[1]),
      });
      break;
    case 'dissonance':
      text = t('{note} in {voice} is not in the {chord} chord here and clashes with {other} ({interval}). It is not resolved by step.', {
        note: name(firstNote.midi),
        voice: v(first.voice),
        chord: issue.chord ?? '?',
        other: v(issue.against ?? issue.voices[1]),
        interval: t(INTERVAL[issue.interval ?? 1] ?? 'dissonance'),
      });
      break;
    case 'crossing':
      text = t('{lower} goes above {upper}.', { lower: v(issue.voices[1]), upper: v(issue.voices[0]) });
      break;
  }
  const fixLabel = fix
    ? t('Fix: {voice} {from} -> {to}', {
        voice: v(fix.voice),
        from: name(model.voices[fix.voice].notes[fix.note].midi),
        to: name(fix.to),
      })
    : null;
  return (
    <li className="space-y-1.5 rounded border border-slate-700 bg-slate-900/60 p-2">
      <div className="flex items-center gap-1.5">
        <span className={`rounded border px-1.5 py-px text-[10px] font-semibold ${KIND_TONE[issue.kind]}`}>
          {t(KIND_LABEL[issue.kind])}
        </span>
        <button type="button" className="text-[11px] text-blue-300 hover:underline" onClick={onGo} title={t('Show in score')}>
          {pos}
        </button>
        {issue.count > 1 && <span className="text-[11px] text-slate-500">{t('{n} times in a row', { n: issue.count })}</span>}
      </div>
      <p className="text-xs leading-snug text-slate-200">{text}</p>
      {issue.kind === 'dissonance' && <p className="text-xs font-semibold text-rose-200">{t('Is this dissonance intended?')}</p>}
      {issue.kind === 'parallel8' && issue.count > 2 && (
        <Note>{t('A long run like this is usually deliberate doubling. Keep it if the parts are meant to sing together.')}</Note>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {fix && (
          <button type="button" className={btnCls} onClick={onFix}>
            {issue.kind === 'dissonance' ? t('No, {fix}', { fix: fixLabel ?? '' }) : fixLabel}
          </button>
        )}
        <button type="button" className={btnCls} onClick={onKeep}>
          {issue.kind === 'dissonance' ? t('Yes, keep it') : t('Keep as written')}
        </button>
        {!fix && !searching && <span className="text-[11px] text-slate-500">{t('No automatic fix: edit it in the score.')}</span>}
        {searching && <span className="text-[11px] text-slate-500">{t('Looking for a fix')}</span>}
      </div>
    </li>
  );
}
