import type { ScoreProject } from '../types/score';
import { eventTicks, KEY_FIFTHS, measureCapacity, pitchToMidi } from '../lib/music';
import { chordName, type Chord, type ChordQuality } from './chords';

/**
 * Harmony check for a hand-written score (no network). Finds places where
 * the parts break common voice-leading structure and proposes the smallest
 * pitch change that removes the problem without creating a new one nearby.
 *
 * 1. Every pitched track becomes a voice of merged (tied) notes; voices are
 *    ordered high to low by their median pitch.
 * 2. The score is cut into vertical slices at every note start and end.
 * 3. A chord is inferred for every beat from the notes sounding in it
 *    (duration weighted, bass weighted, key aware).
 * 4. Checks:
 *    - parallel fifths / octaves (and unisons) between any two voices that
 *      both move the same way into the same perfect interval;
 *    - dissonance: a note outside the beat's chord that clashes with another
 *      voice and is not a recognised figure (passing, neighbour, suspension,
 *      appoggiatura, escape tone, anticipation: in short, it is neither
 *      resolved by step nor a short weak passing figure);
 *    - voice crossing between neighbouring voices.
 * Dissonance is often intended, so the UI asks before fixing it.
 */

export type IssueKind = 'parallel5' | 'parallel8' | 'dissonance' | 'crossing';

export interface NoteRef {
  mi: number;
  ei: number;
}

export interface CheckNote {
  start: number;
  end: number;
  midi: number;
  /** Events this (tied) note is written as. */
  refs: NoteRef[];
}

export interface CheckVoice {
  trackId: string;
  name: string;
  /** Recommended sounding range, when the track has one. */
  range: { low: number; high: number } | null;
  notes: CheckNote[];
}

export interface CheckModel {
  voices: CheckVoice[];
  capacity: number;
  beatTicks: number;
  tonicPc: number;
  preferFlats: boolean;
}

export interface PitchFix {
  voice: number;
  note: number;
  to: number;
}

export interface HarmonyIssue {
  /** Stable signature for "keep as intended" (changes when the notes change). */
  key: string;
  kind: IssueKind;
  start: number;
  end: number;
  /** Voice indices, upper voice first. */
  voices: number[];
  /** Notes involved (the dissonant note first; for parallels the arrival notes). */
  notes: { voice: number; note: number }[];
  /** Parallels / crossings merged into one issue. */
  count: number;
  /** Dissonance: inferred chord name, the clashing voice and the interval (semitones mod 12). */
  chord?: string;
  against?: number;
  interval?: number;
}

const ISSUE_WEIGHT: Record<IssueKind, number> = { dissonance: 3, parallel5: 2, parallel8: 2, crossing: 1 };

/* ------------------------------------------------------------------ */
/* Model                                                               */
/* ------------------------------------------------------------------ */

export function buildModel(project: ScoreProject): CheckModel {
  const capacity = measureCapacity(project.timeSignature);
  const { beats, beatValue } = project.timeSignature;
  // Compound metres (6/8, 9/8, 12/8) beat in dotted quarters.
  const beatTicks = beatValue === 8 && beats % 3 === 0 && beats > 3 ? 144 : (96 * 4) / beatValue;
  const fifths = KEY_FIFTHS[project.keySignature];
  const voices: (CheckVoice & { order: number; med: number })[] = [];
  if (project.mode !== 'samulnori') {
    project.tracks.forEach((t, order) => {
      if (t.clef === 'percussion') return;
      const notes: CheckNote[] = [];
      let tie: CheckNote | null = null;
      t.measures.forEach((m, mi) => {
        let tick = mi * capacity;
        m.events.forEach((e, ei) => {
          const len = eventTicks(e);
          if (e.kind === 'note' && e.pitch) {
            const midi = pitchToMidi(e.pitch);
            if (tie && tie.midi === midi && tie.end === tick) {
              tie.end = tick + len;
              tie.refs.push({ mi, ei });
            } else {
              tie = { start: tick, end: tick + len, midi, refs: [{ mi, ei }] };
              notes.push(tie);
            }
            if (!e.tieToNext) tie = null;
          } else tie = null;
          tick += len;
        });
      });
      if (!notes.length) return;
      const sorted = notes.map((n) => n.midi).sort((a, b) => a - b);
      voices.push({ trackId: t.id, name: t.name, range: t.range, notes, order, med: sorted[sorted.length >> 1] });
    });
  }
  voices.sort((a, b) => b.med - a.med || a.order - b.order);
  return {
    voices: voices.map(({ trackId, name, range, notes }) => ({ trackId, name, range, notes })),
    capacity,
    beatTicks,
    tonicPc: (((fifths * 7) % 12) + 12) % 12,
    preferFlats: fifths < 0,
  };
}

/* ------------------------------------------------------------------ */
/* Slices and chords                                                   */
/* ------------------------------------------------------------------ */

interface Slice {
  start: number;
  end: number;
  /** Note index sounding in each voice, -1 for none. */
  at: number[];
}

function buildSlices(voices: CheckVoice[]): Slice[] {
  const cuts = new Set<number>();
  for (const v of voices) for (const n of v.notes) cuts.add(n.start).add(n.end);
  const bounds = [...cuts].sort((a, b) => a - b);
  const ptr = voices.map(() => 0);
  const out: Slice[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const start = bounds[i];
    const end = bounds[i + 1];
    const at = voices.map((v, vi) => {
      while (ptr[vi] < v.notes.length && v.notes[ptr[vi]].end <= start) ptr[vi]++;
      const n = v.notes[ptr[vi]];
      return n && n.start <= start ? ptr[vi] : -1;
    });
    if (at.some((x) => x >= 0)) out.push({ start, end, at });
  }
  return out;
}

const TEMPLATES: { q: ChordQuality; iv: number[] }[] = [
  { q: 'maj', iv: [0, 4, 7] },
  { q: 'min', iv: [0, 3, 7] },
  { q: 'dim', iv: [0, 3, 6] },
  { q: 'aug', iv: [0, 4, 8] },
  { q: '7', iv: [0, 4, 7, 10] },
  { q: 'maj7', iv: [0, 4, 7, 11] },
  { q: 'm7', iv: [0, 3, 7, 10] },
  { q: 'm7b5', iv: [0, 3, 6, 10] },
  { q: 'dim7', iv: [0, 3, 6, 9] },
  { q: 'sus4', iv: [0, 5, 7] },
  { q: '6', iv: [0, 4, 7, 9] },
  { q: 'm6', iv: [0, 3, 7, 9] },
];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const DIATONIC_Q: ChordQuality[][] = [
  ['maj', 'maj7', '6'],
  ['min', 'm7'],
  ['min', 'm7'],
  ['maj', 'maj7', '6'],
  ['maj', '7', 'sus4'],
  ['min', 'm7'],
  ['dim', 'm7b5'],
];

interface BeatChord {
  chord: Chord;
  pcs: Set<number>;
}

/** Best chord for one beat window, or null when fewer than two pitch classes sound. */
function inferChord(slices: Slice[], voices: CheckVoice[], from: number, to: number, tonicPc: number): BeatChord | null {
  const w = new Array(12).fill(0);
  let bassPc = -1;
  let bassMidi = Infinity;
  for (const s of slices) {
    if (s.end <= from || s.start >= to) continue;
    const len = Math.min(s.end, to) - Math.max(s.start, from);
    let low = Infinity;
    s.at.forEach((ni, vi) => {
      if (ni < 0) return;
      const n = voices[vi].notes[ni];
      // Notes struck in the window count more than notes held into it.
      w[n.midi % 12] += len * (n.start >= from ? 1 : 0.7);
      low = Math.min(low, n.midi);
    });
    if (s.start <= from && low < bassMidi) {
      bassMidi = low;
      bassPc = low % 12;
    }
    if (bassPc < 0 && low < Infinity) bassPc = low % 12;
  }
  const present = w.filter((x) => x > 0).length;
  if (present < 2) return null;
  const total = w.reduce((a, b) => a + b, 0);
  const avg = total / present;
  let best: { chord: Chord; pcs: number[]; score: number } | null = null;
  for (let root = 0; root < 12; root++) {
    const deg = MAJOR.indexOf((root - tonicPc + 12) % 12);
    for (const t of TEMPLATES) {
      const pcs = t.iv.map((i) => (root + i) % 12);
      let inW = 0;
      let missing = 0;
      for (const pc of pcs) {
        if (w[pc] > 0) inW += w[pc];
        else missing++;
      }
      const outW = total - inW;
      let score = inW - 1.2 * outW - 0.3 * missing * avg;
      if (bassPc === root) score += 0.25 * total;
      else if (!pcs.includes(bassPc)) score -= 0.15 * total;
      if (deg >= 0 && DIATONIC_Q[deg].includes(t.q)) score += 0.12 * total;
      // Plain triads first when a richer chord explains no more.
      score -= 0.02 * total * (pcs.length - 3);
      if (!best || score > best.score) best = { chord: { root, quality: t.q }, pcs, score };
    }
  }
  return best ? { chord: best.chord, pcs: new Set(best.pcs) } : null;
}

/* ------------------------------------------------------------------ */
/* Analysis                                                            */
/* ------------------------------------------------------------------ */

const DISSONANT = new Set([1, 2, 6, 10, 11]);
/** Clash harshness by interval class: higher is reported first. */
const HARSH: Record<number, number> = { 1: 5, 11: 5, 6: 4, 2: 3, 10: 3, 5: 1 };

export function analyse(model: CheckModel): HarmonyIssue[] {
  const { voices, beatTicks, tonicPc } = model;
  const slices = buildSlices(voices);
  const issues: HarmonyIssue[] = [];
  const chordCache = new Map<number, BeatChord | null>();
  const chordAt = (tick: number) => {
    const b = Math.floor(tick / beatTicks);
    if (!chordCache.has(b)) chordCache.set(b, inferChord(slices, voices, b * beatTicks, (b + 1) * beatTicks, tonicPc));
    return chordCache.get(b)!;
  };
  const midi = (vi: number, ni: number) => voices[vi].notes[ni].midi;

  /* Parallels ------------------------------------------------------ */
  for (let a = 0; a < voices.length; a++) {
    for (let b = a + 1; b < voices.length; b++) {
      let run: HarmonyIssue | null = null;
      for (let k = 0; k + 1 < slices.length; k++) {
        const s1 = slices[k];
        const s2 = slices[k + 1];
        const a1 = s1.at[a];
        const a2 = s2.at[a];
        const b1 = s1.at[b];
        const b2 = s2.at[b];
        if (s1.end !== s2.start || a1 < 0 || a2 < 0 || b1 < 0 || b2 < 0 || a1 === a2 || b1 === b2) continue;
        const da = midi(a, a2) - midi(a, a1);
        const db = midi(b, b2) - midi(b, b1);
        if (da === 0 || db === 0 || Math.sign(da) !== Math.sign(db)) continue;
        const c1 = (((midi(a, a1) - midi(b, b1)) % 12) + 12) % 12;
        const c2 = (((midi(a, a2) - midi(b, b2)) % 12) + 12) % 12;
        const kind: IssueKind | null = c1 === 7 && c2 === 7 ? 'parallel5' : c1 === 0 && c2 === 0 ? 'parallel8' : null;
        if (!kind) continue;
        // Consecutive hits in the same pair, within a bar of each other, are one issue.
        if (run && run.kind === kind && s2.start - run.end <= model.capacity) {
          run.end = voices[a].notes[a2].end;
          run.count++;
          continue;
        }
        run = {
          key: '',
          kind,
          start: s2.start,
          end: Math.min(voices[a].notes[a2].end, voices[b].notes[b2].end),
          voices: [a, b],
          notes: [
            { voice: a, note: a2 },
            { voice: b, note: b2 },
          ],
          count: 1,
        };
        issues.push(run);
      }
    }
  }

  /* Dissonance ----------------------------------------------------- */
  voices.forEach((v, vi) => {
    v.notes.forEach((n, ni) => {
      const len = n.end - n.start;
      const prev = v.notes[ni - 1];
      const next = v.notes[ni + 1];
      const pIn = prev && prev.end === n.start ? n.midi - prev.midi : null;
      const pOut = next && next.start === n.end ? next.midi - n.midi : null;
      const step = (d: number | null) => d !== null && d !== 0 && Math.abs(d) <= 2;
      const onBeat = n.start % beatTicks === 0;
      const weak = !onBeat || (n.start % model.capacity !== 0 && len < beatTicks);
      // Recognised figures: anything resolved by step (passing, neighbour,
      // suspension, appoggiatura), a short weak note approached by step
      // (escape tone) and a short weak anticipation of the next note.
      if (step(pOut)) return;
      if (weak && len <= beatTicks / 2 && (step(pIn) || pOut === 0)) return;
      // Ornament-length notes are not judged.
      if (len < beatTicks / 4) return;

      let worst: { harsh: number; vj: number; iv: number; tick: number } | null = null;
      for (const s of slices) {
        if (s.end <= n.start) continue;
        if (s.start >= n.end) break;
        if (s.at[vi] !== ni) continue;
        const ch = chordAt(s.start);
        if (!ch || ch.pcs.has(n.midi % 12)) continue;
        let lowest = Infinity;
        s.at.forEach((nj, vj) => {
          if (nj >= 0) lowest = Math.min(lowest, voices[vj].notes[nj].midi);
        });
        s.at.forEach((nj, vj) => {
          if (nj < 0 || vj === vi) return;
          const o = voices[vj].notes[nj].midi;
          const iv = Math.abs(n.midi - o) % 12;
          // A fourth only clashes against the bass.
          const clash = DISSONANT.has(iv) || (iv === 5 && Math.min(n.midi, o) === lowest);
          if (!clash) return;
          const harsh = HARSH[iv] ?? 1;
          if (!worst || harsh > worst.harsh) worst = { harsh, vj, iv, tick: s.start };
        });
      }
      if (!worst) return;
      const w: { harsh: number; vj: number; iv: number; tick: number } = worst;
      const ch = chordAt(w.tick)!;
      issues.push({
        key: '',
        kind: 'dissonance',
        start: n.start,
        end: n.end,
        voices: [vi, w.vj],
        notes: [{ voice: vi, note: ni }],
        count: 1,
        chord: chordName(ch.chord, model.preferFlats),
        against: w.vj,
        interval: w.iv,
      });
    });
  });

  /* Crossing ------------------------------------------------------- */
  for (let a = 0; a + 1 < voices.length; a++) {
    const b = a + 1;
    let run: HarmonyIssue | null = null;
    for (const s of slices) {
      const na = s.at[a];
      const nb = s.at[b];
      const crossed = na >= 0 && nb >= 0 && midi(b, nb) > midi(a, na);
      if (!crossed) {
        if (run && s.start > run.end) run = null;
        continue;
      }
      if (run && s.start <= run.end) {
        run.end = s.end;
        if (!run.notes.some((x) => x.voice === b && x.note === nb)) {
          run.notes.push({ voice: b, note: nb });
          run.count++;
        }
        if (!run.notes.some((x) => x.voice === a && x.note === na)) run.notes.push({ voice: a, note: na });
        continue;
      }
      run = {
        key: '',
        kind: 'crossing',
        start: s.start,
        end: s.end,
        voices: [a, b],
        notes: [
          { voice: b, note: nb },
          { voice: a, note: na },
        ],
        count: 1,
      };
      issues.push(run);
    }
  }

  for (const is of issues) {
    const pitches = is.notes.map((x) => voices[x.voice].notes[x.note].midi).join(',');
    is.key = `${is.kind}|${is.voices.map((v) => voices[v].trackId).join('/')}|${is.start}|${pitches}`;
  }
  return issues.sort((x, y) => x.start - y.start || ISSUE_WEIGHT[y.kind] - ISSUE_WEIGHT[x.kind]);
}

/* ------------------------------------------------------------------ */
/* Fix suggestions                                                     */
/* ------------------------------------------------------------------ */

export function withPitch(model: CheckModel, voice: number, note: number, to: number): CheckModel {
  const voices = model.voices.slice();
  const v = voices[voice];
  const notes = v.notes.slice();
  notes[note] = { ...notes[note], midi: to };
  voices[voice] = { ...v, notes };
  return { ...model, voices };
}

/** Chord inferred for the beat containing `tick`. */
function chordOf(model: CheckModel, tick: number): BeatChord | null {
  const b = Math.floor(tick / model.beatTicks) * model.beatTicks;
  const near = model.voices.map((v) => ({
    ...v,
    notes: v.notes.filter((n) => n.end > b && n.start < b + model.beatTicks),
  }));
  return inferChord(buildSlices(near), near, b, b + model.beatTicks, model.tonicPc);
}

/** The notes overlapping [from, to), with each voice's index offset into the full model. */
function cutWindow(model: CheckModel, from: number, to: number): { model: CheckModel; offset: number[] } {
  const offset: number[] = [];
  const voices = model.voices.map((v) => {
    let i0 = 0;
    while (i0 < v.notes.length && v.notes[i0].end <= from) i0++;
    let i1 = i0;
    while (i1 < v.notes.length && v.notes[i1].start < to) i1++;
    offset.push(i0);
    return { ...v, notes: v.notes.slice(i0, i1) };
  });
  return { model: { ...model, voices }, offset };
}

function windowCost(issues: HarmonyIssue[], from: number, to: number): number {
  let c = 0;
  for (const is of issues) if (is.end > from && is.start < to) c += ISSUE_WEIGHT[is.kind] * Math.min(is.count, 3);
  return c;
}

/** The same problem (kind and voice pair) still present around the same place. */
function stillThere(issues: HarmonyIssue[], target: HarmonyIssue): boolean {
  return issues.some(
    (is) =>
      is.kind === target.kind &&
      is.start < target.end &&
      is.end > target.start &&
      (target.kind === 'dissonance'
        ? is.notes[0].voice === target.notes[0].voice && is.notes[0].note === target.notes[0].note
        : is.voices[0] === target.voices[0] && is.voices[1] === target.voices[1]),
  );
}

/**
 * Smallest single-note change that removes the issue without adding problems
 * in the surrounding bars. Returns null when no such change is found (long
 * parallel runs are usually deliberate doubling and are not rewritten).
 */
export function suggestFix(model: CheckModel, issue: HarmonyIssue): PitchFix | null {
  if (issue.kind !== 'dissonance' && issue.count > 2) return null;
  const top = 0;
  const bottom = model.voices.length - 1;
  const targets: { voice: number; note: number; bias: number }[] = [];
  if (issue.kind === 'dissonance') targets.push({ ...issue.notes[0], bias: 0 });
  else if (issue.kind === 'crossing') {
    if (issue.notes.length > 2) return null;
    for (const n of issue.notes) targets.push({ ...n, bias: 0 });
  } else {
    // Parallels: change the lower voice's arrival first; the top voice is usually the tune.
    for (const n of issue.notes) targets.push({ ...n, bias: n.voice === top ? 2 : n.voice === bottom ? 0.5 : 0 });
  }
  const span = 2 * model.capacity;
  const from = issue.start - span;
  const to = issue.end + span;
  // Trials are analysed on the surrounding bars only (plus a bar of context).
  const local = cutWindow(model, from - model.capacity, to + model.capacity);
  const shift = (x: { voice: number; note: number }) => ({ voice: x.voice, note: x.note - local.offset[x.voice] });
  const localIssue: HarmonyIssue = { ...issue, notes: issue.notes.map(shift) };
  let best: (PitchFix & { cost: number }) | null = null;
  for (const g of targets) {
    const t = { ...shift(g), bias: g.bias };
    const v = local.model.voices[t.voice];
    const n = v.notes[t.note];
    const prev = v.notes[t.note - 1];
    const next = v.notes[t.note + 1];
    const offsets = issue.kind === 'crossing' ? [-12, 12] : [-1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -7, 7];
    for (const off of offsets) {
      const m = n.midi + off;
      if (v.range && (m < v.range.low - 1 || m > v.range.high + 1)) continue;
      const trial = withPitch(local.model, t.voice, t.note, m);
      const issues = analyse(trial);
      if (stillThere(issues, localIssue)) continue;
      let cost = windowCost(issues, from, to) + t.bias + 0.25 * Math.abs(off);
      // Stay in the key unless the written note was already chromatic, and prefer chord tones.
      const inKey = (x: number) => MAJOR.includes((((x - model.tonicPc) % 12) + 12) % 12);
      if (inKey(n.midi) && !inKey(m)) cost += 1.5;
      const ch = chordOf(trial, n.start);
      if (ch && !ch.pcs.has(m % 12)) cost += 0.6;
      // Keep the line singable: avoid creating leaps.
      if (prev && prev.end === n.start && Math.abs(m - prev.midi) > 7) cost += 1;
      if (next && next.start === n.end && Math.abs(next.midi - m) > 7) cost += 1;
      if (!best || cost < best.cost) best = { voice: g.voice, note: g.note, to: m, cost };
    }
  }
  if (!best) return null;
  return { voice: best.voice, note: best.note, to: best.to };
}
