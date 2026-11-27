import type { KeySignature } from '../../types/score';
import { KEY_FIFTHS } from '../../lib/music';

/** Unscaled layout metrics (px). Multiply by view scale for screen size. */
export const TRACK_HEIGHT = 124;
export const STAVE_OFFSET = 30; // top of stave lines relative to track top
export const COLUMN_TOP_PAD = 30; // room for measure numbers and repeat marks (ending brackets, segno, D.C.)
export const LYRIC_OFFSET = 98; // lyric baseline relative to track top
export const ROW_START_PAD = 16; // room for bracket at the start of a row
export const LABEL_GUTTER = 96;

export const COLORS = {
  paper: '#FAF9F6',
  ink: '#1E293B',
  cursor: '#2563EB',
  selected: '#2563EB',
  selection: 'rgba(37, 99, 235, 0.12)',
  warning: '#DC2626',
  muted: '#94A3B8',
};

/** Column body width from the widest voice's VexFlow minimum width. */
export function columnBodyWidth(minWidths: number[]): number {
  let max = 0;
  for (const w of minWidths) max = Math.max(max, w);
  return Math.max(110, Math.ceil(max * 1.12 + 28));
}

export function rowHeaderWidth(key: KeySignature, showTime: boolean): number {
  return ROW_START_PAD + 44 + Math.abs(KEY_FIFTHS[key]) * 11 + (showTime ? 34 : 0) + 8;
}

export interface RowLayout {
  measures: number[];
  widths: number[]; // unscaled
}

/**
 * The editor's single line: every bar at its natural width (no squeezing to
 * the window); the view scrolls sideways. Printing has its own A4 layout.
 */
export function layoutLine(bodyWidths: number[], key: KeySignature): RowLayout {
  return {
    measures: bodyWidths.map((_, i) => i),
    widths: bodyWidths.map((w, i) => (i === 0 ? w + rowHeaderWidth(key, true) : w)),
  };
}

/** Greedy line breaking of measure columns into rows. */
export function layoutRows(
  bodyWidths: number[],
  key: KeySignature,
  available: number,
  scale: number,
): RowLayout[] {
  const rows: RowLayout[] = [];
  let cur: RowLayout | null = null;
  let used = 0;
  for (let i = 0; i < bodyWidths.length; i++) {
    const startW = bodyWidths[i] + rowHeaderWidth(key, i === 0);
    if (cur && (used + bodyWidths[i]) * scale <= available) {
      cur.measures.push(i);
      cur.widths.push(bodyWidths[i]);
      used += bodyWidths[i];
    } else {
      cur = { measures: [i], widths: [startW] };
      rows.push(cur);
      used = startW;
    }
  }
  // Stretch each row to fill the available width (except a short final row).
  rows.forEach((r, ri) => {
    const total = r.widths.reduce((a, b) => a + b, 0);
    const target = available / scale;
    const isLast = ri === rows.length - 1;
    if (total < target && (!isLast || total > target * 0.6)) {
      const extra = (target - total) / r.widths.length;
      r.widths = r.widths.map((w) => Math.floor(w + extra));
    }
  });
  return rows;
}
