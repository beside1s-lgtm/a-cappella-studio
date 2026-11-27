import type { ScoreProject } from '../types/score';
import { eventTicks } from '../lib/music';
import type { PlaySlot, SongTimeline, TimedNote } from './timeline';

/**
 * Fermatas and caesuras in playback. The timeline is first built at the steady
 * tempo ("plain" seconds); these marks then bend that time for every part at
 * once: a fermata stretches the time of its event, a caesura inserts a short
 * silence after its event, and notes held across a caesura stop there.
 *
 * Played seconds = warp(plain seconds). Ticks of dynamics curves stay plain
 * (tick * secPerTick) and go through `toPlayed`.
 */

export interface TimeWarp {
  /** Plain-time intervals played `factor` times slower. Sorted, not overlapping. */
  stretches: { a: number; b: number; factor: number }[];
  /** Plain-time points where `gap` seconds of silence are inserted. Sorted. */
  gaps: { at: number; gap: number }[];
  /** Plain length of the song. */
  plainTotal: number;
}

/** How long a fermata holds: twice the note, at least one beat longer. */
function fermataFactor(durSec: number, beatSec: number): number {
  return Math.max(2, 1 + beatSec / Math.max(durSec, 1e-3));
}

/** Caesura silence: most of a beat, kept between 0.3 s and 1.2 s. */
function caesuraGap(beatSec: number): number {
  return Math.max(0.3, Math.min(1.2, beatSec * 0.8));
}

/**
 * Plain seconds -> played seconds. `side`: an instant exactly at a caesura is
 * before the silence for 'end' (a note stopping there) and after it for 'start'.
 */
export function warpSec(w: TimeWarp | null | undefined, u: number, side: 'start' | 'end' = 'start'): number {
  if (!w) return u;
  let out = u;
  for (const s of w.stretches) {
    if (u <= s.a) break;
    out += (s.factor - 1) * (Math.min(u, s.b) - s.a);
  }
  for (const g of w.gaps) {
    if (side === 'start' ? g.at <= u + 1e-9 : g.at < u - 1e-9) out += g.gap;
    else break;
  }
  return out;
}

/** Played seconds -> plain seconds (a time inside a caesura maps to its point). */
export function unwarpSec(w: TimeWarp | null | undefined, sec: number): number {
  if (!w) return sec;
  let lo = 0;
  let hi = Math.max(w.plainTotal, sec) + 1;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (warpSec(w, mid, 'end') < sec) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Finds the marks in played order and bends the timeline. Returns the timeline
 * unchanged when the score has none.
 */
export function applyHolds(project: ScoreProject, tl: SongTimeline): SongTimeline {
  const spt = tl.secPerTick;
  // Written bar -> plain start seconds of every slot that plays it.
  const slotStarts = new Map<number, number[]>();
  for (const s of tl.slots) {
    const list = slotStarts.get(s.measure) ?? [];
    list.push(s.start);
    slotStarts.set(s.measure, list);
  }

  const rawStretches: { a: number; b: number; factor: number }[] = [];
  const gapPoints: number[] = [];
  for (const t of project.tracks) {
    t.measures.forEach((m, mi) => {
      let tick = 0;
      for (const e of m.events) {
        const len = eventTicks(e);
        if (e.fermata || e.caesura) {
          for (const base of slotStarts.get(mi) ?? []) {
            const a = base + tick * spt;
            const b = a + len * spt;
            if (e.fermata) rawStretches.push({ a, b, factor: fermataFactor(b - a, tl.beatSec) });
            if (e.caesura) gapPoints.push(b);
          }
        }
        tick += len;
      }
    });
  }
  if (!rawStretches.length && !gapPoints.length) return tl;

  // Fermatas of several parts at the same moment hold together: merge overlaps.
  rawStretches.sort((x, y) => x.a - y.a);
  const stretches: TimeWarp['stretches'] = [];
  for (const s of rawStretches) {
    const last = stretches[stretches.length - 1];
    if (last && s.a < last.b - 1e-9) {
      last.b = Math.max(last.b, s.b);
      last.factor = Math.max(last.factor, s.factor);
    } else stretches.push({ ...s });
  }
  gapPoints.sort((x, y) => x - y);
  const gaps: TimeWarp['gaps'] = [];
  const gap = caesuraGap(tl.beatSec);
  for (const at of gapPoints) {
    if (at >= tl.totalSec - 1e-6) continue; // nothing to wait for at the very end
    if (gaps.length && Math.abs(gaps[gaps.length - 1].at - at) < 1e-6) continue;
    gaps.push({ at, gap });
  }
  const warp: TimeWarp = { stretches, gaps, plainTotal: tl.totalSec };

  const tracks = tl.tracks.map((t) => {
    const notes: TimedNote[] = t.notes.map((n) => {
      let end = n.start + n.dur;
      // Everyone stops at a caesura: a note held across it ends there.
      const cut = gaps.find((g) => g.at > n.start + 1e-6 && g.at < end - 1e-6);
      if (cut) end = cut.at;
      const start = warpSec(warp, n.start, 'start');
      return { ...n, start, dur: Math.max(0.01, warpSec(warp, end, 'end') - start) };
    });
    return { ...t, notes };
  });
  const slots: PlaySlot[] = tl.slots.map((s) => ({
    ...s,
    plainStart: s.start,
    plainEnd: s.end,
    start: warpSec(warp, s.start, 'start'),
    end: warpSec(warp, s.end, 'end'),
  }));
  // The silence of a caesura on a bar line belongs to the bar before it.
  for (let k = 0; k + 1 < slots.length; k++) slots[k].end = slots[k + 1].start;
  const totalSec = warpSec(warp, tl.totalSec, 'end');
  return { ...tl, tracks, slots, totalSec, warp };
}
