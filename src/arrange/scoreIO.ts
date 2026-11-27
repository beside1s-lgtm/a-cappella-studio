import type {
  Alter,
  DurationValue,
  KeySignature,
  Measure,
  NoteEvent,
  Pitch,
  ScoreProject,
  Step,
  VoiceTrack,
} from '../types/score';
import type { GridNote } from '../types/dsp';
import { createMeasure, uid } from '../lib/factory';
import { eventTicks, KEY_FIFTHS, keyAlterFor, measureCapacity, pitchToMidi, STEPS } from '../lib/music';
import { useEditor } from '../store/projectStore';

/**
 * Bridge between grid notes (absolute ticks) and the score model. Writes go
 * through one immutable project update, so they are a single undo step and
 * untouched measures keep their identity (only changed columns re-render).
 */

const STEP_PC: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Spells a MIDI number in the key: diatonic first, then sharps or flats by key direction. */
export function midiToPitch(midi: number, key: KeySignature): Pitch {
  const pc = ((midi % 12) + 12) % 12;
  const flatKey = KEY_FIFTHS[key] < 0;
  let best: { step: Step; alter: Alter; score: number } | null = null;
  for (const step of STEPS) {
    let alter = pc - STEP_PC[step];
    if (alter > 6) alter -= 12;
    if (alter < -6) alter += 12;
    if (alter < -2 || alter > 2) continue;
    const diatonic = alter === keyAlterFor(key, step);
    const score =
      (diatonic ? 0 : 10) + Math.abs(alter) * 2 + (alter > 0 && flatKey ? 1 : 0) + (alter < 0 && !flatKey ? 1 : 0);
    if (!best || score < best.score) best = { step, alter: alter as Alter, score };
  }
  const { step, alter } = best!;
  const octave = Math.floor((midi - alter - STEP_PC[step]) / 12) - 1;
  return { step, octave, alter };
}

const VALUES: { duration: DurationValue; dots: 0 | 1; ticks: number; base: number }[] = (() => {
  const base: [DurationValue, number][] = [
    ['w', 384],
    ['h', 192],
    ['q', 96],
    ['8', 48],
    ['16', 24],
    ['32', 12],
  ];
  const out: { duration: DurationValue; dots: 0 | 1; ticks: number; base: number }[] = [];
  for (const [d, t] of base) {
    out.push({ duration: d, dots: 1, ticks: t * 1.5, base: t });
    out.push({ duration: d, dots: 0, ticks: t, base: t });
  }
  return out.sort((a, b) => b.ticks - a.ticks);
})();

/**
 * Splits a span inside one measure into notatable values. A value may start
 * only where it lines up with its own length (or with the beat for values
 * of a beat or longer); dotted values only start on a beat.
 */
export function splitSpan(pos: number, len: number, beatTicks: number): { duration: DurationValue; dots: 0 | 1 }[] {
  const out: { duration: DurationValue; dots: 0 | 1 }[] = [];
  let guard = 0;
  while (len >= 12 && guard++ < 64) {
    const v =
      VALUES.find(
        (c) =>
          c.ticks <= len &&
          pos % Math.min(c.base, beatTicks) === 0 &&
          (c.dots === 0 || pos % beatTicks === 0),
      ) ?? VALUES.find((c) => c.ticks <= len && c.dots === 0)!;
    out.push({ duration: v.duration, dots: v.dots });
    pos += v.ticks;
    len -= v.ticks;
  }
  return out;
}

/**
 * Builds measures [from, from + count) from grid notes (absolute ticks where
 * tick 0 is the start of measure 0). Notes crossing a bar line or needing
 * several values are tied; gaps become rests. Notes are assumed monophonic.
 */
export function notesToMeasures(
  notes: GridNote[],
  from: number,
  count: number,
  capacity: number,
  beatTicks: number,
  key: KeySignature,
): NoteEvent[][] {
  const out: NoteEvent[][] = Array.from({ length: count }, () => []);
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick);
  const rangeStart = from * capacity;
  const rangeEnd = (from + count) * capacity;
  let cursor = rangeStart;
  const emit = (start: number, end: number, note: GridNote | null) => {
    let t = start;
    let first = true;
    while (t < end) {
      const mi = Math.floor(t / capacity);
      const barEnd = (mi + 1) * capacity;
      const segEnd = Math.min(end, barEnd);
      const pieces = splitSpan(t - mi * capacity, segEnd - t, beatTicks);
      pieces.forEach((p, pi) => {
        const lastPiece = segEnd === end && pi === pieces.length - 1;
        const ev: NoteEvent = note
          ? {
              id: uid('n'),
              kind: 'note',
              pitch: midiToPitch(note.midi, key),
              duration: p.duration,
              dots: p.dots,
              ...(lastPiece ? {} : { tieToNext: true }),
              ...(first && note.lyric ? { lyric: note.lyric } : {}),
            }
          : { id: uid('r'), kind: 'rest', duration: p.duration, dots: p.dots };
        first = false;
        out[mi - from]?.push(ev);
      });
      t = segEnd;
    }
  };
  for (const n of sorted) {
    const s = Math.max(n.startTick, cursor, rangeStart);
    const e = Math.min(n.endTick, rangeEnd);
    if (e - s < 12) continue;
    if (s > cursor) emit(cursor, s, null);
    emit(s, e, n);
    cursor = e;
  }
  // Fill the tail of the last touched measure with rests; fully empty bars stay empty.
  if (cursor > rangeStart && cursor < rangeEnd && cursor % capacity !== 0) {
    emit(cursor, (Math.floor(cursor / capacity) + 1) * capacity, null);
  }
  return out;
}

/** Notes of a track as grid notes (ties merged), measured on the nominal bar length. */
export function trackToGridNotes(track: VoiceTrack, capacity: number, from = 0, to = track.measures.length): GridNote[] {
  const out: GridNote[] = [];
  let tie: GridNote | null = null;
  for (let mi = from; mi < to; mi++) {
    let tick = mi * capacity;
    for (const e of track.measures[mi]?.events ?? []) {
      const len = eventTicks(e);
      if (e.kind === 'note' && e.pitch) {
        const midi = pitchToMidi(e.pitch);
        if (tie && tie.midi === midi && tie.endTick === tick) tie.endTick = tick + len;
        else {
          tie = { startTick: tick, endTick: tick + len, midi, lyric: e.lyric };
          out.push(tie);
        }
        if (!e.tieToNext) tie = null;
      } else tie = null;
      tick += len;
    }
  }
  return out;
}

export function trackHasNotes(track: VoiceTrack, from = 0, to = track.measures.length): boolean {
  for (let mi = from; mi < to; mi++) if (track.measures[mi]?.events.some((e) => e.kind === 'note')) return true;
  return false;
}

export function beatTicksOf(project: ScoreProject): number {
  return 96 * (4 / project.timeSignature.beatValue);
}

export interface TrackWrite {
  trackId: string;
  /** Events per measure starting at `from`. */
  measures: NoteEvent[][];
}

/* ------------------------------------------------------------------ */
/* Slurs across a rewrite                                              */
/* ------------------------------------------------------------------ */

interface FlatNote {
  mi: number;
  ei: number;
  /** Absolute tick on the nominal bar length (as trackToGridNotes). */
  tick: number;
  len: number;
  e: NoteEvent;
}

function flatNotes(measures: Measure[], capacity: number): FlatNote[] {
  const out: FlatNote[] = [];
  measures.forEach((m, mi) => {
    let tick = mi * capacity;
    m.events.forEach((e, ei) => {
      const len = eventTicks(e);
      if (e.kind === 'note' && e.pitch) out.push({ mi, ei, tick, len, e });
      tick += len;
    });
  });
  return out;
}

/** Slurs as pairs of notes, paired the same way the score view pairs them. */
function slurSpans(measures: Measure[], capacity: number): { start: FlatNote; end: FlatNote }[] {
  const spans: { start: FlatNote; end: FlatNote }[] = [];
  let open: FlatNote | null = null;
  for (const n of flatNotes(measures, capacity)) {
    if (n.e.slurEnd && open) {
      spans.push({ start: open, end: n });
      open = null;
    }
    if (n.e.slurStart) open = n;
  }
  return spans;
}

/** Note sounding at `tick`, else the first note after it (before `limit`). */
function noteFrom(notes: FlatNote[], tick: number, limit: number): number {
  const hit = notes.findIndex((n) => n.tick <= tick && tick < n.tick + n.len);
  if (hit >= 0) return hit;
  return notes.findIndex((n) => n.tick > tick && n.tick < limit);
}

/** Note sounding at `tick`, else the last note before it (after `limit`). */
function noteUntil(notes: FlatNote[], tick: number, limit: number): number {
  const hit = notes.findIndex((n) => n.tick <= tick && tick < n.tick + n.len);
  if (hit >= 0) return hit;
  for (let i = notes.length - 1; i >= 0; i--) if (notes[i].tick < tick && notes[i].tick > limit) return i;
  return -1;
}

/** Sets or clears one slur mark, copying only the touched bar. */
function markEvent(measures: Measure[], mi: number, ei: number, mark: 'slurStart' | 'slurEnd', on: boolean) {
  const m = measures[mi];
  const events = m.events.slice();
  const e: NoteEvent = { ...events[ei] };
  if (on) e[mark] = true;
  else delete e[mark];
  events[ei] = e;
  measures[mi] = { ...m, events };
}

/**
 * After bars [from, to) were replaced with new notes, puts back every slur
 * with an end inside those bars: each such end moves to the new note sounding
 * at the old end's onset (or the nearest note inside the slur). A slur that
 * finds no notes, or whose ends would cross, is removed with both marks.
 */
function reanchorSlurs(oldMeasures: Measure[], measures: Measure[], from: number, to: number, capacity: number) {
  const lo = from * capacity;
  const hi = to * capacity;
  const inside = (t: number) => t >= lo && t < hi;
  const affected = slurSpans(oldMeasures, capacity).filter((s) => inside(s.start.tick) || inside(s.end.tick));
  if (!affected.length) return;
  const notes = flatNotes(measures, capacity);
  const indexOf = (n: FlatNote) => notes.findIndex((x) => x.mi === n.mi && x.ei === n.ei);
  for (const s of affected) {
    const a = inside(s.start.tick) ? noteFrom(notes, s.start.tick, s.end.tick + s.end.len) : indexOf(s.start);
    const b = inside(s.end.tick) ? noteUntil(notes, s.end.tick, s.start.tick - 1) : indexOf(s.end);
    if (a >= 0 && b > a) {
      markEvent(measures, notes[a].mi, notes[a].ei, 'slurStart', true);
      markEvent(measures, notes[b].mi, notes[b].ei, 'slurEnd', true);
    } else {
      // Drop the slur: an end left outside the rewrite would otherwise pair with a later slur.
      if (!inside(s.start.tick)) markEvent(measures, s.start.mi, s.start.ei, 'slurStart', false);
      if (!inside(s.end.tick)) markEvent(measures, s.end.mi, s.end.ei, 'slurEnd', false);
    }
  }
}

/**
 * Writes event lists into tracks from measure `from`, adding bars to every
 * track when needed. Optionally changes tempo / key in the same undo step.
 * Slurs that start or end in the rewritten bars are kept by position.
 */
export function applyTrackWrites(
  writes: TrackWrite[],
  from: number,
  extra: { tempo?: number; keySignature?: KeySignature; status?: string } = {},
) {
  const ed = useEditor.getState();
  const p = ed.project;
  const needed = Math.max(p.measureCount, ...writes.map((w) => from + w.measures.length));
  const byId = new Map(writes.map((w) => [w.trackId, w]));
  const capacity = measureCapacity(p.timeSignature);
  const tracks = p.tracks.map((t) => {
    const w = byId.get(t.id);
    if (!w && needed === p.measureCount) return t;
    const measures: Measure[] = t.measures.slice();
    while (measures.length < needed) measures.push(createMeasure());
    if (w) {
      w.measures.forEach((events, i) => (measures[from + i] = { ...measures[from + i], events }));
      reanchorSlurs(t.measures, measures, from, from + w.measures.length, capacity);
    }
    return { ...t, measures };
  });
  const project: ScoreProject = {
    ...p,
    measureCount: needed,
    tracks,
    ...(extra.tempo ? { tempo: Math.max(20, Math.min(300, Math.round(extra.tempo))) } : {}),
    ...(extra.keySignature ? { keySignature: extra.keySignature } : {}),
  };
  useEditor.setState({ project, lyricEdit: null, status: extra.status ?? null, statusTone: 'info' });
}

export function capacityOf(project: ScoreProject): number {
  return measureCapacity(project.timeSignature);
}
