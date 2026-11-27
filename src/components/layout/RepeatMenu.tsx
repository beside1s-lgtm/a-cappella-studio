import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { orderedSelection, useEditor } from '../../store/projectStore';
import { jumpLabel, playOrder, withBarRepeat } from '../../lib/repeats';
import type { BarRepeat, RepeatJump, ScoreProject } from '../../types/score';
import { useT } from '../../i18n';

/**
 * Footer pop-up button for repeat signs and jumps (staff modes). Marks belong
 * to the bar, for every part. With bars selected by dragging, start marks go
 * on the first bar, end marks on the last and an ending bracket over all.
 */

const btn =
  'flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors';
const off = 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500';
const on = 'border-blue-500 bg-blue-600/20 text-blue-200';
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

const cell = 'flex flex-col items-center justify-center rounded-md border px-1 py-1.5 text-center transition-colors';

function patchBars(fn: (p: ScoreProject, from: number, to: number) => ScoreProject) {
  const s = useEditor.getState();
  let from = s.cursor.measureIndex;
  let to = from;
  if (s.selection) {
    const [a, b] = orderedSelection(s.selection);
    from = a.measureIndex;
    to = b.measureIndex;
  }
  useEditor.setState({ project: fn(s.project, from, to) });
}

function patchBar(p: ScoreProject, mi: number, patch: Partial<BarRepeat>): ScoreProject {
  return withBarRepeat(p, mi, { ...(p.repeats?.[mi] ?? {}), ...patch });
}

type Flag = 'start' | 'segno' | 'coda' | 'end' | 'fine' | 'toCoda';
/** Marks written at the start of a bar go on the first selected bar, the others on the last. */
const AT_START: Flag[] = ['start', 'segno', 'coda'];

function toggleFlag(flag: Flag) {
  patchBars((p, from, to) => {
    const mi = AT_START.includes(flag) ? from : to;
    const cur = p.repeats?.[mi];
    let next = patchBar(p, mi, { [flag]: !cur?.[flag] });
    // Only one segno and one coda sign in a piece.
    if ((flag === 'segno' || flag === 'coda') && !cur?.[flag]) {
      for (const k of Object.keys(next.repeats ?? {})) {
        const i = Number(k);
        if (i !== mi && next.repeats?.[i]?.[flag]) next = patchBar(next, i, { [flag]: false });
      }
    }
    return next;
  });
}

export function RepeatMenu() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 0, bottom: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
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
      const first = s.project.repeats?.[from];
      const last = s.project.repeats?.[to];
      return {
        from,
        to,
        start: !!first?.start,
        segno: !!first?.segno,
        coda: !!first?.coda,
        end: !!last?.end,
        times: last?.times ?? 2,
        fine: !!last?.fine,
        toCoda: !!last?.toCoda,
        jump: last?.jump ?? null,
        ending: first?.ending ?? 0,
        any: !!s.project.repeats && Object.keys(s.project.repeats).length > 0,
      };
    }),
  );
  const project = useEditor((s) => (open ? s.project : null));
  const order = useMemo(() => (project ? playOrder(project) : []), [project]);
  const jumpText = project && st.jump ? jumpLabel(project, { jump: st.jump }) : '';

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const el = btnRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 388)), bottom: window.innerHeight - r.top + 6 });
    }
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

  const bars = st.from === st.to ? `${st.from + 1}` : `${st.from + 1}-${st.to + 1}`;

  const flagButton = (flag: Flag, symbol: React.ReactNode, name: string, tip: string, active: boolean) => (
    <button
      key={flag}
      type="button"
      onMouseDown={keepFocus}
      onClick={() => toggleFlag(flag)}
      className={`${cell} ${active ? on : off}`}
      title={`${t(name)}\n${t(tip)}`}
    >
      <span className="font-serif text-base font-bold leading-none">{symbol}</span>
      <span className="mt-1 text-[10px] leading-tight text-slate-400">{t(name)}</span>
    </button>
  );

  const setEnding = (n: number) =>
    patchBars((p, from, to) => {
      let next = p;
      const value = st.ending === n ? undefined : n || undefined;
      for (let mi = from; mi <= to; mi++) next = patchBar(next, mi, { ending: value });
      return next;
    });

  const setJump = (j: RepeatJump | null) =>
    patchBars((p, _from, to) => patchBar(p, to, { jump: st.jump === j ? undefined : j ?? undefined }));

  const setTimes = (n: number) => patchBars((p, _from, to) => patchBar(p, to, { end: true, times: n }));

  const repeatSection = () =>
    patchBars((p, from, to) => {
      const both = p.repeats?.[from]?.start && p.repeats?.[to]?.end;
      return patchBar(patchBar(p, from, { start: !both }), to, { end: !both });
    });

  const clearBars = () =>
    patchBars((p, from, to) => {
      let next = p;
      for (let mi = from; mi <= to; mi++) next = withBarRepeat(next, mi, undefined);
      return next;
    });

  const orderText = (() => {
    const shown = order.slice(0, 60).map((m) => m + 1);
    return shown.join(' ') + (order.length > 60 ? ' …' : '');
  })();

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onMouseDown={keepFocus}
        onClick={toggle}
        className={`${btn} ${open || st.any ? on : off}`}
        title={t('Repeat signs: |: :|, 1. 2. endings, D.C., D.S., segno, coda, Fine')}
      >
        <span className="font-serif text-sm font-bold">{'‖: :‖'}</span>
        {t('Repeats')} <span className="text-[9px]">▲</span>
      </button>

      {open && (
        <div
          ref={panelRef}
          onMouseDown={keepFocus}
          className="fixed z-50 max-h-[80vh] w-[380px] overflow-y-auto rounded-lg border border-slate-700 bg-[#0F172A] p-3 text-slate-200 shadow-2xl"
          style={{ left: pos.left, bottom: pos.bottom }}
          role="dialog"
          aria-label={t('Repeats')}
        >
          <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              {t('Bar {bar}', { bar: bars })} · {t('All parts')}
            </span>
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={repeatSection}
              className={`rounded border px-2 py-0.5 ${st.start && st.end ? on : off}`}
              title={t('Repeat these bars: |: on the first bar, :| on the last')}
            >
              {'|: … :|'} {t('Repeat these bars')}
            </button>
          </div>

          <div className="mb-1 text-[11px] font-semibold text-slate-300">{t('Repeat signs')}</div>
          <div className="grid grid-cols-2 gap-1">
            {flagButton('start', '‖:', 'Start repeat', 'Where the closing repeat sign comes back to', st.start)}
            {flagButton('end', ':‖', 'End repeat', 'Go back to the start repeat sign, or to the beginning when there is none', st.end)}
          </div>
          {st.end && (
            <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
              {t('Play in all')}
              <div className="flex overflow-hidden rounded border border-slate-700">
                {[2, 3, 4].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onMouseDown={keepFocus}
                    onClick={() => setTimes(n)}
                    className={`px-2 py-0.5 ${st.times === n ? 'bg-blue-600/30 text-blue-100' : 'text-slate-400 hover:text-slate-200'}`}
                  >
                    {t('{n} times', { n })}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mb-1 mt-3 text-[11px] font-semibold text-slate-300">{t('Endings (brackets)')}</div>
          <div className="grid grid-cols-4 gap-1">
            {[1, 2, 3].map((n) => (
              <button
                key={n}
                type="button"
                onMouseDown={keepFocus}
                onClick={() => setEnding(n)}
                className={`${cell} ${st.ending === n ? on : off}`}
                title={t(n === 1 ? 'First ending: played the first time, skipped on the repeat' : 'Ending {n}: played on pass {n}', { n })}
              >
                <span className="font-serif text-base font-bold leading-none">{`${n}.`}</span>
                <span className="mt-1 text-[10px] leading-tight text-slate-400">{t('Ending {n}', { n })}</span>
              </button>
            ))}
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => setEnding(0)}
              className={`${cell} ${off}`}
              title={t('Remove the bracket from these bars')}
            >
              <span className="text-base leading-none">-</span>
              <span className="mt-1 text-[10px] leading-tight text-slate-400">{t('None')}</span>
            </button>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-slate-500">
            {t('Drag over several bars to put one bracket over all of them. Put :| at the end of the first ending.')}
          </p>

          <div className="mb-1 mt-3 text-[11px] font-semibold text-slate-300">{t('Jumps (D.C. / D.S.)')}</div>
          <div className="grid grid-cols-3 gap-1">
            {flagButton('segno', '𝄋', 'Segno', 'Where D.S. comes back to', st.segno)}
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => setJump('dc')}
              className={`${cell} ${st.jump === 'dc' ? on : off}`}
              title={`${t('Da Capo: back to the beginning')}\n${t('Plain repeats are ignored after the jump')}`}
            >
              <span className="font-serif text-sm font-bold italic leading-none">D.C.</span>
              <span className="mt-1 text-[10px] leading-tight text-slate-400">{t('Back to start')}</span>
            </button>
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => setJump('ds')}
              className={`${cell} ${st.jump === 'ds' ? on : off}`}
              title={`${t('Dal Segno: back to the segno sign')}\n${t('Plain repeats are ignored after the jump')}`}
            >
              <span className="font-serif text-sm font-bold italic leading-none">D.S.</span>
              <span className="mt-1 text-[10px] leading-tight text-slate-400">{t('Back to segno')}</span>
            </button>
            {flagButton('fine', <i>Fine</i>, 'Fine', 'After D.C. / D.S. the piece ends at the end of this bar', st.fine)}
            {flagButton('toCoda', <i>To Coda</i>, 'To Coda', 'After D.C. / D.S. jump from here to the coda sign', st.toCoda)}
            {flagButton('coda', '⊕', 'Coda', 'Start of the coda (ending section)', st.coda)}
          </div>
          {jumpText && <p className="mt-1 text-[10px] text-slate-400">{t('Written as: {text}', { text: jumpText })}</p>}

          <div className="mt-3 rounded border border-slate-800 bg-slate-900/60 p-2">
            <div className="text-[10px] font-semibold text-slate-400">{t('Playing order of the bars')}</div>
            <div className="mt-0.5 break-words font-mono text-[11px] leading-snug text-slate-200">{orderText}</div>
          </div>

          <button type="button" onMouseDown={keepFocus} onClick={clearBars} className={`${btn} ${off} mt-3 w-full`}>
            {t('Clear repeat signs in these bars')}
          </button>
        </div>
      )}
    </>
  );
}
