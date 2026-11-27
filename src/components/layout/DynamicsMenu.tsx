import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { orderedSelection, useEditor } from '../../store/projectStore';
import { BASIC_LEVELS } from '../../lib/dynamics';
import type { DynamicLevel, Hairpin, NoteStress } from '../../types/score';
import { useT } from '../../i18n';

/**
 * Footer pop-up buttons for dynamics (staff modes). "Dynamics" holds the six
 * basic levels; "More marks" holds ppp / fff, hairpins and note emphasis.
 * They act on the bars of the drag selection, else on the cursor's bar.
 */

const btn =
  'flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors';
const off = 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500';
const on = 'border-blue-500 bg-blue-600/20 text-blue-200';
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

/** Reading, meaning and ensemble tip of each mark (English keys, translated). */
const LEVEL_INFO: Record<DynamicLevel, [string, string, string]> = {
  ppp: ['pianississimo', 'As softly as possible', 'For extreme effects; keep the tone alive'],
  pp: ['pianissimo', 'Very soft', 'Keep the sound unbroken with a long, light breath or bow'],
  p: ['piano', 'Soft', 'Basic size for accompaniment that leaves room for the melody'],
  mp: ['mezzo piano', 'Moderately soft', 'Natural, relaxed level below the middle'],
  mf: ['mezzo forte', 'Moderately loud', 'The most common level, the reference of the ensemble'],
  f: ['forte', 'Loud', 'Let the instrument resonate instead of pushing'],
  ff: ['fortissimo', 'Very loud', 'Grand, but keep the pitch from going sharp or flat'],
  fff: ['fortississimo', 'As loudly as possible', 'For extreme effects; keep the tone controlled'],
};

const MORE_LEVELS: DynamicLevel[] = ['ppp', 'fff'];

const HAIRPINS: { kind: Hairpin; label: string; name: string; tip: string }[] = [
  {
    kind: 'cresc',
    label: 'cresc. <',
    name: 'Crescendo: gradually louder',
    tip: 'Save energy for the goal, then open up at the end',
  },
  {
    kind: 'dim',
    label: 'dim. >',
    name: 'Decrescendo: gradually softer',
    tip: 'Keep the tempo as the sound fades',
  },
];

const STRESSES: { stress: NoteStress; label: string; name: string }[] = [
  { stress: 'sf', label: 'sf', name: 'Sforzando: this note suddenly strong' },
  { stress: 'sfz', label: 'sfz', name: 'Sforzato: this note suddenly strong, a little more' },
  { stress: 'fp', label: 'fp', name: 'Fortepiano: strong, then at once soft' },
  { stress: 'accent', label: '>', name: 'Accent: a little stronger and clearer than the notes around it' },
];

type Which = 'basic' | 'more' | null;

export function DynamicsMenu() {
  const t = useT();
  const [open, setOpen] = useState<Which>(null);
  const [allParts, setAllParts] = useState(true);
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 0, bottom: 0 });
  const basicRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const st = useEditor(
    useShallow((s) => {
      let from = s.cursor.measureIndex;
      let to = from;
      if (s.selection) {
        const [a, b] = orderedSelection(s.selection);
        from = a.measureIndex;
        to = b.measureIndex;
      }
      const track = s.project.tracks.find((x) => x.id === (s.selection?.trackId ?? s.activeTrackId));
      const dyn = track?.measures[from]?.dyn;
      const current = track?.measures[s.cursor.measureIndex]?.events[s.cursor.index - 1];
      return {
        from,
        to,
        level: dyn?.level ?? null,
        hairpin: dyn?.hairpin ?? null,
        stress: current?.kind === 'note' ? current.stress ?? null : null,
        trackName: track?.name ?? '',
      };
    }),
  );

  // The footer scrolls sideways, which would clip a normal pop-up: place it fixed above the button.
  const toggle = (which: Exclude<Which, null>) => {
    if (open === which) {
      setOpen(null);
      return;
    }
    const el = (which === 'basic' ? basicRef : moreRef).current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 348)), bottom: window.innerHeight - r.top + 6 });
    }
    setOpen(which);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || basicRef.current?.contains(target) || moreRef.current?.contains(target)) return;
      setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const a = useEditor.getState();
  const bars = st.from === st.to ? `${st.from + 1}` : `${st.from + 1}-${st.to + 1}`;

  const levelButton = (level: DynamicLevel) => {
    const [reading, meaning, tip] = LEVEL_INFO[level];
    return (
      <button
        key={level}
        type="button"
        onMouseDown={keepFocus}
        onClick={() => a.setDynamicLevel(level, allParts)}
        className={`flex flex-col items-center rounded-md border px-1 py-1.5 transition-colors ${st.level === level ? on : off}`}
        title={`${level} - ${reading}: ${t(meaning)}\n${t(tip)}`}
      >
        <span className="font-serif text-lg font-bold italic leading-none">{level}</span>
        <span className="mt-1 text-[10px] leading-tight text-slate-400">{t(meaning)}</span>
      </button>
    );
  };

  const scope = (
    <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-slate-400">
      <span>
        {t('Bar {bar}', { bar: bars })}
        {!allParts && st.trackName ? ` · ${st.trackName}` : ''}
      </span>
      <div className="flex overflow-hidden rounded border border-slate-700">
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => setAllParts(true)}
          className={`px-2 py-0.5 ${allParts ? 'bg-blue-600/30 text-blue-100' : 'text-slate-400 hover:text-slate-200'}`}
        >
          {t('All parts')}
        </button>
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => setAllParts(false)}
          className={`px-2 py-0.5 ${!allParts ? 'bg-blue-600/30 text-blue-100' : 'text-slate-400 hover:text-slate-200'}`}
        >
          {t('This part')}
        </button>
      </div>
    </div>
  );

  return (
    <>
      <div className="h-6 w-px shrink-0 bg-slate-700" />
      <button
        ref={basicRef}
        type="button"
        onMouseDown={keepFocus}
        onClick={() => toggle('basic')}
        className={`${btn} ${open === 'basic' || st.level ? on : off}`}
        title={t('Dynamics: pp, p, mp, mf, f, ff for the selected bars')}
      >
        <span className="font-serif text-sm font-bold italic">{st.level ?? 'mf'}</span>
        {t('Dynamics')} <span className="text-[9px]">▲</span>
      </button>
      <button
        ref={moreRef}
        type="button"
        onMouseDown={keepFocus}
        onClick={() => toggle('more')}
        className={`${btn} ${open === 'more' || st.hairpin || st.stress ? on : off}`}
        title={t('Other dynamics marks: ppp, fff, crescendo, decrescendo, sf, sfz, fp, accent')}
      >
        <span className="font-serif text-sm font-bold italic">{'<'}&thinsp;sf</span>
        {t('More marks')} <span className="text-[9px]">▲</span>
      </button>

      {open && (
        <div
          ref={panelRef}
          onMouseDown={keepFocus}
          className="fixed z-50 w-[340px] rounded-lg border border-slate-700 bg-[#0F172A] p-3 text-slate-200 shadow-2xl"
          style={{ left: pos.left, bottom: pos.bottom }}
          role="dialog"
          aria-label={open === 'basic' ? t('Dynamics') : t('More marks')}
        >
          {scope}
          {open === 'basic' ? (
            <>
              <div className="mb-1 text-[11px] font-semibold text-slate-300">{t('Basic dynamics (soft to loud)')}</div>
              <div className="grid grid-cols-6 gap-1">{BASIC_LEVELS.map(levelButton)}</div>
              <p className="mt-2 text-[10px] leading-snug text-slate-500">
                {t('Written at the start of the bar and kept until the next mark. Press the same mark again to remove it. Unmarked music plays at mf.')}
              </p>
            </>
          ) : (
            <>
              <div className="mb-1 text-[11px] font-semibold text-slate-300">{t('Extreme levels')}</div>
              <div className="grid grid-cols-6 gap-1">{MORE_LEVELS.map(levelButton)}</div>

              <div className="mb-1 mt-3 text-[11px] font-semibold text-slate-300">{t('Gradual change (whole bars)')}</div>
              <div className="grid grid-cols-2 gap-1">
                {HAIRPINS.map((h) => (
                  <button
                    key={h.kind}
                    type="button"
                    onMouseDown={keepFocus}
                    onClick={() => a.setHairpin(h.kind, allParts)}
                    className={`flex flex-col items-start rounded-md border px-2 py-1.5 text-left transition-colors ${st.hairpin === h.kind ? on : off}`}
                    title={`${t(h.name)}\n${t(h.tip)}`}
                  >
                    <span className="font-serif text-sm font-bold italic">{h.label}</span>
                    <span className="text-[10px] leading-tight text-slate-400">{t(h.name)}</span>
                  </button>
                ))}
              </div>

              <div className="mb-1 mt-3 text-[11px] font-semibold text-slate-300">{t('Emphasis of single notes')}</div>
              <div className="grid grid-cols-4 gap-1">
                {STRESSES.map((x) => (
                  <button
                    key={x.stress}
                    type="button"
                    onMouseDown={keepFocus}
                    onClick={() => a.setNoteStress(x.stress)}
                    className={`flex h-9 items-center justify-center rounded-md border font-serif text-base font-bold italic transition-colors ${st.stress === x.stress ? on : off}`}
                    title={t(x.name)}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[10px] leading-snug text-slate-500">
                {t('Applies to the clicked note, or to the notes selected by dragging.')}
              </p>

              <button
                type="button"
                onMouseDown={keepFocus}
                onClick={() => a.clearDynamics(allParts)}
                className={`${btn} ${off} mt-3 w-full`}
              >
                {t('Clear dynamics in these bars')}
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
