import type { ScoreProject } from '../types/score';
import type { DynPoint, StressEvent, TrackDynamics } from '../lib/dynamics';
import { dbAt } from '../lib/dynamics';
import { isLinearOrder, playOrder } from '../lib/repeats';
import type { PlaySlot, SongTimeline, TimedNote } from './timeline';

/**
 * Repeats in playback: the timeline is first built in score order, then every
 * bar is copied to each place it is played (lib/repeats.ts playOrder). Notes
 * held across a bar line are cut where the next played bar is not the next
 * written one. Dynamics curves and accents move with their bars.
 */
export function unrollTimeline(project: ScoreProject, tl: Omit<SongTimeline, 'slots'>, measureStartTicks: number[]): SongTimeline {
  const n = tl.measureLengths.length;
  const order = playOrder(project);
  if (isLinearOrder(order, n)) {
    const slots: PlaySlot[] = order.map((m) => ({ measure: m, start: tl.measureStarts[m], end: tl.measureStarts[m + 1] }));
    return { ...tl, slots };
  }

  const spt = tl.secPerTick;
  // Slot start ticks in played time.
  const slotTick: number[] = [0];
  for (const m of order) slotTick.push(slotTick[slotTick.length - 1] + tl.measureLengths[m]);
  const slots: PlaySlot[] = order.map((m, k) => ({ measure: m, start: slotTick[k] * spt, end: slotTick[k + 1] * spt }));
  // For each slot: end (score seconds) of the run of written-order bars that follow it in play.
  const runEnd: number[] = order.map(() => 0);
  for (let k = order.length - 1; k >= 0; k--) {
    const m = order[k];
    runEnd[k] = k + 1 < order.length && order[k + 1] === m + 1 ? runEnd[k + 1] : tl.measureStarts[m + 1];
  }

  const measureOf = (sec: number) => {
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tl.measureStarts[mid] <= sec + 1e-9) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const tracks = tl.tracks.map((t) => {
    const byBar: TimedNote[][] = Array.from({ length: n }, () => []);
    for (const note of t.notes) byBar[measureOf(Math.max(0, note.start))].push(note);
    const notes: TimedNote[] = [];
    order.forEach((m, k) => {
      const shift = slots[k].start - tl.measureStarts[m];
      for (const note of byBar[m]) {
        const dur = Math.min(note.dur, runEnd[k] - note.start);
        if (dur <= 0) continue;
        notes.push({ ...note, start: note.start + shift, dur });
      }
    });
    notes.sort((a, b) => a.start - b.start);
    return t.dynamics ? { ...t, notes, dynamics: unrollDynamics(t.dynamics, order, measureStartTicks, slotTick) } : { ...t, notes };
  });

  return { ...tl, tracks, slots, totalSec: slots[slots.length - 1]?.end ?? 0 };
}

function unrollDynamics(d: TrackDynamics, order: number[], ms: number[], slotTick: number[]): TrackDynamics {
  const points: DynPoint[] = [];
  const stresses: StressEvent[] = [];
  order.forEach((m, k) => {
    const a = ms[m];
    const b = ms[m + 1];
    const shift = slotTick[k] - a;
    const continues = k > 0 && order[k - 1] === m - 1;
    if (!continues) points.push({ tick: slotTick[k], db: dbAt(d.points, a), ramp: false });
    for (const p of d.points) if (p.tick > a && p.tick <= b) points.push({ ...p, tick: p.tick + shift });
    // A ramp running past the bar end: write its value at the end of this slot.
    const next = d.points.find((p) => p.tick > b);
    if (next?.ramp && !(k + 1 < order.length && order[k + 1] === m + 1)) {
      points.push({ tick: slotTick[k + 1], db: dbAt(d.points, b), ramp: true });
    }
    for (const s of d.stresses) if (s.tick >= a && s.tick < b) stresses.push({ ...s, tick: s.tick + shift, endTick: s.endTick + shift });
  });
  return { points, stresses };
}
