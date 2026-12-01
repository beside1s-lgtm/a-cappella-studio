import type {
  DurationValue,
  Measure,
  MeasureMarks,
  NoteEvent,
  SamulDynamic,
  SamulSection,
  ScoreProject,
  TimeSignature,
} from '../types/score';
import { uid } from '../lib/factory';
import { eventTicks, measureCapacity, pitchToMidi } from '../lib/music';
import { codePitch } from './strokes';

/**
 * Samulnori grid model. A row (one measure) is a run of cells; a cell is an
 * eighth note (48 ticks) and may be split into two sixteenths. Every samulnori
 * measure is kept fully written out: each cell is one eighth event, or two
 * sixteenth events, stroke or rest. Rests carry shading too, so a grey cell
 * without a stroke survives saving.
 */

export const CELL = 48;
export const HALF = 24;

/** 0 = whole cell, 1 = first half, 2 = second half. */
export type Part = 0 | 1 | 2;

export type Cell = { kind: 'full'; e: NoteEvent } | { kind: 'split'; a: NoteEvent; b: NoteEvent };

export function cellsPerRow(ts: TimeSignature): number {
  return Math.max(1, Math.floor(measureCapacity(ts) / CELL));
}

/** Cells per beat for the time signature: x/8 = three-cell beats, x/4 = two-cell beats, x/2 = four. */
export function defaultGroups(ts: TimeSignature): number[] {
  const cells = cellsPerRow(ts);
  const per = ts.beatValue === 8 ? 3 : ts.beatValue === 4 ? 2 : 4;
  if (ts.beatValue === 8 && cells % 3 !== 0) return Array(cells).fill(1);
  const groups = Array(Math.floor(cells / per)).fill(per);
  const rest = cells - per * groups.length;
  if (rest) groups.push(rest);
  return groups;
}

export function sectionAt(project: ScoreProject, mi: number): SamulSection | undefined {
  let found: SamulSection | undefined;
  for (const s of project.sections ?? []) if (s.measure <= mi) found = s;
  return found;
}

export function sectionStartingAt(project: ScoreProject, mi: number): SamulSection | undefined {
  return (project.sections ?? []).find((s) => s.measure === mi);
}

/** Beat grouping of a row: the passage's own grouping when it fits, else from the time signature. */
export function groupsFor(project: ScoreProject, mi: number): number[] {
  const cells = cellsPerRow(project.timeSignature);
  const g = sectionAt(project, mi)?.groups;
  if (g && g.length && g.every((n) => n >= 1) && g.reduce((a, b) => a + b, 0) === cells) return g;
  return defaultGroups(project.timeSignature);
}

/** Beat tempo (cells per beat from the first beat) from the quarter-note project tempo. */
export function beatTempo(project: ScoreProject, mi: number): number {
  const per = groupsFor(project, mi)[0] ?? 2;
  return Math.round(project.tempo / (per / 2));
}

/* ------------------------------------------------------------------ */
/* Reading a row                                                        */
/* ------------------------------------------------------------------ */

const rest = (d: DurationValue, from?: NoteEvent): NoteEvent => ({
  id: uid('r'),
  kind: 'rest',
  duration: d,
  dots: 0,
  ...(from?.shade ? { shade: true } : {}),
});

const cache = new WeakMap<Measure, { cells: number; row: Cell[] }>();

/**
 * Reads a measure as cells. Events that do not fit the grid (longer notes from
 * an imported file, 32nds) are snapped: a long stroke keeps its first cell and
 * the rest become rests with the same shading.
 */
export function readRow(m: Measure, cells: number): Cell[] {
  const hit = cache.get(m);
  if (hit && hit.cells === cells) return hit.row;
  const slots: (NoteEvent | null)[] = Array(cells * 2).fill(null);
  const len: number[] = Array(cells * 2).fill(0);
  const cover: (NoteEvent | null)[] = Array(cells * 2).fill(null);
  let tick = 0;
  for (const e of m.events) {
    const d = eventTicks(e);
    const k = Math.round(tick / HALF);
    if (k < cells * 2 && !slots[k]) {
      slots[k] = e;
      len[k] = Math.max(1, Math.round(d / HALF));
      for (let j = k; j < Math.min(cells * 2, k + len[k]); j++) cover[j] = e;
    }
    tick += d;
  }
  const row: Cell[] = [];
  for (let c = 0; c < cells; c++) {
    const a = slots[2 * c];
    const b = slots[2 * c + 1];
    if (a && len[2 * c] >= 2 && !b) {
      row.push({ kind: 'full', e: a.duration === '8' && !a.dots ? a : { ...a, duration: '8', dots: 0 } });
    } else if (!a && !b) {
      row.push({ kind: 'full', e: rest('8', cover[2 * c] ?? undefined) });
    } else {
      const ea = a ? (a.duration === '16' && !a.dots ? a : { ...a, duration: '16' as const, dots: 0 as const }) : rest('16', cover[2 * c] ?? undefined);
      const eb = b ? (b.duration === '16' && !b.dots ? b : { ...b, duration: '16' as const, dots: 0 as const }) : rest('16', cover[2 * c + 1] ?? undefined);
      row.push({ kind: 'split', a: ea, b: eb });
    }
  }
  cache.set(m, { cells, row });
  return row;
}

export function rowEvents(row: Cell[]): NoteEvent[] {
  const out: NoteEvent[] = [];
  for (const c of row) {
    if (c.kind === 'full') out.push(c.e);
    else out.push(c.a, c.b);
  }
  return out;
}

/** The event at a cell part (part 0 of a split cell is its first half). */
export function eventAt(row: Cell[], cell: number, part: Part): NoteEvent | undefined {
  const c = row[cell];
  if (!c) return undefined;
  if (c.kind === 'full') return c.e;
  return part === 2 ? c.b : c.a;
}

export function isStroke(e: NoteEvent | undefined): e is NoteEvent & { pitch: NonNullable<NoteEvent['pitch']> } {
  return !!e && e.kind === 'note' && !!e.pitch;
}

export function strokeCode(e: NoteEvent | undefined): number | null {
  return isStroke(e) ? pitchToMidi(e.pitch) : null;
}

/* ------------------------------------------------------------------ */
/* Editing a row (pure; returns new measures)                           */
/* ------------------------------------------------------------------ */

function withRow(m: Measure, row: Cell[]): Measure {
  return { ...m, events: rowEvents(row) };
}

/** Writes copies of whole cells (strokes, shading, lyrics) from `cell` on; cells past the row end are dropped. */
export function putCells(m: Measure, cells: number, cell: number, list: Cell[]): Measure {
  const row = readRow(m, cells).slice();
  const copy = (e: NoteEvent): NoteEvent => ({ ...e, id: uid(e.kind === 'note' ? 'n' : 'r') });
  list.forEach((c, k) => {
    if (cell + k >= cells) return;
    row[cell + k] = c.kind === 'full' ? { kind: 'full', e: copy(c.e) } : { kind: 'split', a: copy(c.a), b: copy(c.b) };
  });
  return withRow(m, row);
}

function strokeEvent(code: number, d: DurationValue, keep?: NoteEvent): NoteEvent {
  return {
    id: uid('n'),
    kind: 'note',
    pitch: codePitch(code),
    duration: d,
    dots: 0,
    ...(keep?.shade ? { shade: true } : {}),
  };
}

/** Writes a stroke (or a rest when code is null) into a whole cell or one half. */
/** Lyric (chant word) written under a cell. */
export function cellLyric(c: Cell | undefined): string {
  if (!c) return '';
  return (c.kind === 'full' ? c.e.lyric : (c.a.lyric ?? c.b.lyric)) ?? '';
}

const withLyric = (e: NoteEvent, lyric: string | undefined): NoteEvent => {
  const { lyric: _drop, ...rest } = e;
  return lyric ? { ...rest, lyric } : rest;
};

export function setStroke(m: Measure, cells: number, cell: number, part: Part, code: number | null): Measure {
  const row = readRow(m, cells).slice();
  const c = row[cell];
  if (!c) return m;
  // The cell's lyric stays with the cell (on its first slot) whatever stroke is written.
  const lyric = cellLyric(c) || undefined;
  if (part === 0) {
    const shade = c.kind === 'full' ? c.e.shade : c.a.shade || c.b.shade;
    const keep = shade ? ({ shade: true } as NoteEvent) : undefined;
    row[cell] = { kind: 'full', e: withLyric(code === null ? rest('8', keep) : strokeEvent(code, '8', keep), lyric) };
  } else {
    const a = c.kind === 'full' ? withLyric(rest('16', c.e), lyric) : c.a;
    const b = c.kind === 'full' ? rest('16', c.e) : withLyric(c.b, undefined);
    const old = part === 1 ? a : b;
    const ev = withLyric(code === null ? rest('16', old) : strokeEvent(code, '16', old), part === 1 ? lyric : undefined);
    const na = part === 1 ? ev : a;
    const nb = part === 2 ? ev : b;
    // Two rests merge back into one cell.
    row[cell] =
      na.kind === 'rest' && nb.kind === 'rest' && !!na.shade === !!nb.shade
        ? { kind: 'full', e: withLyric(rest('8', na), lyric) }
        : { kind: 'split', a: withLyric(na, lyric), b: nb };
  }
  return withRow(m, row);
}

/** Writes (or with an empty text removes) the lyric under a cell. */
export function setLyric(m: Measure, cells: number, cell: number, text: string): Measure {
  const row = readRow(m, cells).slice();
  const c = row[cell];
  if (!c) return m;
  const t = text.trim() || undefined;
  if ((cellLyric(c) || undefined) === t) return m;
  row[cell] = c.kind === 'full' ? { kind: 'full', e: withLyric(c.e, t) } : { kind: 'split', a: withLyric(c.a, t), b: withLyric(c.b, undefined) };
  return withRow(m, row);
}

/** True when any cell of the row has a lyric. */
export function rowHasLyric(m: Measure | undefined): boolean {
  return !!m?.events.some((e) => e.lyric);
}

export function mapCellEvent(m: Measure, cells: number, cell: number, part: Part, fn: (e: NoteEvent) => NoteEvent): Measure {
  const row = readRow(m, cells).slice();
  const c = row[cell];
  if (!c) return m;
  if (c.kind === 'full') row[cell] = { kind: 'full', e: fn(c.e) };
  else row[cell] = part === 2 ? { ...c, b: fn(c.b) } : { ...c, a: fn(c.a) };
  return withRow(m, row);
}

/** Shading covers the whole cell. */
export function toggleShade(m: Measure, cells: number, cell: number): Measure {
  const row = readRow(m, cells).slice();
  const c = row[cell];
  if (!c) return m;
  const on = c.kind === 'full' ? !c.e.shade : !(c.a.shade && c.b.shade);
  const put = (e: NoteEvent): NoteEvent => {
    const { shade: _drop, ...restOf } = e;
    return on ? { ...restOf, shade: true } : restOf;
  };
  row[cell] = c.kind === 'full' ? { kind: 'full', e: put(c.e) } : { kind: 'split', a: put(c.a), b: put(c.b) };
  return withRow(m, row);
}

/** Makes sure an empty measure is written out as cells (so it can be edited and played the same way). */
export function normalizeRow(m: Measure, cells: number): Measure {
  const evs = rowEvents(readRow(m, cells));
  if (evs.length === m.events.length && evs.every((e, i) => e === m.events[i])) return m;
  return { ...m, events: evs };
}

/* ------------------------------------------------------------------ */
/* Marks                                                               */
/* ------------------------------------------------------------------ */

function withMarks(m: Measure, marks: MeasureMarks): Measure {
  const clean: MeasureMarks = {};
  if (marks.dynamics?.length) clean.dynamics = [...marks.dynamics].sort((a, b) => a.tick - b.tick);
  if (marks.repeat && marks.repeat > 1) clean.repeat = marks.repeat;
  if (marks.note?.trim()) clean.note = marks.note;
  const { marks: _old, ...rest } = m;
  return Object.keys(clean).length ? { ...rest, marks: clean } : rest;
}

export function setDynamic(m: Measure, tick: number, level: SamulDynamic | null): Measure {
  const list = (m.marks?.dynamics ?? []).filter((d) => d.tick !== tick);
  if (level) list.push({ tick, level });
  return withMarks(m, { ...m.marks, dynamics: list });
}

export function setRepeat(m: Measure, repeat: number): Measure {
  return withMarks(m, { ...m.marks, repeat });
}

export function setRowNote(m: Measure, note: string): Measure {
  return withMarks(m, { ...m.marks, note });
}

/** Passage list with one passage added, replaced (patch) or removed (null). */
export function withSection(project: ScoreProject, mi: number, patch: Partial<SamulSection> | null): SamulSection[] | undefined {
  const list = (project.sections ?? []).filter((s) => s.measure !== mi);
  const old = sectionStartingAt(project, mi);
  if (patch) list.push({ ...(old ?? { title: '' }), ...patch, measure: mi });
  list.sort((a, b) => a.measure - b.measure);
  return list.length ? list : undefined;
}
