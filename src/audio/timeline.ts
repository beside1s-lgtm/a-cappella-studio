import type { ClefType, SamulDynamic, ScoreProject, VoiceTrack } from '../types/score';
import { eventTicks, measureCapacity, pitchToMidi, TICKS_PER_QUARTER } from '../lib/music';
import { DYNAMIC_GAIN, isSamulPreset, strokeByCode } from '../samulnori/strokes';
import { hasDynamics, trackDynamics, type TrackDynamics } from '../lib/dynamics';
import { unrollTimeline } from './unroll';
import { applyHolds, unwarpSec, type TimeWarp } from './holds';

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
  /** Loudness 0..1 (samulnori strokes); absent = the voice's default. */
  vel?: number;
  /** Score event ids (multiple when tied) for live test feedback. */
  eventIds?: string[];
  /** Samulnori grace stroke sounding just before its main stroke (not judged on its own). */
  grace?: boolean;
  /** Samulnori roll: many quick hits over the whole length (judged on its first hit). */
  roll?: boolean;
}

export interface TrackTimeline {
  trackId: string;
  clef: ClefType;
  notes: TimedNote[];
  /** Staff modes: loudness curve and note emphasis (in ticks), when the part has dynamics. */
  dynamics?: TrackDynamics;
}

/** One bar as it is played (repeats play a bar more than once); seconds of played time. */
export interface PlaySlot {
  measure: number;
  start: number;
  end: number;
  /** Start / end before fermatas and caesuras bend the time (absent: same as start / end). */
  plainStart?: number;
  plainEnd?: number;
}

export interface SongTimeline {
  secPerTick: number;
  /**
   * Start time (s) of each measure in written order without repeats, plus one
   * extra entry for the end. Note times, `slots` and `totalSec` are played time.
   */
  measureStarts: number[];
  /** Length of each measure in ticks (capacity, or longer if a voice overfills it). */
  measureLengths: number[];
  beatSec: number;
  beatsPerMeasure: number;
  totalSec: number;
  tracks: TrackTimeline[];
  /** Bars in played order (repeat signs, D.C. / D.S. followed). */
  slots: PlaySlot[];
  /**
   * Fermatas and caesuras (audio/holds.ts). Note times, slots and totalSec are
   * already bent; plain times (tick * secPerTick in played order) map through it.
   */
  warp?: TimeWarp;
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
  const measureStartTicks: number[] = [0];
  let tickAcc = 0;
  for (const len of measureLengths) {
    tickAcc += len;
    measureStarts.push(tickAcc * secPerTick);
    measureStartTicks.push(tickAcc);
  }

  const tracks: TrackTimeline[] = project.tracks.map((t) => {
    if (isSamulPreset(t.preset)) {
      return { trackId: t.id, clef: t.clef, notes: samulNotes(t, measureLengths, secPerTick) };
    }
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
            pendingTie.eventIds?.push(e.id);
          } else {
            pendingTie = { start: tick * secPerTick, dur: ticks * secPerTick, midi, eventIds: [e.id] };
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
    if (hasDynamics(t)) return { trackId: t.id, clef: t.clef, notes, dynamics: trackDynamics(t, measureStartTicks) };
    return { trackId: t.id, clef: t.clef, notes };
  });

  const beatSec = (60 / project.tempo) * (4 / project.timeSignature.beatValue);
  const unrolled = unrollTimeline(
    project,
    {
      secPerTick,
      measureStarts,
      measureLengths,
      beatSec,
      beatsPerMeasure: project.timeSignature.beats,
      totalSec: measureStarts[measureStarts.length - 1],
      tracks,
    },
    measureStartTicks,
  );
  return applyHolds(project, unrolled);
}

/** Played time (s) where a bar is first played (its written position if it is never played). */
export function firstSlotStart(tl: SongTimeline, measure: number): number {
  const slot = tl.slots.find((s) => s.measure === measure);
  if (slot) return slot.start;
  // Skipped bar (e.g. an ending that is never taken): start at the next bar that is played.
  const later = tl.slots.find((s) => s.measure > measure);
  return later ? later.start : tl.totalSec;
}

/** Played time (s) where a bar finishes playing (its last played occurrence, or totalSec if none). */
export function lastSlotEnd(tl: SongTimeline, measure: number): number {
  for (let i = tl.slots.length - 1; i >= 0; i--) {
    if (tl.slots[i].measure === measure) return tl.slots[i].end;
  }
  for (let i = tl.slots.length - 1; i >= 0; i--) {
    if (tl.slots[i].measure < measure) return tl.slots[i].end;
  }
  return tl.totalSec;
}

/** Lead of a grace stroke before its main stroke. */
const GRACE_SEC = 0.045;

/**
 * Samulnori strokes: every stroke is a separate hit (no ties). Loudness comes
 * from the stroke, the current dynamics badge (carried on until the next one)
 * and the accent mark.
 */
function samulNotes(t: VoiceTrack, measureLengths: number[], secPerTick: number): TimedNote[] {
  const notes: TimedNote[] = [];
  let level: SamulDynamic = 'dae';
  let measureTick = 0;
  t.measures.forEach((m, mi) => {
    const badges = m.marks?.dynamics ?? [];
    let tick = 0;
    for (const e of m.events) {
      for (const b of badges) if (b.tick <= tick) level = b.level;
      const ticks = eventTicks(e);
      if (e.kind === 'note' && e.pitch) {
        const stroke = strokeByCode(pitchToMidi(e.pitch));
        const gain = DYNAMIC_GAIN[level] * (e.accent === 'up' ? 1.2 : e.accent === 'down' ? 0.8 : 1);
        const start = (measureTick + tick) * secPerTick;
        if (e.grace) {
          const g = strokeByCode(pitchToMidi(e.grace));
          if (g && g.vel > 0) {
            notes.push({
              start: Math.max(0, start - GRACE_SEC),
              dur: GRACE_SEC,
              midi: g.code,
              vel: Math.min(1, g.vel * gain),
              eventIds: [e.id],
              grace: true,
            });
          }
        }
        if (stroke && stroke.vel > 0) {
          notes.push({
            start,
            dur: ticks * secPerTick,
            midi: stroke.code,
            vel: Math.min(1, stroke.vel * gain),
            eventIds: [e.id],
            ...(stroke.roll ? { roll: true } : {}),
          });
        } else if (stroke) {
          // Stop stroke (ut): silent, but the voice damps the ringing instrument.
          notes.push({ start, dur: ticks * secPerTick, midi: stroke.code, vel: 0, eventIds: [e.id] });
        }
      }
      tick += ticks;
    }
    for (const b of badges) if (b.tick <= tick) level = b.level;
    measureTick += measureLengths[mi];
  });
  return notes.sort((a, b) => a.start - b.start);
}

/** Played seconds -> measure index and tick inside that measure (clamped to the song). */
export function positionAt(tl: SongTimeline, sec: number): { measureIndex: number; tick: number } {
  const slots = tl.slots;
  const last = slots.length - 1;
  if (last < 0) return { measureIndex: 0, tick: 0 };
  if (sec <= 0) return { measureIndex: slots[0].measure, tick: 0 };
  if (sec >= slots[last].end) return { measureIndex: slots[last].measure, tick: tl.measureLengths[slots[last].measure] };
  let lo = 0;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (slots[mid].start <= sec) lo = mid;
    else hi = mid - 1;
  }
  const s = slots[lo];
  const plain = unwarpSec(tl.warp, sec) - (s.plainStart ?? s.start);
  return { measureIndex: s.measure, tick: Math.max(0, Math.min(tl.measureLengths[s.measure], plain / tl.secPerTick)) };
}
