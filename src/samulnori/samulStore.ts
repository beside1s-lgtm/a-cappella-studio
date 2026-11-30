import { create, type StoreApi } from 'zustand';
import type { Measure, SamulDynamic, SamulSection, ScoreProject } from '../types/score';
import { useEditor } from '../store/projectStore';
import {
  CELL,
  cellsPerRow,
  eventAt,
  HALF,
  isStroke,
  mapCellEvent,
  readRow,
  setDynamic,
  setRepeat,
  setLyric,
  setRowNote,
  setStroke,
  toggleShade,
  withSection,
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
      set({ cell, part });
    },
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
