import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { orderedSelection, useEditor } from '../../store/projectStore';
import type { PartCue } from '../../types/score';
import { useT } from '../../i18n';

/**
 * Footer pop-up button for ensemble directions (staff modes): fermata and
 * caesura on notes, Solo / Tutti on a part's bar, rehearsal marks on a bar.
 */

const btn =
  'flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors';
const off = 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500';
const on = 'border-blue-500 bg-blue-600/20 text-blue-200';
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

const REHEARSAL_PRESETS = ['Intro', 'Verse', 'Chorus', 'Bridge', 'Outro'];

function FermataIcon() {
  return (
    <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true">
      <path d="M2 10 A7 7 0 0 1 16 10" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="9" cy="9" r="1.6" fill="currentColor" />
    </svg>
  );
}

/** Next letter after the last single-letter mark before this bar ("A" when none). */
function nextLetter(marks: Record<number, string> | undefined, bar: number): string {
  let last = '';
  for (const [k, v] of Object.entries(marks ?? {})) {
    if (Number(k) < bar && /^[A-Z]$/.test(v)) last = v;
  }
  if (!last) return 'A';
  return last === 'Z' ? 'AA' : String.fromCharCode(last.charCodeAt(0) + 1);
}

export function DirectionsMenu() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [allParts, setAllParts] = useState(true);
  const [text, setText] = useState('');
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 0, bottom: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const st = useEditor(
    useShallow((s) => {
      let from = s.cursor.measureIndex;
      if (s.selection) from = orderedSelection(s.selection)[0].measureIndex;
      const track = s.project.tracks.find((x) => x.id === (s.selection?.trackId ?? s.activeTrackId));
      const current = track?.measures[s.cursor.measureIndex]?.events[s.cursor.index - 1];
      return {
        from,
        cue: track?.measures[from]?.cue ?? null,
        fermata: !!current?.fermata,
        caesura: !!current?.caesura,
        rehearsal: s.project.rehearsal?.[from] ?? '',
        marks: s.project.rehearsal,
        trackName: track?.name ?? '',
      };
    }),
  );

  // The footer scrolls sideways, which would clip a normal pop-up: place it fixed above the button.
  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const el = btnRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 368)), bottom: window.innerHeight - r.top + 6 });
    }
    setText('');
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || btnRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const a = useEditor.getState();
  const letter = nextLetter(st.marks, st.from);
  const active = st.cue || st.fermata || st.caesura || st.rehearsal;

  const cueButton = (cue: PartCue, label: string, name: string) => (
    <button
      type="button"
      onMouseDown={keepFocus}
      onClick={() => a.setCue(cue, false)}
      className={`flex flex-col items-start rounded-md border px-2 py-1.5 text-left transition-colors ${st.cue === cue ? on : off}`}
      title={t(name)}
    >
      <span className="font-serif text-sm font-bold">{label}</span>
      <span className="text-[10px] leading-tight text-slate-400">{t(name)}</span>
    </button>
  );

  const section = (title: string) => <div className="mb-1 mt-3 text-[11px] font-semibold text-slate-300">{t(title)}</div>;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onMouseDown={keepFocus}
        onClick={toggle}
        className={`${btn} ${open || active ? on : off}`}
        title={t('Ensemble directions: fermata, caesura, Solo / Tutti, rehearsal marks')}
      >
        <FermataIcon />
        {t('Directions')} <span className="text-[9px]">▲</span>
      </button>

      {open && (
        <div
          ref={panelRef}
          className="fixed z-50 w-[360px] rounded-lg border border-slate-700 bg-[#0F172A] p-3 text-slate-200 shadow-2xl"
          style={{ left: pos.left, bottom: pos.bottom }}
          role="dialog"
          aria-label={t('Directions')}
        >
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>{t('Bar {bar}', { bar: st.from + 1 })}</span>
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

          {section('Breathe together')}
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => a.toggleFermata(allParts)}
              className={`flex flex-col items-start rounded-md border px-2 py-1.5 text-left transition-colors ${st.fermata ? on : off}`}
              title={t('Fermata: hold the note or rest longer than its value; everyone stops or moves on together at the leader’s sign')}
            >
              <span className="flex items-center gap-1 text-sm font-bold">
                <FermataIcon /> {t('Fermata')}
              </span>
              <span className="text-[10px] leading-tight text-slate-400">{t('Hold longer, together')}</span>
            </button>
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => a.toggleCaesura(allParts)}
              className={`flex flex-col items-start rounded-md border px-2 py-1.5 text-left transition-colors ${st.caesura ? on : off}`}
              title={t('Caesura: stop completely for a moment after the note, breathe together, then go on')}
            >
              <span className="font-serif text-sm font-bold">// {t('Caesura')}</span>
              <span className="text-[10px] leading-tight text-slate-400">{t('Full stop, breath, then on')}</span>
            </button>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-slate-500">
            {t('Applies to the clicked note or rest, or to the ones selected by dragging. Playback holds and stops with them.')}
          </p>

          {section('Solo / Tutti')}
          <div className="grid grid-cols-2 gap-1">
            {cueButton('solo', 'Solo', 'This part plays alone')}
            {cueButton('tutti', 'Tutti', 'Everyone plays again')}
          </div>
          <p className="mt-1 text-[10px] leading-snug text-slate-500">
            {t('Written above {part} at the start of the bar. Press again to remove it.', { part: st.trackName })}
          </p>

          {section('Rehearsal mark')}
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => a.setRehearsal(letter)}
              className={`${btn} ${off}`}
              title={t('Next letter in order')}
            >
              <span className="rounded-sm border border-current px-1 font-bold">{letter}</span>
            </button>
            {REHEARSAL_PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onMouseDown={keepFocus}
                onClick={() => a.setRehearsal(p)}
                className={`${btn} ${st.rehearsal === p ? on : off}`}
              >
                {p}
              </button>
            ))}
          </div>
          <form
            className="mt-1 flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) a.setRehearsal(text);
              setText('');
            }}
          >
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={24}
              placeholder={t('Own name, e.g. B or Chorus 2')}
              className="h-8 min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-xs text-slate-200 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            <button type="submit" className={`${btn} ${off}`}>
              {t('Apply')}
            </button>
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => a.setRehearsal(null)}
              disabled={!st.rehearsal}
              className={`${btn} ${off} disabled:opacity-40`}
            >
              {t('Remove')}
            </button>
          </form>
          <p className="mt-1 text-[10px] leading-snug text-slate-500">
            {st.rehearsal
              ? t('Bar {bar} is marked {mark}.', { bar: st.from + 1, mark: st.rehearsal })
              : t('A boxed name above the score, so everyone can say “from two bars before B”.')}
          </p>
        </div>
      )}
    </>
  );
}
