import type { BarRepeat, ScoreProject } from '../types/score';

/**
 * Repeat signs and jumps of the staff modes (a cappella, ensemble). Pure
 * functions shared by the playback timeline, MIDI export, the editor score
 * and the printed score.
 *
 * Playing rules:
 * - :| goes back to the last |: (or to the start of the piece / just after the
 *   previous finished repeat), `times` plays in all (2 by default).
 * - Ending brackets: bars with ending N are played only on pass N; bars with
 *   another number are skipped.
 * - D.C. jumps to the first bar, D.S. to the segno. After such a jump plain
 *   repeats are ignored, the last ending of each bracket group is taken, Fine
 *   ends the piece and To Coda jumps to the coda sign.
 */

/** Marks of a bar, or undefined (also in samulnori mode, which has its own repeat display). */
export function barRepeat(project: ScoreProject, mi: number): BarRepeat | undefined {
  if (project.mode === 'samulnori') return undefined;
  return project.repeats?.[mi];
}

export function hasRepeats(project: ScoreProject): boolean {
  return project.mode !== 'samulnori' && !!project.repeats && Object.keys(project.repeats).length > 0;
}

/** Removes empty fields; returns undefined when nothing is left. */
export function cleanBarRepeat(r: BarRepeat): BarRepeat | undefined {
  const out: BarRepeat = {};
  if (r.start) out.start = true;
  if (r.end) {
    out.end = true;
    const times = Math.round(r.times ?? 2);
    if (times > 2) out.times = Math.min(9, times);
  }
  if (r.ending && r.ending >= 1) out.ending = Math.min(9, Math.round(r.ending));
  if (r.segno) out.segno = true;
  if (r.coda) out.coda = true;
  if (r.fine) out.fine = true;
  if (r.toCoda) out.toCoda = true;
  if (r.jump === 'dc' || r.jump === 'ds') out.jump = r.jump;
  return Object.keys(out).length ? out : undefined;
}

/** Project with the marks of one bar replaced (undefined clears them). */
export function withBarRepeat(project: ScoreProject, mi: number, r: BarRepeat | undefined): ScoreProject {
  const next = { ...(project.repeats ?? {}) };
  const clean = r && cleanBarRepeat(r);
  if (clean) next[mi] = clean;
  else delete next[mi];
  const { repeats: _old, ...rest } = project;
  return Object.keys(next).length ? { ...rest, repeats: next } : rest;
}

/** Keeps only marks of bars that exist (after removing bars). */
export function trimRepeats(project: ScoreProject): ScoreProject {
  if (!project.repeats) return project;
  const next: Record<number, BarRepeat> = {};
  for (const [k, v] of Object.entries(project.repeats)) if (Number(k) < project.measureCount) next[Number(k)] = v;
  const { repeats: _old, ...rest } = project;
  return Object.keys(next).length ? { ...rest, repeats: next } : rest;
}

/** Text written at the end of a bar with a jump: "D.C.", "D.S. al Fine", "D.C. al Coda". */
export function jumpLabel(project: ScoreProject, r: BarRepeat): string {
  if (!r.jump) return '';
  const base = r.jump === 'dc' ? 'D.C.' : 'D.S.';
  const all = Object.values(project.repeats ?? {});
  if (all.some((x) => x.toCoda)) return `${base} al Coda`;
  if (all.some((x) => x.fine)) return `${base} al Fine`;
  return base;
}

/** Ending bracket shape of a bar: whether it opens / closes on this bar, and its label. */
export interface EndingShape {
  number: number;
  begin: boolean;
  /** Bracket ends on this bar. */
  end: boolean;
  /** Closing hook down at the end (not for the last ending of a group, which stays open). */
  closed: boolean;
}

export function endingShape(project: ScoreProject, mi: number): EndingShape | null {
  const n = barRepeat(project, mi)?.ending;
  if (!n) return null;
  const prev = barRepeat(project, mi - 1)?.ending;
  const next = barRepeat(project, mi + 1)?.ending;
  const begin = prev !== n;
  const end = next !== n;
  // An ending followed directly by another bracket closes; the last one of a group stays open.
  return { number: n, begin, end, closed: end && !!next };
}

/** Highest ending number of the bracket group the bar belongs to (bars with endings next to each other). */
function groupMax(marks: (BarRepeat | undefined)[], mi: number): number {
  let a = mi;
  while (a > 0 && marks[a - 1]?.ending) a--;
  let max = 0;
  for (let i = a; i < marks.length && marks[i]?.ending; i++) max = Math.max(max, marks[i]!.ending!);
  return max;
}

/**
 * Bars in the order they are played. Without marks this is 0..n-1.
 * Guarded against endless loops from contradicting marks.
 */
export function playOrder(project: ScoreProject): number[] {
  const n = project.measureCount;
  const marks = Array.from({ length: n }, (_, i) => barRepeat(project, i));
  const order: number[] = [];
  if (!marks.some(Boolean)) {
    for (let i = 0; i < n; i++) order.push(i);
    return order;
  }
  const segno = marks.findIndex((m) => m?.segno);
  const limit = n * 40 + 200;
  const endCounts = new Map<number, number>();
  let sectionStart = 0;
  let pass = 1;
  let afterJump = false;
  let jumpUsed = false;
  let inEndings = false;
  let i = 0;
  while (i < n && order.length < limit) {
    const m = marks[i];
    if (m?.ending) {
      inEndings = true;
      const take = afterJump ? m.ending === groupMax(marks, i) : m.ending === pass;
      if (!take) {
        i++;
        continue;
      }
    } else if (inEndings) {
      // Past an ending group: a new passage begins here.
      inEndings = false;
      sectionStart = i;
      pass = 1;
    }
    if (m?.start && !(i === sectionStart && pass > 1)) {
      sectionStart = i;
      pass = 1;
    }
    order.push(i);
    if (afterJump && m?.fine) break;
    if (afterJump && m?.toCoda) {
      const coda = marks.findIndex((x, k) => k > i && x?.coda);
      if (coda >= 0) {
        i = coda;
        continue;
      }
    }
    if (m?.end && !afterJump) {
      const count = (endCounts.get(i) ?? 0) + 1;
      if (count < (m.times ?? 2)) {
        endCounts.set(i, count);
        pass++;
        // Going back is not leaving the ending group: keep this pass's section.
        inEndings = false;
        i = sectionStart;
        continue;
      }
      endCounts.set(i, 0);
      if (!m.ending) {
        sectionStart = i + 1;
        pass = 1;
      }
    }
    if (m?.jump && !jumpUsed) {
      jumpUsed = true;
      afterJump = true;
      inEndings = false;
      pass = 1;
      i = m.jump === 'ds' && segno >= 0 ? segno : 0;
      sectionStart = i;
      continue;
    }
    i++;
  }
  return order;
}

/** True when the order is just 0..n-1. */
export function isLinearOrder(order: number[], n: number): boolean {
  return order.length === n && order.every((m, i) => m === i);
}
