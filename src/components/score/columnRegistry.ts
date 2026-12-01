import type { ColumnHitMap } from './renderColumn';

export interface NoteBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Rendered measure columns, keyed by measure index. Only the visible score view
 * mounts columns, so one map is enough. Read by the playhead every frame without
 * going through React.
 */
export interface ColumnEntry {
  el: HTMLElement;
  marks: ColumnHitMap['marks'];
  scale: number;
  /** Pre-extracted VexFlow notehead coordinates in unscaled column space. */
  noteBoxes?: Map<string, NoteBox>;
}

export const columnRegistry = new Map<number, ColumnEntry>();

/** Linear interpolation of x for a tick position inside a column. */
export function xForTick(marks: ColumnEntry['marks'], tick: number): number {
  if (!marks.length) return 0;
  if (tick <= marks[0].tick) return marks[0].x;
  for (let i = 1; i < marks.length; i++) {
    const b = marks[i];
    if (tick <= b.tick) {
      const a = marks[i - 1];
      return a.x + ((tick - a.tick) / (b.tick - a.tick || 1)) * (b.x - a.x);
    }
  }
  return marks[marks.length - 1].x;
}
