import type { ScoredNote } from '../types/dsp';
import { decimate, median, yinTrack, type PitchFrame } from './math';

/**
 * Grades one take against the voice's score notes.
 *
 * Pitch: every 10 ms frame inside the body of a note earns full credit within
 * 50 cents of the written pitch, falling to none at 100 cents. Octaves are
 * folded, so a part sung an octave down still counts. Silence or unpitched
 * frames earn nothing, with 15 % slack for consonants and breaths.
 *
 * Timing: the sung onset is searched near the written one (pitch settling
 * onto the note, or an energy attack for repeated notes and unpitched
 * voices). Within 80 ms is full credit, falling to none at 250 ms.
 *
 * Quiet frames well below the take's own singing level are ignored, so faint
 * guide bleed from speakers does not count as singing.
 */

export interface ScoreNoteInput {
  /** Seconds in take time (0 = first sample of the take). */
  start: number;
  end: number;
  midi: number;
  measure: number;
  /** Rhythm parts: a grace or silent stroke. Not graded; a hit there is not an extra stroke. */
  quiet?: boolean;
}

export interface ScoreTakeResult {
  notes: ScoredNote[];
  /** Rhythm parts: loud strokes where the score has none. */
  extra: number;
}

const HOP = 0.01;
const ONSET_WINDOW = 0.25;
const ONSET_FULL = 0.08;
const CENTS_FULL = 0.5;
const CENTS_ZERO = 1.0;
const VOICED_SLACK = 0.85;

type Progress = (stage: string, p: number) => void;

const fold = (d: number) => d - 12 * Math.round(d / 12);
/** Allow octave folding only within ±1 octave (+1.5 semitone slack) to suppress high-harmonic octave errors. */
const pitchDiff = (sung: number, target: number) => (Math.abs(sung - target) <= 13.5 ? fold(sung - target) : sung - target);

export function scoreTake(
  x: Float32Array,
  sr: number,
  notes: ScoreNoteInput[],
  pitched: boolean,
  progress: Progress,
): ScoreTakeResult {
  progress('Analysing take', 0);
  const { data: y, sr: ysr } = decimate(x, sr, 11000);
  const raw = yinTrack(y, ysr, HOP, 60, 1100, (p) => progress('Analysing take', p));
  const dur = x.length / sr;
  if (!pitched) {
    progress('Comparing with the score', 0);
    return scoreRhythm(raw, notes, dur);
  }
  const frames = gate(raw);
  const at = (sec: number) => Math.round(sec / HOP);
  const midiAt = (f: number) => frames[f]?.midi ?? NaN;
  const dbAt = (f: number) => frames[f]?.db ?? -100;

  progress('Comparing with the score', 0);
  const scored = notes.map((n, i): ScoredNote => {
    const base = { measure: n.measure, start: n.start, end: n.end, midi: n.midi };
    if (n.start >= dur - 0.05) return { ...base, pitch: pitched ? 0 : null, timing: 0, deviation: null, onsetError: null };

    // Sung onset near the written onset.
    const prev = notes[i - 1];
    const reattack = !pitched || (prev && prev.midi === n.midi && n.start - prev.end < 0.05);
    const f0 = Math.max(0, at(n.start - ONSET_WINDOW));
    const f1 = Math.min(frames.length - 4, at(Math.min(n.start + ONSET_WINDOW, n.end)));
    let onset: number | null = null;
    if (!reattack) {
      for (let f = f0; f <= f1; f++) {
        const settled = [0, 1, 2].every((k) => {
          const m = midiAt(f + k);
          return !Number.isNaN(m) && Math.abs(pitchDiff(m, n.midi)) < 0.8;
        });
        if (!settled) continue;
        // Arrived: the pitch just moved onto the note (from silence, or a step of half a semitone or more).
        const before = midiAt(f - 1);
        if (Number.isNaN(before) || Math.abs(midiAt(f) - before) >= 0.5) {
          onset = f * HOP;
          break;
        }
      }
    } else {
      // The attack (a local peak of the energy rise) nearest the written onset.
      const need = pitched ? 4 : 6; // dB
      const rise = (f: number) => dbAt(f + 2) - dbAt(f - 1);
      let bestDist = Infinity;
      for (let f = f0; f <= f1; f++) {
        const r = rise(f);
        if (r < need || dbAt(f + 2) < -50 || r < rise(f - 1) || r < rise(f + 1)) continue;
        const dist = Math.abs((f + 1) * HOP - n.start);
        if (dist < bestDist) {
          bestDist = dist;
          onset = (f + 1) * HOP;
        }
      }
    }
    if (onset === null && !reattack) {
      // Off-pitch: any new sung note (start of voicing or a pitch step that then holds) near the written onset.
      let bestDist = Infinity;
      for (let f = f0; f <= f1; f++) {
        const m = midiAt(f);
        if (Number.isNaN(m)) continue;
        const held = [1, 2].every((k) => Math.abs(midiAt(f + k) - m) < 0.3);
        const before = midiAt(f - 1);
        if (!held || !(Number.isNaN(before) || Math.abs(m - before) >= 0.5)) continue;
        const dist = Math.abs(f * HOP - n.start);
        if (dist < bestDist) {
          bestDist = dist;
          onset = f * HOP;
        }
      }
    }
    if (onset === null && pitched) {
      // No new attack (legato, or the previous note was already sung at this pitch): on time if it is sounding at the written onset.
      const f = at(n.start);
      const sounding = [0, 1, 2, 3].every((k) => {
        const m = midiAt(f + k);
        return !Number.isNaN(m) && Math.abs(pitchDiff(m, n.midi)) < 0.8;
      });
      if (sounding) onset = n.start;
    }
    const onsetError = onset === null ? null : onset - n.start;
    const e = onsetError === null ? Infinity : Math.abs(onsetError);
    const timing = e <= ONSET_FULL ? 1 : e >= ONSET_WINDOW ? 0 : 1 - (e - ONSET_FULL) / (ONSET_WINDOW - ONSET_FULL);

    if (!pitched) return { ...base, pitch: null, timing, deviation: null, onsetError };

    // Pitch over the body of the note (from the sung onset when it is late).
    const len = n.end - n.start;
    let b0 = Math.max(n.start, onset ?? n.start) + Math.min(0.06, len * 0.25);
    let b1 = Math.min(dur, n.end - Math.min(0.03, len * 0.15));
    if (b1 - b0 < 0.03) {
      b0 = n.start;
      b1 = Math.min(dur, n.end);
    }
    let credit = 0;
    let count = 0;
    const devs: number[] = [];
    for (let f = at(b0); f <= at(b1) && f < frames.length; f++) {
      count++;
      const m = midiAt(f);
      if (Number.isNaN(m)) continue;
      const d = pitchDiff(m, n.midi);
      devs.push(d);
      const a = Math.abs(d);
      credit += a <= CENTS_FULL ? 1 : a >= CENTS_ZERO ? 0 : 1 - (a - CENTS_FULL) / (CENTS_ZERO - CENTS_FULL);
    }
    // Whatever part of the note falls after the end of the take was not sung.
    const writtenFrames = Math.max(count, at(n.end - Math.min(0.03, len * 0.15)) - at(b0) + 1);
    const pitch = writtenFrames > 0 ? Math.min(1, credit / Math.max(1, writtenFrames * VOICED_SLACK)) : 0;
    const deviation = devs.length >= 2 ? median(devs) : null;
    return { ...base, pitch, timing, deviation, onsetError };
  });
  return { notes: scored, extra: 0 };
}

/* ---------------- Rhythm parts (samulnori): strokes matched one to one ---------------- */

/** Attacks this far (dB) below the take's own strokes are background (a neighbour, voices). */
const RHYTHM_LEVEL_MARGIN_DB = 14;
/** Two attacks closer than this are one stroke. */
const RHYTHM_REFRACTORY = 0.07;
/** Attacks within this of a chosen stroke or a grace/silent stroke belong to it. */
const RHYTHM_TAIL = 0.1;

/**
 * Each written stroke takes at most one attack from its own window (half the gap to its
 * neighbours, at most ONSET_WINDOW): the loudest, and among near-equal ones the best-timed.
 * Attacks well below the take's own strokes are ignored; other unclaimed attacks are extra
 * strokes, so hitting everywhere cannot score.
 */
function scoreRhythm(frames: PitchFrame[], notes: ScoreNoteInput[], dur: number): ScoreTakeResult {
  const dbAt = (f: number) => frames[f]?.db ?? -100;
  const rise = (f: number) => dbAt(f + 2) - dbAt(f - 1);
  const attacks: { t: number; db: number }[] = [];
  for (let f = 1; f < frames.length - 3; f++) {
    const r = rise(f);
    if (r < 6 || dbAt(f + 2) < -50 || r < rise(f - 1) || r < rise(f + 1)) continue;
    const t = (f + 1) * HOP;
    const db = Math.max(dbAt(f + 1), dbAt(f + 2), dbAt(f + 3));
    const last = attacks[attacks.length - 1];
    if (last && t - last.t < RHYTHM_REFRACTORY) {
      if (db > last.db) attacks[attacks.length - 1] = { t, db };
      continue;
    }
    attacks.push({ t, db });
  }
  // The take's own stroke level: near the top of its attacks, so one freak peak does not set it.
  const sortedDb = attacks.map((a) => a.db).sort((a, b) => a - b);
  const ref = sortedDb.length ? sortedDb[Math.floor(sortedDb.length * 0.9)] : 0;
  const loud = attacks.filter((a) => a.db >= ref - RHYTHM_LEVEL_MARGIN_DB);

  const graded = notes.filter((n) => !n.quiet);
  const quiet = notes.filter((n) => n.quiet).map((n) => n.start);
  const used = new Set<number>();
  const chosen: number[] = [];
  const scored = graded.map((n, i): ScoredNote => {
    const base = { measure: n.measure, start: n.start, end: n.end, midi: n.midi, pitch: null, deviation: null };
    if (n.start >= dur - 0.05) return { ...base, timing: 0, onsetError: null };
    const prev = graded[i - 1]?.start ?? -Infinity;
    const next = graded[i + 1]?.start ?? Infinity;
    const lo = n.start - Math.min(ONSET_WINDOW, (n.start - prev) / 2);
    const hi = n.start + Math.min(ONSET_WINDOW, (next - n.start) / 2);
    let best = -1;
    let bestDb = -Infinity;
    loud.forEach((a, k) => {
      if (used.has(k) || a.t < lo || a.t > hi) return;
      if (a.db > bestDb) bestDb = a.db;
    });
    loud.forEach((a, k) => {
      if (used.has(k) || a.t < lo || a.t > hi || a.db < bestDb - 4) return;
      if (best < 0 || Math.abs(a.t - n.start) < Math.abs(loud[best].t - n.start)) best = k;
    });
    if (best < 0) return { ...base, timing: 0, onsetError: null };
    used.add(best);
    chosen.push(loud[best].t);
    const onsetError = loud[best].t - n.start;
    const e = Math.abs(onsetError);
    const timing = e <= ONSET_FULL ? 1 : e >= ONSET_WINDOW ? 0 : 1 - (e - ONSET_FULL) / (ONSET_WINDOW - ONSET_FULL);
    return { ...base, timing, onsetError };
  });

  // Unclaimed loud attacks inside the piece are extra strokes (not a flam tail or a grace stroke).
  const first = graded.length ? graded[0].start - ONSET_WINDOW : 0;
  const last = graded.length ? graded[graded.length - 1].end : 0;
  const near = (t: number, list: number[]) => list.some((x) => Math.abs(x - t) < RHYTHM_TAIL);
  let extra = 0;
  loud.forEach((a, k) => {
    if (used.has(k) || a.t < first || a.t > last || near(a.t, chosen) || near(a.t, quiet)) return;
    extra++;
  });
  return { notes: scored, extra };
}

/** Unvoice frames far below the take's own singing level (speaker bleed, room noise). */
function gate(frames: PitchFrame[]): PitchFrame[] {
  const voiced = frames.filter((f) => !Number.isNaN(f.midi)).map((f) => f.db);
  if (voiced.length < 10) return frames;
  voiced.sort((a, b) => a - b);
  const loud = voiced[Math.floor(voiced.length * 0.9)];
  const floor = loud - 30;
  return frames.map((f) => (f.db < floor && !Number.isNaN(f.midi) ? { midi: NaN, db: f.db } : f));
}
