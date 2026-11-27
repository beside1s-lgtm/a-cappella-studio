import { useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { clearCell, inputStroke, shadeCell, toggleAccent, useSamul } from '../../samulnori/samulStore';
import { cellsPerRow, eventAt, readRow, strokeCode } from '../../samulnori/grid';
import { isSamulPreset, strokesFor, strokeText } from '../../samulnori/strokes';
import { useT } from '../../i18n';

/**
 * Stroke picker shown under the clicked cell, so a score can be written with
 * the mouse alone. Picking a stroke writes it and moves to the next cell; the
 * picker follows the cursor, so strokes can be picked one after another.
 * Closes with the close button, Escape, any typed key, or a click elsewhere.
 */

const keepFocus = (e: React.MouseEvent) => e.preventDefault();
const base =
  'flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors';
const off = 'border-slate-300 bg-white text-slate-700 hover:border-blue-400 hover:bg-blue-50';
const on = 'border-blue-500 bg-blue-100 text-blue-800';

export function StrokePopup({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const ui = useSamul(useShallow((s) => ({ cell: s.cell, part: s.part, halfMode: s.halfMode, notation: s.notation })));
  const st = useEditor(
    useShallow((s) => {
      const track = s.project.tracks.find((tr) => tr.id === s.activeTrackId);
      const mi = s.cursor.measureIndex;
      const m = track?.measures[mi];
      const e = m ? eventAt(readRow(m, cellsPerRow(s.project.timeSignature)), ui.cell, ui.part) : undefined;
      return {
        trackId: track?.id ?? '',
        inst: track && isSamulPreset(track.preset) ? track.preset : null,
        name: track?.name ?? '',
        mi,
        code: strokeCode(e),
        accent: e?.accent ?? null,
        shade: !!e?.shade,
      };
    }),
  );

  // Close on any key (typing takes over) and on a click outside the picker and the score cells.
  useEffect(() => {
    const onKey = () => onClose();
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (ref.current?.contains(el)) return;
      if (el?.closest('[data-samul-bar]')) return; // a cell click moves the picker instead
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
    };
  }, [onClose]);

  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [x, y]);

  if (!st.inst) return null;
  const strokes = strokesFor(st.inst);
  const cellLabel = `${st.mi + 1}${t('bar')} ${ui.cell + 1}${t('cell')}${ui.part ? (ui.part === 1 ? ` ${t('front half')}` : ` ${t('back half')}`) : ''}`;

  const toggleHalf = () => {
    useSamul.getState().toggleHalfMode();
    useSamul.getState().place(st.trackId, st.mi, ui.cell, useSamul.getState().halfMode ? 1 : 0);
  };

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t('Choose a stroke')}
      onMouseDown={keepFocus}
      className="absolute z-30 w-max max-w-[420px] rounded-lg border border-slate-300 bg-white p-2 text-slate-800 shadow-xl"
      style={{ left: x, top: y }}
    >
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-xs font-semibold">{st.name}</span>
        <span className="text-xs text-slate-500">{cellLabel}</span>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto rounded px-1.5 text-sm leading-none text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          aria-label={t('Close')}
          title={t('Close')}
        >
          {'×'}
        </button>
      </div>
      <div className="flex flex-wrap gap-1">
        {strokes.map((s) => (
          <button
            key={s.code}
            type="button"
            onClick={() => inputStroke(s.code)}
            className={`${base} h-12 min-w-12 flex-col gap-0 ${st.code === s.code ? on : off}`}
            title={`${s.syl} - ${t(s.label)} (${s.key})`}
          >
            <span
              className={strokeText(s, ui.notation).small ? 'text-sm' : 'text-lg'}
              style={{ fontFamily: "'Batang','Nanum Myeongjo',serif" }}
            >
              {strokeText(s, ui.notation).text}
            </span>
            <span className="text-[10px] font-normal text-slate-500">
              {ui.notation === 'symbol' ? `${s.syl} ${t(s.label)}` : t(s.label)}
            </span>
          </button>
        ))}
        <button type="button" onClick={() => clearCell(true)} className={`${base} h-12 min-w-12 ${off}`} title={t('Empty cell (0)')}>
          {t('Empty')}
        </button>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1 border-t border-slate-200 pt-1.5">
        <button type="button" onClick={toggleHalf} className={`${base} h-7 ${ui.halfMode ? on : off}`} title={t('Half-cell input (/)')}>
          {t('Half cell')}
        </button>
        <button type="button" onClick={() => toggleAccent('up')} className={`${base} h-7 ${st.accent === 'up' ? on : off}`} title={t('Up triangle mark (Up arrow)')}>
          {'▲'}
        </button>
        <button type="button" onClick={() => toggleAccent('down')} className={`${base} h-7 ${st.accent === 'down' ? on : off}`} title={t('Down triangle mark (Down arrow)')}>
          {'▼'}
        </button>
        <button type="button" onClick={() => shadeCell()} className={`${base} h-7 ${st.shade ? on : off}`} title={t('Shade the cell, gungchae part (-)')}>
          {t('Shade')}
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            useSamul.getState().setLyricMode(true);
          }}
          className={`${base} h-7 ${off}`}
          title={t('Write lyrics (chant) under the cells (L)')}
        >
          {t('Lyrics')}
        </button>
      </div>
    </div>
  );
}
