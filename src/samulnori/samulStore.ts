import { create, type StoreApi } from 'zustand';
import type { Measure, SamulDynamic, SamulSection, ScoreProject } from '../types/score';
import { createMeasure, uid } from '../lib/factory';
import { useEditor } from '../store/projectStore';
import {
  CELL,
  cellsPerRow,
  eventAt,
  HALF,
  isStroke,
  mapCellEvent,
  putCells,
  readRow,
  rowEvents,
  setDynamic,
  setRepeat,
  setLyric,
  setRowNote,
  setStroke,
  toggleShade,
  withSection,
  type Cell,
  type Part,
} from './grid';
import { codePitch, isSamulPreset, strokeForKey, type SamulInstrument, type SamulNotation } from './strokes';
import { pitchToMidi } from '../lib/music';
import type { SamulOrder } from './render';
import { t as tr } from '../i18n';

/**
 * Samulnori editor UI state: the cell cursor. The voice and the row come from
 * the main editor store (activeTrackId, cursor.measureIndex), so playback from
 * the cursor bar, the voice list and undo keep working unchanged. Every edit
 * writes a new project into the main store, which records the undo step.
 */
/** A cell on the score: instrument line, row (bar) and cell in it. */
export interface CellPos {
  ti: number;
  mi: number;
  cell: number;
}

export interface SamulSelection {
  anchor: CellPos;
  focus: CellPos;
}

interface SamulUi {
  cell: number;
  /** 0 = whole cell; 1 / 2 = first / second half (half mode). */
  part: Part;
  halfMode: boolean;
  order: SamulOrder;
  setOrder: (o: SamulOrder) => void;
  /** Lyric (chant) entry box open under the cursor cell. */
  lyricMode: boolean;
  setLyricMode: (on: boolean) => void;
  /** Syllables or symbols on screen and in print (per viewer, remembered). */
  notation: SamulNotation;
  setNotation: (n: SamulNotation) => void;
  toggleHalfMode: () => void;
  place: (trackId: string, measureIndex: number, cell: number, part: Part) => void;
  /** Cells picked by dragging (instruments a..b, cells a..b along the line); null: none. */
  sel: SamulSelection | null;
  setSel: (sel: SamulSelection | null) => void;
}

const ORDER_KEY = 'acs.samul.order';

function savedOrder(): SamulOrder {
  try {
    return window.localStorage.getItem(ORDER_KEY) === 'jangdan' ? 'jangdan' : 'instrument';
  } catch {
    return 'instrument';
  }
}

const NOTATION_KEY = 'acs.samul.notation';

function savedNotation(): SamulNotation {
  try {
    return window.localStorage.getItem(NOTATION_KEY) === 'symbol' ? 'symbol' : 'syllable';
  } catch {
    return 'syllable';
  }
}

/**
 * Dev server only: the cursor store is kept in the hot-update data, so every
 * copy of this module shares one store. When this file changes while the app
 * is open, Vite can leave some importers on the old copy (even after a page
 * reload); with two stores the blue cursor box (score view) and the cell that
 * keys and the stroke picker write to drift apart. The built app has one copy.
 */
const makeSamul = () => create<SamulUi>()(samulState);
const shared = import.meta.hot?.data as { useSamul?: ReturnType<typeof makeSamul> } | undefined;

export const useSamul = shared?.useSamul ?? makeSamul();
if (shared) shared.useSamul = useSamul;

function samulState(set: StoreApi<SamulUi>['setState'], get: StoreApi<SamulUi>['getState']): SamulUi {
  return {
    cell: 0,
    part: 0,
    halfMode: false,
    order: savedOrder(),
    notation: savedNotation(),
    lyricMode: false,
    setLyricMode: (on) => set({ lyricMode: on }),
    setNotation: (notation) => {
      try {
        window.localStorage.setItem(NOTATION_KEY, notation);
      } catch {
        // per-viewer convenience only
      }
      set({ notation });
    },
    setOrder: (order) => {
      try {
        window.localStorage.setItem(ORDER_KEY, order);
      } catch {
        // per-viewer convenience only
      }
      set({ order });
    },
    toggleHalfMode: () => {
      const half = !get().halfMode;
      set({ halfMode: half, part: half ? 1 : 0 });
    },
    place: (trackId, measureIndex, cell, part) => {
      const ed = useEditor.getState();
      if (trackId !== ed.activeTrackId || measureIndex !== ed.cursor.measureIndex) ed.setCursor(trackId, measureIndex, 0);
      set({ cell, part, sel: null });
    },
    sel: null,
    setSel: (sel) => set({ sel }),
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function ctx() {
  const ed = useEditor.getState();
  const track = ed.project.tracks.find((t) => t.id === ed.activeTrackId);
  const ui = useSamul.getState();
  const cells = cellsPerRow(ed.project.timeSignature);
  return { ed, track, ui, cells, mi: ed.cursor.measureIndex };
}

function writeMeasure(fn: (m: Measure, cells: number) => Measure): boolean {
  const { ed, track, cells, mi } = ctx();
  if (!track) return false;
  const old = track.measures[mi];
  const next = fn(old, cells);
  if (next === old) return false;
  const measures = track.measures.slice();
  measures[mi] = next;
  const project: ScoreProject = {
    ...ed.project,
    tracks: ed.project.tracks.map((t) => (t.id === track.id ? { ...t, measures } : t)),
  };
  useEditor.setState({ project, status: null });
  return true;
}

function status(msg: string, tone: 'warning' | 'info' = 'warning') {
  useEditor.getState().setStatus(msg, tone);
}

export function activeInstrument(): SamulInstrument | null {
  const { track } = ctx();
  return track && isSamulPreset(track.preset) ? track.preset : null;
}

/** Tick of the cursor inside the row. */
function cursorTick(): number {
  const { ui } = ctx();
  return ui.cell * CELL + (ui.part === 2 ? HALF : 0);
}

/* ------------------------------------------------------------------ */
/* Cursor                                                              */
/* ------------------------------------------------------------------ */

/** Moves by one cell (or half cell in half mode), across rows. */
/** Writes the lyric under the cursor cell (one undo step). */
export function setLyricAtCursor(text: string) {
  const { ui } = ctx();
  writeMeasure((m, cells) => setLyric(m, cells, ui.cell, text));
}

/** Next / previous whole cell for lyric entry (lyrics belong to whole cells, also in half-cell mode). */
export function moveLyricCell(delta: 1 | -1) {
  const before = useSamul.getState().cell;
  const beforeMi = useEditor.getState().cursor.measureIndex;
  moveCell(delta);
  const ui = useSamul.getState();
  if (ui.halfMode && ui.cell === before && useEditor.getState().cursor.measureIndex === beforeMi) moveCell(delta);
}

export function moveCell(delta: number) {
  const { ed, track, ui, cells, mi } = ctx();
  if (!track) return;
  let pos = ui.halfMode ? ui.cell * 2 + (ui.part === 2 ? 1 : 0) : ui.cell;
  const per = ui.halfMode ? cells * 2 : cells;
  pos += delta;
  let row = mi;
  if (pos < 0) {
    if (row === 0) pos = 0;
    else {
      row -= 1;
      pos += per;
    }
  } else if (pos >= per) {
    if (row >= ed.project.measureCount - 1) pos = per - 1;
    else {
      row += 1;
      pos -= per;
    }
  }
  const cell = ui.halfMode ? Math.floor(pos / 2) : pos;
  const part: Part = ui.halfMode ? ((pos % 2) + 1 as 1 | 2) : 0;
  useSamul.getState().place(track.id, row, cell, part);
}

/** Cells in one row (bar) of the open score. */
export function cellsInRow(): number {
  return ctx().cells;
}

/**
 * Shift+arrows: grows the dragged-cell block from the cursor. The cursor moves
 * by whole cells (dCells, across rows) or instruments (dTracks) and the block
 * runs from where it started to the cursor; the view follows the cursor.
 */
export function extendSelection(dCells: number, dTracks: number) {
  const { ed, track, ui, cells, mi } = ctx();
  if (!track) return;
  const ti = ed.project.tracks.indexOf(track);
  const anchor = ui.sel?.anchor ?? { ti, mi, cell: ui.cell };
  const last = ed.project.measureCount * cells - 1;
  const p = Math.max(0, Math.min(last, mi * cells + ui.cell + dCells));
  const nti = Math.max(0, Math.min(ed.project.tracks.length - 1, ti + dTracks));
  const focus = { ti: nti, mi: Math.floor(p / cells), cell: p % cells };
  useSamul.getState().place(ed.project.tracks[nti].id, focus.mi, focus.cell, ui.halfMode ? 1 : 0);
  const same = focus.ti === anchor.ti && focus.mi === anchor.mi && focus.cell === anchor.cell;
  useSamul.setState({ sel: same ? null : { anchor, focus } });
}

export function moveRow(delta: number) {
  const { ed, track, ui } = ctx();
  if (!track) return;
  const row = Math.max(0, Math.min(ed.project.measureCount - 1, ed.cursor.measureIndex + delta));
  useSamul.getState().place(track.id, row, ui.cell, ui.part);
}

export function moveTrack(delta: number) {
  const { ed, ui, mi } = ctx();
  const i = ed.project.tracks.findIndex((t) => t.id === ed.activeTrackId);
  const next = ed.project.tracks[Math.max(0, Math.min(ed.project.tracks.length - 1, i + delta))];
  if (next) useSamul.getState().place(next.id, mi, ui.cell, ui.part);
}

export function rowEdge(end: boolean) {
  const { track, ui, cells, mi } = ctx();
  if (!track) return;
  useSamul.getState().place(track.id, mi, end ? cells - 1 : 0, ui.halfMode ? (end ? 2 : 1) : 0);
}

/* ------------------------------------------------------------------ */
/* Strokes                                                             */
/* ------------------------------------------------------------------ */

export function inputStroke(code: number) {
  const { ui } = ctx();
  if (writeMeasure((m, cells) => setStroke(m, cells, ui.cell, ui.part, code))) moveCell(1);
}

/**
 * Writes a stroke (or a rest when code is null) in half a cell, without
 * switching to half-cell mode: on a whole cell it fills the first half and
 * stays on the second; on a second half it fills it and moves to the next
 * cell. Two presses fill one cell, e.g. ut-gae, gae-gae, gae-gaeng.
 */
export function inputHalfStroke(code: number | null) {
  const { ui } = ctx();
  const part: Part = ui.part === 2 ? 2 : 1;
  if (!writeMeasure((m, cells) => setStroke(m, cells, ui.cell, part, code))) {
    // Same content already there: still step on, as typing over a cell does.
    if (part === 2) moveCell(1);
    else useSamul.setState({ part: 2 });
    return;
  }
  if (part === 1) useSamul.setState({ part: 2 });
  else moveCell(1);
}

/** Stroke for a key of the active instrument (null when that key means nothing there). */
export function strokeKey(key: string): number | null {
  const inst = activeInstrument();
  if (!inst) return null;
  return strokeForKey(inst, key)?.code ?? null;
}

export function clearCell(advance: boolean) {
  const { ui } = ctx();
  writeMeasure((m, cells) => setStroke(m, cells, ui.cell, ui.part, null));
  if (advance) moveCell(1);
}

export function backspace() {
  moveCell(-1);
  clearCell(false);
}

/**
 * The stroke marks act on: the stroke under the cursor, or else the stroke
 * just typed (the slot before the cursor in the same row), as in NWC.
 */
function markTarget(): { cell: number; part: Part } | null {
  const { track, ui, cells, mi } = ctx();
  if (!track) return null;
  const row = readRow(track.measures[mi], cells);
  if (isStroke(eventAt(row, ui.cell, ui.part))) return { cell: ui.cell, part: ui.part };
  let cell = ui.cell;
  let part: Part = ui.part;
  if (part === 2) part = 1;
  else if (cell > 0) {
    cell -= 1;
    const c = row[cell];
    part = c.kind === 'split' ? 2 : 0;
  } else return null;
  return isStroke(eventAt(row, cell, part)) ? { cell, part } : null;
}

/** Sets (or removes, when the same) the small grace stroke written before a stroke. */
export function inputGrace(code: number) {
  const { cells } = ctx();
  const at = markTarget();
  if (!at) {
    status(tr('Put the cursor on a stroke to add a grace stroke before it'));
    return;
  }
  writeMeasure((m) =>
    mapCellEvent(m, cells, at.cell, at.part, (ev) => {
      const same = !!ev.grace && pitchToMidi(ev.grace) === code;
      const { grace: _g, ...restOf } = ev;
      return same ? restOf : { ...restOf, grace: codePitch(code) };
    }),
  );
}

export function toggleAccent(dir: 'up' | 'down') {
  const { cells } = ctx();
  const at = markTarget();
  if (!at) {
    status(tr('Accent marks go on strokes'));
    return;
  }
  writeMeasure((m) =>
    mapCellEvent(m, cells, at.cell, at.part, (ev) => {
      const { accent: _a, ...restOf } = ev;
      return ev.accent === dir ? restOf : { ...restOf, accent: dir };
    }),
  );
}

export function shadeCell() {
  const { ui } = ctx();
  writeMeasure((m, cells) => toggleShade(m, cells, ui.cell));
}

/* ------------------------------------------------------------------ */
/* Row marks and passages                                              */
/* ------------------------------------------------------------------ */

export function dynamicAtCursor(level: SamulDynamic | null) {
  const tick = cursorTick();
  writeMeasure((m) => setDynamic(m, tick, level));
}

export function setRowRepeat(n: number) {
  writeMeasure((m) => setRepeat(m, Math.max(0, Math.min(99, Math.round(n) || 0))));
}

export function setRowNoteText(text: string) {
  writeMeasure((m) => setRowNote(m, text));
}

/** Starts, edits (patch) or removes (null) the passage starting at the cursor row. */
export function editSection(patch: Partial<SamulSection> | null) {
  const { ed, mi } = ctx();
  const sections = withSection(ed.project, mi, patch);
  const { sections: _old, ...rest } = ed.project;
  useEditor.setState({ project: sections ? { ...rest, sections } : rest });
}

/* ------------------------------------------------------------------ */
/* Copy / paste of dragged cells                                       */
/* ------------------------------------------------------------------ */

/** Cells copied with Ctrl+C: one run of cells per instrument line, top to bottom. */
let clipboard: { preset: string; cells: Cell[] }[] | null = null;

/** Instruments and cells (along the line) of a selection, in order. */
export function selectionBounds(sel: SamulSelection, cells: number) {
  const pa = sel.anchor.mi * cells + sel.anchor.cell;
  const pb = sel.focus.mi * cells + sel.focus.cell;
  return {
    t0: Math.min(sel.anchor.ti, sel.focus.ti),
    t1: Math.max(sel.anchor.ti, sel.focus.ti),
    p0: Math.min(pa, pb),
    p1: Math.max(pa, pb),
  };
}

export function copyCells(): boolean {
  const { ed, ui, cells } = ctx();
  if (!ui.sel) return false;
  const { t0, t1, p0, p1 } = selectionBounds(ui.sel, cells);
  clipboard = [];
  for (let ti = t0; ti <= t1; ti++) {
    const t = ed.project.tracks[ti];
    if (!t) continue;
    const run: Cell[] = [];
    for (let p = p0; p <= p1; p++) {
      const m = t.measures[Math.floor(p / cells)];
      const c = m && readRow(m, cells)[p % cells];
      if (c) run.push(c);
    }
    clipboard.push({ preset: t.preset, cells: run });
  }
  const n = p1 - p0 + 1;
  status(
    t1 > t0
      ? tr('Copied {count} cells of {parts} instruments. Click where they go and press Ctrl+V', { count: n, parts: t1 - t0 + 1 })
      : tr('Copied {count} cells. Click where they go and press Ctrl+V', { count: n }),
    'info',
  );
  return true;
}

/**
 * Writes the copied cells from the cursor cell on, over what is there, from
 * the cursor instrument down; bars are added at the end when needed. The
 * cursor then moves just past the pasted cells, so Ctrl+V again repeats them.
 */
export function pasteCells() {
  const { ed, track, ui, cells, mi } = ctx();
  if (!track) return;
  if (!clipboard?.length) {
    status(tr('Nothing copied yet: drag across cells and press Ctrl+C'));
    return;
  }
  const ti0 = ed.project.tracks.indexOf(track);
  const start = mi * cells + ui.cell;
  const len = Math.max(...clipboard.map((r) => r.cells.length));
  const needRows = Math.ceil((start + len) / cells);
  let project = ed.project;
  if (needRows > project.measureCount) {
    const add = needRows - project.measureCount;
    project = {
      ...project,
      measureCount: needRows,
      tracks: project.tracks.map((t) => ({ ...t, measures: [...t.measures, ...Array.from({ length: add }, () => createMeasure())] })),
    };
  }
  let skipped = 0;
  const tracks = project.tracks.slice();
  clipboard.forEach((r, k) => {
    const t = tracks[ti0 + k];
    if (!t) return;
    // Strokes belong to an instrument: kkwaenggwari cells make no sense on the buk line.
    if (t.preset !== r.preset) {
      skipped++;
      return;
    }
    const measures = t.measures.slice();
    for (let row = Math.floor(start / cells); row * cells < start + r.cells.length; row++) {
      const from = Math.max(start, row * cells);
      const part = r.cells.slice(from - start, Math.min(r.cells.length, (row + 1) * cells - start));
      measures[row] = putCells(measures[row], cells, from - row * cells, part);
    }
    tracks[ti0 + k] = { ...t, measures };
  });
  if (skipped === clipboard.length) {
    status(tr('These cells were copied from another instrument; paste them on the same instrument'));
    return;
  }
  const end = start + len;
  const row = Math.min(project.measureCount - 1, Math.floor(end / cells));
  useEditor.setState({
    project: { ...project, tracks },
    cursor: { measureIndex: row, index: 0 },
    statusTone: skipped ? 'warning' : 'info',
    status: skipped
      ? tr('Pasted; {count} line(s) of another instrument were left out', { count: skipped })
      : tr('Pasted {count} cells', { count: len }),
  });
  useSamul.setState({ cell: Math.min(cells - 1, end - row * cells), part: ui.halfMode ? 1 : 0, sel: null });
}

/* ------------------------------------------------------------------ */
/* Inserting and removing cells                                        */
/* ------------------------------------------------------------------ */

/** Samulnori keeps time with empty cells, so a cell counts as written only with a stroke, shading or a lyric. */
function cellWritten(c: Cell): boolean {
  const evs = c.kind === 'full' ? [c.e] : [c.a, c.b];
  return evs.some((e) => e.kind === 'note' || e.shade || e.lyric || e.grace);
}

const blankCell = (): Cell => ({ kind: 'full', e: { id: uid('r'), kind: 'rest', duration: '8', dots: 0 } });

/**
 * Lines and cells a cell insert / remove acts on: the dragged cells (every
 * instrument line in the drag, as many cells as it is wide), or else the
 * cursor cell on the cursor line.
 */
function editSpan() {
  const { ed, track, ui, cells, mi } = ctx();
  if (!track) return null;
  if (ui.sel) {
    const { t0, t1, p0, p1 } = selectionBounds(ui.sel, cells);
    return { ed, ui, cells, lines: ed.project.tracks.slice(t0, t1 + 1).map((t) => t.id), start: p0, count: p1 - p0 + 1 };
  }
  return { ed, ui, cells, lines: [track.id], start: mi * cells + ui.cell, count: 1 };
}

/**
 * Rewrites the given lines from `start` on with `edit` applied to the whole
 * line (every row joined end to end). Rows are added at the end when written
 * cells run past the last row; empty cells pushed off the end are dropped.
 */
function shiftLines(edit: (flat: Cell[]) => void) {
  const span = editSpan();
  if (!span) return;
  const { ed, ui, cells, lines, start } = span;
  const rows = ed.project.measureCount;
  const flats = new Map<string, Cell[]>();
  let needRows = rows;
  for (const t of ed.project.tracks) {
    if (!lines.includes(t.id)) continue;
    const flat: Cell[] = [];
    for (let r = 0; r < rows; r++) flat.push(...readRow(t.measures[r] ?? createMeasure(), cells));
    edit(flat);
    let last = flat.length - 1;
    while (last >= 0 && !cellWritten(flat[last])) last--;
    needRows = Math.max(needRows, Math.ceil((last + 1) / cells));
    flats.set(t.id, flat);
  }
  const add = needRows - rows;
  const startRow = Math.floor(start / cells);
  const tracks = ed.project.tracks.map((t) => {
    const measures = add > 0 ? [...t.measures, ...Array.from({ length: add }, () => createMeasure())] : t.measures.slice();
    const flat = flats.get(t.id);
    if (!flat) return add > 0 ? { ...t, measures } : t;
    while (flat.length < needRows * cells) flat.push(blankCell());
    for (let r = startRow; r < needRows; r++) {
      measures[r] = { ...measures[r], events: rowEvents(flat.slice(r * cells, (r + 1) * cells)) };
    }
    return { ...t, measures };
  });
  useEditor.setState({ project: { ...ed.project, measureCount: needRows, tracks } });
  // The cursor goes to the first cell that moved (the new empty cell after an insert).
  const ti = ed.project.tracks.findIndex((t) => t.id === lines[0]);
  const row = Math.floor(start / cells);
  useEditor.getState().setCursor(tracks[ti].id, row, 0);
  useSamul.setState({ cell: start - row * cells, part: ui.halfMode ? 1 : 0, sel: null });
}

/**
 * Inserts empty cells at the cursor cell (or as many as the dragged cells,
 * on every dragged instrument line); the rest of the line moves back.
 */
export function insertBlankCells(advance = false) {
  const span = editSpan();
  if (!span) return;
  const { count } = span;
  shiftLines((flat) => {
    const at = Math.min(span.start, flat.length);
    flat.splice(at, 0, ...Array.from({ length: count }, blankCell));
  });
  if (advance) moveCell(useSamul.getState().halfMode ? count * 2 : count);
  else status(tr('Inserted {count} empty cell(s); the cells after them moved back', { count }), 'info');
}

/**
 * The 0 key: samulnori counts beats with empty cells, so an empty cell is put
 * in at the cursor (what follows moves back) and the cursor steps past it.
 * On the second half of a cell only that half is emptied, as before.
 */
export function typeBlankCell() {
  if (useSamul.getState().part === 2) clearCell(true);
  else insertBlankCells(true);
}

/** Removes the cursor cell (or the dragged cells); the rest of the line moves forward. */
export function removeCells() {
  const span = editSpan();
  if (!span) return;
  const { count } = span;
  shiftLines((flat) => {
    flat.splice(span.start, count);
  });
  status(tr('Removed {count} cell(s); the cells after them moved forward', { count }), 'info');
}
