import { memo, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import {
  copyCells,
  dynamicAtCursor,
  pasteCells,
  editSection,
  inputStroke,
  insertBlankCells,
  removeCells,
  setRowNoteText,
  setRowRepeat,
  shadeCell,
  toggleAccent,
  typeBlankCell,
  useSamul,
} from '../../samulnori/samulStore';
import { CELL, HALF, cellsPerRow, defaultGroups, eventAt, readRow, sectionStartingAt, strokeCode } from '../../samulnori/grid';
import { DYNAMIC_SYL, DYNAMICS, isSamulPreset, strokeByCode, strokesFor, strokeText } from '../../samulnori/strokes';
import type { SamulOrder } from '../../samulnori/render';
import { MixerMessage } from '../layout/InputToolbar';
import { WarningIcon } from '../icons';
import { useT } from '../../i18n';

const btn =
  'flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors';
const off = 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500';
const on = 'border-blue-500 bg-blue-600/20 text-blue-200';
const field = 'h-7 rounded-md border border-slate-700 bg-slate-900 px-2 text-xs text-slate-100 outline-none focus:border-blue-500';
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="hidden rounded bg-slate-800 min-[1700px]:inline px-1 font-mono text-[10px] text-slate-400">{children}</kbd>;
}

/** Text field that edits on every change but keeps its own text while focused. */
function TextField({
  value,
  onChange,
  placeholder,
  width,
  label,
  list,
  grow,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  width: number;
  label: string;
  /** id of a <datalist> with suggestions. */
  list?: string;
  /** Fill the room left on the row: shrinks down to a small minimum, grows up to `width` x 2. */
  grow?: boolean;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      value={text}
      list={list}
      aria-label={label}
      title={label}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value);
      }}
      className={field}
      style={grow ? { flex: `1 1 ${width}px`, minWidth: 64, maxWidth: width * 2 } : { width }}
    />
  );
}

/** Common jangdan names offered in the jangdan field (free text is also fine). */
const JANGDAN_NAMES = [
  '휘모리',
  '자진모리',
  '동살풀이',
  '별달거리',
  '굿거리',
  '덩덕궁이',
  '삼채',
  '길군악',
  '칠채',
  '육채',
  '오방진',
  '세마치',
  '중모리',
  '중중모리',
  '진양조',
  '다드래기',
];

const MARK_SYMBOLS = ['×', '반', '◁', '▷', '↗', '↘']; // × 반 ◁ ▷ ↗ ↘

export const SamulToolbar = memo(function SamulToolbar() {
  const t = useT();
  const ui = useSamul(
    useShallow((s) => ({ cell: s.cell, part: s.part, halfMode: s.halfMode, order: s.order, notation: s.notation, lyricMode: s.lyricMode, sel: !!s.sel })),
  );
  const st = useEditor(
    useShallow((s) => {
      const track = s.project.tracks.find((tr) => tr.id === s.activeTrackId);
      const mi = s.cursor.measureIndex;
      const m = track?.measures[mi];
      const cells = cellsPerRow(s.project.timeSignature);
      const e = m ? eventAt(readRow(m, cells), ui.cell, ui.part) : undefined;
      const tick = ui.cell * CELL + (ui.part === 2 ? HALF : 0);
      const sec = sectionStartingAt(s.project, mi);
      return {
        inst: track && isSamulPreset(track.preset) ? track.preset : null,
        trackName: track?.name ?? '',
        mi,
        code: strokeCode(e),
        accent: e?.accent ?? null,
        shade: !!e?.shade,
        dynamic: m?.marks?.dynamics?.find((d) => d.tick === tick)?.level ?? null,
        repeat: m?.marks?.repeat ?? 0,
        note: m?.marks?.note ?? '',
        hasSection: !!sec,
        secJangdan: sec?.jangdan ?? '',
        secTitle: sec?.title ?? '',
        secTempo: sec?.tempoText ?? '',
        secMarks: sec?.marks ?? '',
        secGroups: (sec?.groups ?? []).join(' '),
        defGroups: defaultGroups(s.project.timeSignature).join(' '),
        status: s.status,
        statusTone: s.statusTone,
      };
    }),
  );
  const strokes = st.inst ? strokesFor(st.inst) : [];

  return (
    <footer className="flex shrink-0 flex-col gap-1.5 border-t border-slate-800 bg-[#1E293B] px-3 py-2">
      <div className="flex items-center gap-1 overflow-x-auto">
        <span className="mr-1 whitespace-nowrap text-xs text-slate-400">{t('Strokes')}</span>
        {strokes.map((s) => (
          <button
            key={s.code}
            type="button"
            onMouseDown={keepFocus}
            onClick={() => inputStroke(s.code)}
            className={`${btn} ${st.code === s.code ? on : off}`}
            title={`${s.syl} - ${t(s.label)} (${s.key}; Shift+${s.key}: ${t('half a cell')}; Alt+${s.key}: ${t('grace stroke')})`}
          >
            <span className={strokeText(s, ui.notation).small ? 'text-[10px]' : 'text-sm'}>{strokeText(s, ui.notation).text}</span>
            <Kbd>{s.key}</Kbd>
          </button>
        ))}
        <button type="button" onMouseDown={keepFocus} onClick={() => typeBlankCell()} className={`${btn} ${off}`} title={t('Put an empty cell in here; the cells after it move back (0)')}>
          {t('Empty')} <Kbd>0</Kbd>
        </button>
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => insertBlankCells()}
          className={`${btn} ${off}`}
          title={t('Insert an empty cell at the cursor; the cells after it move back (Insert). With cells dragged, inserts that many on every dragged line')}
        >
          {t('Insert cell')} <Kbd>Ins</Kbd>
        </button>
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => removeCells()}
          className={`${btn} ${off}`}
          title={t('Remove the cursor cell (or the dragged cells); the cells after it move forward (Ctrl+Delete)')}
        >
          {t('Remove cell')} <Kbd>Ctrl+Del</Kbd>
        </button>
        <div className="mx-1 h-5 w-px shrink-0 bg-slate-700" />
        <button type="button" onMouseDown={keepFocus} onClick={() => useSamul.getState().toggleHalfMode()} className={`${btn} ${ui.halfMode ? on : off}`} title={t('Half-cell input (/)')}>
          {t('Half cell')} <Kbd>/</Kbd>
        </button>
        <button type="button" onMouseDown={keepFocus} onClick={() => toggleAccent('up')} className={`${btn} ${st.accent === 'up' ? on : off}`} title={t('Up triangle mark ([)')}>
          {'▲'} <Kbd>[</Kbd>
        </button>
        <button type="button" onMouseDown={keepFocus} onClick={() => toggleAccent('down')} className={`${btn} ${st.accent === 'down' ? on : off}`} title={t('Down triangle mark (])')}>
          {'▼'} <Kbd>]</Kbd>
        </button>
        <button type="button" onMouseDown={keepFocus} onClick={() => shadeCell()} className={`${btn} ${st.shade ? on : off}`} title={t('Shade the cell, gungchae part (-)')}>
          {t('Shade')} <Kbd>-</Kbd>
        </button>
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => useSamul.getState().setLyricMode(!useSamul.getState().lyricMode)}
          className={`${btn} ${ui.lyricMode ? on : off}`}
          title={t('Write lyrics (chant) under the cells (L)')}
        >
          {t('Lyrics')} <Kbd>L</Kbd>
        </button>
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => {
            if (!copyCells()) useEditor.getState().setStatus(t('Drag across the cells to copy first'));
          }}
          className={`${btn} ${ui.sel ? on : off}`}
          title={t('Copy the cells selected by dragging (Ctrl+C); drag across several instruments to copy them together')}
        >
          {t('Copy')} <Kbd>Ctrl+C</Kbd>
        </button>
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => pasteCells()}
          className={`${btn} ${off}`}
          title={t('Paste the copied cells from the cursor cell on, over what is there (Ctrl+V)')}
        >
          {t('Paste')} <Kbd>Ctrl+V</Kbd>
        </button>
        <div className="mx-1 h-5 w-px shrink-0 bg-slate-700" />
        <span className="whitespace-nowrap text-xs text-slate-400">{t('Dynamics here')}</span>
        {DYNAMICS.map((d) => (
          <button
            key={d}
            type="button"
            onMouseDown={keepFocus}
            onClick={() => dynamicAtCursor(st.dynamic === d ? null : d)}
            className={`${btn} ${st.dynamic === d ? on : off}`}
            title={t('Dynamics badge at the cursor cell (again to remove)')}
          >
            {DYNAMIC_SYL[d]}
          </button>
        ))}
        <label className="ml-1 flex items-center gap-1 whitespace-nowrap text-xs text-slate-400">
          {t('Row repeat')} {'×'}
          <input
            type="number"
            min={0}
            max={99}
            value={st.repeat || ''}
            onChange={(e) => setRowRepeat(Number(e.target.value))}
            className={field}
            style={{ width: 52 }}
            aria-label={t('Row repeat')}
          />
        </label>
        <TextField value={st.note} onChange={setRowNoteText} placeholder={t('Note after the row')} width={130} label={t('Note after the row')} grow />
        <div className="mx-1 h-5 w-px shrink-0 bg-slate-700" />
        <label
          className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-slate-300"
          title={t('Passage starts at row {n}', { n: st.mi + 1 })}
        >
          <input
            type="checkbox"
            checked={st.hasSection}
            onChange={(e) => editSection(e.target.checked ? { title: '' } : null)}
          />
          {t('Starting jangdan')}
        </label>
        <select
          value={ui.notation}
          onChange={(e) => useSamul.getState().setNotation(e.target.value as 'syllable' | 'symbol')}
          className={`${field} shrink-0`}
          aria-label={t('Stroke notation')}
          title={t('Stroke notation')}
        >
          <option value="syllable">{t('Syllables')}</option>
          <option value="symbol">{t('Symbols')}</option>
        </select>
        <select
          value={ui.order}
          onChange={(e) => useSamul.getState().setOrder(e.target.value as SamulOrder)}
          className={`${field} shrink-0`}
          aria-label={t('Layout')}
          title={t('Layout')}
        >
          <option value="instrument">{t('By instrument')}</option>
          <option value="jangdan">{t('By jangdan row')}</option>
        </select>
        <span className="ml-1 shrink-0 whitespace-nowrap text-xs text-slate-400">
          <span className="text-slate-200">{st.trackName}</span>
          {'  '}
          {t('Row {row} / Cell {cell}', { row: st.mi + 1, cell: ui.part ? `${ui.cell + 1}${ui.part === 1 ? 'a' : 'b'}` : ui.cell + 1 })}
          {st.code !== null && <span className="ml-1 text-slate-200">{strokeByCode(st.code)?.syl}</span>}
        </span>
      </div>

      {/* Passage fields only while the cursor row starts a passage. */}
      {st.hasSection && (
        <div className="flex items-center gap-1 overflow-x-auto">
          <>
            <TextField
              value={st.secJangdan}
              onChange={(v) => editSection({ jangdan: v.trim() ? v : undefined })}
              placeholder={t('Jangdan, e.g. Hwimori')}
              width={110}
              label={t('Jangdan name')}
              list="samul-jangdan-names"
            />
            <datalist id="samul-jangdan-names">
              {JANGDAN_NAMES.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <TextField value={st.secTitle} onChange={(v) => editSection({ title: v })} placeholder={t('Passage title')} width={150} label={t('Passage title')} />
            <TextField value={st.secTempo} onChange={(v) => editSection({ tempoText: v || undefined })} placeholder={t('Tempo text, e.g. 45 ~ 80')} width={130} label={t('Tempo text')} />
            <TextField value={st.secMarks} onChange={(v) => editSection({ marks: v || undefined })} placeholder={t('Marks, e.g. x ban')} width={120} label={t('Marks under the title')} />
            {MARK_SYMBOLS.map((m) => (
              <button
                key={m}
                type="button"
                onMouseDown={keepFocus}
                onClick={() => editSection({ marks: `${st.secMarks}${st.secMarks && m !== '반' ? ' ' : ''}${m}` })}
                className={`${btn} ${off}`}
                title={t('Add to the marks')}
              >
                {m}
              </button>
            ))}
            <TextField
              value={st.secGroups}
              onChange={(v) => {
                const g = v.trim().split(/[\s,+]+/).map(Number).filter((n) => n >= 1);
                editSection({ groups: g.length ? g : undefined });
              }}
              placeholder={st.defGroups}
              width={110}
              label={t('Cells per beat, e.g. 3 3 2 2 2')}
            />
          </>
        </div>
      )}

      <div className="flex min-w-0 items-center gap-3 text-xs empty:hidden">
        <MixerMessage />
        {st.status && (
          <span className={`flex min-w-0 items-center gap-1 truncate ${st.statusTone === 'warning' ? 'text-red-300' : 'text-emerald-300'}`} title={st.status}>
            {st.statusTone === 'warning' && <WarningIcon size={13} />}
            <span className="truncate">{st.status}</span>
          </span>
        )}
      </div>
    </footer>
  );
});
