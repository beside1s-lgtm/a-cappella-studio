import type { ClefType, ScoreProject } from '../types/score';
import { eventTicks, measureCapacity, pitchToMidi, TICKS_PER_QUARTER } from '../lib/music';

/**
 * Pure conversion from the score to seconds. No audio, no React.
 *
 * Tempo convention: ScoreProject.tempo is quarter notes per minute.
 * The metronome clicks on the time-signature beat (the denominator unit),
 * so 6/8 clicks on eighth notes.
 */

export interface TimedNote {
  start: number;
  dur: number;
  midi: number;
}

export interface TrackTimeline {
  trackId: string;
  clef: ClefType;
  notes: TimedNote[];
}

export interface SongTimeline {
  secPerTick: number;
  /** Start time (s) of each measure, plus one extra entry for the song end. */
  measureStarts: number[];
  /** Length of each measure in ticks (capacity, or longer if a voice overfills it). */
  measureLengths: number[];
  beatSec: number;
  beatsPerMeasure: number;
  totalSec: number;
  tracks: TrackTimeline[];
}

export function buildTimeline(project: ScoreProject): SongTimeline {
  const secPerTick = 60 / (project.tempo * TICKS_PER_QUARTER);
  const capacity = measureCapacity(project.timeSignature);
  const measureLengths: number[] = [];
  for (let mi = 0; mi < project.measureCount; mi++) {
    let len = capacity;
    for (const t of project.tracks) {
      let used = 0;
      for (const e of t.measures[mi]?.events ?? []) used += eventTicks(e);
      len = Math.max(len, used);
    }
    measureLengths.push(len);
  }
  const measureStarts: number[] = [0];
  let tickAcc = 0;
  for (const len of measureLengths) {
    tickAcc += len;
    measureStarts.push(tickAcc * secPerTick);
  }

  const tracks: TrackTimeline[] = project.tracks.map((t) => {
    const notes: TimedNote[] = [];
    let pendingTie: TimedNote | null = null;
    let measureTick = 0;
    t.measures.forEach((m, mi) => {
      let tick = measureTick;
      for (const e of m.events) {
        const ticks = eventTicks(e);
        if (e.kind === 'note' && e.pitch) {
          const midi = pitchToMidi(e.pitch);
          if (pendingTie && pendingTie.midi === midi) {
            // Tied continuation: extend the sounding note instead of re-attacking.
            pendingTie.dur = (tick + ticks) * secPerTick - pendingTie.start;
          } else {
            pendingTie = { start: tick * secPerTick, dur: ticks * secPerTick, midi };
            notes.push(pendingTie);
          }
          if (!e.tieToNext) pendingTie = null;
        } else {
          pendingTie = null;
        }
        tick += ticks;
      }
      measureTick += measureLengths[mi];
    });
    return { trackId: t.id, clef: t.clef, notes };
  });

  const beatSec = (60 / project.tempo) * (4 / project.timeSignature.beatValue);
  return {
    secPerTick,
    measureStarts,
    measureLengths,
    beatSec,
    beatsPerMeasure: project.timeSignature.beats,
    totalSec: measureStarts[measureStarts.length - 1],
    tracks,
  };
}

/** Song seconds -> measure index and tick inside that measure (clamped to the song). */
export function positionAt(tl: SongTimeline, sec: number): { measureIndex: number; tick: number } {
  const starts = tl.measureStarts;
  const last = tl.measureLengths.length - 1;
  if (sec <= 0) return { measureIndex: 0, tick: 0 };
  if (sec >= starts[last + 1]) return { measureIndex: last, tick: tl.measureLengths[last] };
  let lo = 0;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= sec) lo = mid;
    else hi = mid - 1;
  }
  return { measureIndex: lo, tick: (sec - starts[lo]) / tl.secPerTick };
}
