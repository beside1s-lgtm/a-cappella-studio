import type { GridNote, HarmonyRequest, HarmonyResult } from '../types/dsp';
import {
  chordName,
  chordPcs,
  chordSeventh,
  chordThird,
  diatonicCandidates,
  parseChord,
  type Chord,
} from './chords';

/**
 * Rule-based harmoniser (no network, no API key).
 *
 * 1. Chords: user chords are kept; empty slots are filled by a Viterbi search
 *    over diatonic chords that scores melody fit (duration and metric weight),
 *    chord priors and common progressions (ii-V-I, IV-V, cadences).
 * 2. Voicing: for every time slice the active voices (any number, any order,
 *    each with its own range) get chord tones. Candidates are scored for
 *    chord coverage, doubling, spacing, range comfort and crossing; a second
 *    Viterbi pass picks the sequence with smooth voice leading and no
 *    parallel fifths or octaves. A duet or trio (one or two parts besides the
 *    melody) uses its own rules: no root-only bass, 3rds and 6ths against the
 *    melody preferred, scale tones allowed to follow melody passing notes.
 */

interface Slot {
  start: number;
  end: number;
  chord: Chord;
}

interface Slice {
  start: number;
  end: number;
  chord: Chord;
  melody: number | null;
  lyric?: string;
  /** Output rhythm inside the slice: [start, end) pairs. */
  attacks: [number, number][];
}

const TOP_VOICINGS = 30;
const MAX_ENUMERATION = 60000;

export function suggestChords(req: HarmonyRequest): string[] {
  return resolveSlots(req).map((s) => chordName(s.chord, req.preferFlats));
}

export function generateHarmony(req: HarmonyRequest): HarmonyResult {
  const warnings: string[] = [];
  const slots = resolveSlots(req);
  const chords = slots.map((s) => chordName(s.chord, req.preferFlats));
  if (!req.voices.length) {
    return { chords, voices: [], warnings: ['No voices were selected for harmony'] };
  }
  const slices = buildSlices(req, slots);
  if (!req.melody.notes.length) warnings.push('The melody voice has no notes in the chosen bars');

  /* Part order: highest range centre first. The melody is a fixed part. */
  const parts = req.voices.map((v, i) => ({ kind: 'voice' as const, i, center: (v.low + v.high) / 2 }));
  const melodyCenter = (req.melody.low + req.melody.high) / 2;
  const ordered = [...parts, { kind: 'melody' as const, i: -1, center: melodyCenter }].sort(
    (a, b) => b.center - a.center,
  );
  const voiceOrder = ordered.filter((p) => p.kind === 'voice').map((p) => p.i);
  const melodyRank = ordered.findIndex((p) => p.kind === 'melody');
  const lowest = ordered[ordered.length - 1];
  /**
   * Duet or trio (melody plus one or two parts): no part is a root-only bass;
   * parts move with the melody in 3rds and 6ths, may take a scale tone a 3rd
   * or 6th from a melody passing note, and stay close to each other.
   */
  const small = req.voices.length <= 2;
  const bassVoice = !small && lowest.kind === 'voice' ? lowest.i : -1;
  const scalePcs = [0, 2, 4, 5, 7, 9, 11].map((d) => (req.tonicPc + d) % 12);
  const pcOf = (m: number) => ((m % 12) + 12) % 12;
  /** Slices from here on sound under the last melody note (the final chord). */
  const lastNote = req.melody.notes.reduce<GridNote | null>((a, n) => (!a || n.startTick > a.startTick ? n : a), null);
  // Only a held last note (a beat or more) reads as an ending; a short one is mid-phrase.
  const finalStart =
    lastNote && lastNote.endTick - lastNote.startTick >= req.beatTicks ? lastNote.startTick : Infinity;
  /** Cost of the interval between two parts in a duet or trio. */
  const pairCost = (a: number, b: number, chordPcsNow: number[]): number => {
    const d = Math.abs(a - b);
    const iv = d % 12;
    if (iv === 3 || iv === 4 || iv === 8 || iv === 9) return -1.2;
    if (d === 0) return 3;
    if (iv === 0) return 1.5;
    if (iv === 7) return 0.8;
    if (iv === 5) return 0.6;
    const bothChord = chordPcsNow.includes(pcOf(a)) && chordPcsNow.includes(pcOf(b));
    if (iv === 6) return bothChord ? 0.5 : 2;
    // 2nds and 7ths: acceptable only between two chord tones (a 7th chord).
    return bothChord ? 1 : 3;
  };
  /** For each voice: is it ordered above the melody? */
  const aboveMelody = req.voices.map((_, i) => ordered.findIndex((p) => p.kind === 'voice' && p.i === i) < melodyRank);

  const tonic = req.tonicPc;
  const leadingTone = (tonic + 11) % 12;

  type Voicing = { pitches: number[]; cost: number };

  const voicingsFor = (slice: Slice): Voicing[] => {
    const pcs = chordPcs(slice.chord);
    const bassPc = slice.chord.bass ?? slice.chord.root;
    const cands = req.voices.map((v, i) => {
      const want = i === bassVoice ? [bassPc] : pcs;
      let list: number[] = [];
      // Duet/trio: scale tones too, so a part can shadow a melody passing note.
      const allowed = small && slice.melody !== null && !pcs.includes(pcOf(slice.melody)) ? scalePcs : want;
      for (let m = v.low; m <= v.high; m++) if (allowed.includes(pcOf(m)) || want.includes(pcOf(m))) list.push(m);
      if (!list.length) for (let m = v.low; m <= v.high; m++) if (pcs.includes(((m % 12) + 12) % 12)) list.push(m);
      if (!list.length) list = [Math.round((v.low + v.high) / 2)];
      return list;
    });
    const out: Voicing[] = [];
    const cur = new Array<number>(req.voices.length);
    let visited = 0;
    let strict = true;
    const dfs = (k: number, ceiling: number) => {
      if (visited > MAX_ENUMERATION) return;
      if (k === voiceOrder.length) {
        visited++;
        const pitches = cur.slice();
        out.push({ pitches, cost: staticCost(pitches, slice) });
        return;
      }
      const vi = voiceOrder[k];
      for (const p of cands[vi]) {
        if (strict && p > ceiling) continue;
        cur[vi] = p;
        dfs(k + 1, p);
      }
    };
    dfs(0, Infinity);
    if (!out.length) {
      // Ranges that cannot keep their order: allow crossing (penalised by staticCost).
      strict = false;
      visited = 0;
      dfs(0, Infinity);
    }
    out.sort((a, b) => a.cost - b.cost);
    return out.slice(0, TOP_VOICINGS);
  };

  const staticCost = (pitches: number[], slice: Slice): number => {
    const c = slice.chord;
    const mel = slice.melody;
    const all = mel === null ? pitches : [...pitches, mel];
    const pcCount = new Map<number, number>();
    for (const p of all) pcCount.set(((p % 12) + 12) % 12, (pcCount.get(((p % 12) + 12) % 12) ?? 0) + 1);
    let cost = 0;
    const third = chordThird(c);
    const seventh = chordSeventh(c);
    const pcs = chordPcs(c);
    const fifth = pcs[2];
    // Two or three notes cannot always spell the whole chord: missing tones cost less.
    const cover = small ? (all.length <= 2 ? 0.3 : 0.6) : 1;
    if (!pcCount.has(c.root)) cost += 5 * cover;
    if (third !== null && !pcCount.has(third)) cost += 5 * cover;
    if (seventh !== null && !pcCount.has(seventh)) cost += 1.5 * cover;
    if (fifth !== undefined && !pcCount.has(fifth) && !small) cost += 0.3;
    if (small) {
      // Final chord: the lowest sounding part on the root, as a cadence.
      if (slice.end > finalStart && pcOf(Math.min(...all)) !== c.root) cost += 5;
      const melodyOff = mel !== null && !pcs.includes(pcOf(mel));
      for (let i = 0; i < pitches.length; i++) {
        // A non-chord tone is only for following a melody passing note in 3rds/6ths.
        if (!pcs.includes(pcOf(pitches[i]))) {
          const iv = mel === null ? -1 : Math.abs(pitches[i] - mel) % 12;
          cost += melodyOff && [3, 4, 8, 9].includes(iv) ? 0.4 : 4;
        }
        if (mel !== null) cost += pairCost(pitches[i], mel, pcs);
        for (let j = i + 1; j < pitches.length; j++) cost += 0.7 * pairCost(pitches[i], pitches[j], pcs);
      }
    }
    if (third !== null && (pcCount.get(third) ?? 0) > 1) cost += 1.5 * ((pcCount.get(third) ?? 0) - 1);
    if ((pcCount.get(leadingTone) ?? 0) > 1) cost += 2;
    if (bassVoice >= 0) {
      const want = c.bass ?? c.root;
      if (((pitches[bassVoice] % 12) + 12) % 12 !== want) cost += 3;
    }
    for (let i = 0; i < pitches.length; i++) {
      const v = req.voices[i];
      const halfRange = Math.max(1, (v.high - v.low) / 2);
      cost += 0.6 * ((pitches[i] - (v.low + v.high) / 2) / halfRange) ** 2;
      for (let j = i + 1; j < pitches.length; j++) if (pitches[i] === pitches[j]) cost += 2;
      if (mel !== null) {
        if (pitches[i] === mel) cost += 1.5;
        else if (aboveMelody[i] ? pitches[i] < mel : pitches[i] > mel) cost += small ? 6 : 3;
      }
    }
    const sorted = [...all].sort((a, b) => b - a);
    for (let i = 0; i + 1 < sorted.length; i++) {
      const gap = sorted[i] - sorted[i + 1];
      // In a duet or trio every part is an inner part: keep them within an octave.
      const isBassGap = !small && i + 1 === sorted.length - 1;
      if (!isBassGap && gap > 12) cost += (gap - 12) * 0.3;
      if (isBassGap && gap > 19) cost += (gap - 19) * 0.2;
    }
    return cost;
  };

  const transitionCost = (a: number[], b: number[], ma: number | null, mb: number | null): number => {
    let cost = 0;
    for (let i = 0; i < a.length; i++) {
      const d = Math.abs(b[i] - a[i]);
      cost += d * (i === bassVoice ? 0.08 : 0.2);
      if (i !== bassVoice && d > 7) cost += d > 12 ? 3 : 1;
      if (d === 0) cost -= 0.2;
    }
    const pa = ma === null ? a : [...a, ma];
    const pb = mb === null || ma === null ? b : [...b, mb];
    const n = Math.min(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const di = pb[i] - pa[i];
        const dj = pb[j] - pa[j];
        if (di === 0 || dj === 0) continue;
        const ivA = Math.abs(pa[i] - pa[j]) % 12;
        const ivB = Math.abs(pb[i] - pb[j]) % 12;
        if ((ivA === 0 || ivA === 7) && ivA === ivB) cost += Math.sign(di) === Math.sign(dj) ? 4 : 1;
      }
    }
    return cost;
  };

  /* Viterbi over slices. */
  const layers: { v: Voicing; total: number; back: number }[][] = [];
  slices.forEach((slice, si) => {
    const vs = voicingsFor(slice);
    const layer = vs.map((v) => ({ v, total: v.cost, back: -1 }));
    if (si > 0) {
      const prev = layers[si - 1];
      const prevSlice = slices[si - 1];
      for (const cell of layer) {
        let best = Infinity;
        let arg = 0;
        prev.forEach((p, pi) => {
          const t = p.total + transitionCost(p.v.pitches, cell.v.pitches, prevSlice.melody, slice.melody);
          if (t < best) {
            best = t;
            arg = pi;
          }
        });
        cell.total += best;
        cell.back = arg;
      }
    }
    layers.push(layer);
  });

  const chosen: number[][] = new Array(slices.length);
  if (slices.length) {
    let idx = layers[layers.length - 1].reduce((bi, c, i, arr) => (c.total < arr[bi].total ? i : bi), 0);
    for (let si = slices.length - 1; si >= 0; si--) {
      const cell = layers[si][idx];
      chosen[si] = cell.v.pitches;
      idx = cell.back;
    }
  }

  const voices = req.voices.map((v, vi) => {
    const notes: GridNote[] = [];
    slices.forEach((slice, si) => {
      const pitch = chosen[si]?.[vi];
      if (pitch === undefined) return;
      slice.attacks.forEach(([s, e], ai) => {
        const lyric = req.rhythm === 'follow' ? (req.copyLyrics && ai === 0 ? slice.lyric : undefined) : req.syllable || undefined;
        notes.push({ startTick: s, endTick: e, midi: pitch, lyric });
      });
    });
    return { trackId: v.trackId, notes };
  });

  return { chords, voices, warnings };
}

/* ------------------------------------------------------------------ */
/* Chords per slot                                                     */
/* ------------------------------------------------------------------ */

const PROGRESSION_BONUS: Record<string, number> = {
  '5>1': 0.6,
  '7>1': 0.3,
  '4>5': 0.3,
  '2>5': 0.4,
  '4>1': 0.2,
  '6>2': 0.2,
  '6>4': 0.2,
  '1>4': 0.2,
  '1>5': 0.2,
  '1>6': 0.15,
  '3>6': 0.2,
  '5>6': 0.2,
  '1>2': 0.1,
  '5>4': -0.2,
};

function resolveSlots(req: HarmonyRequest): Slot[] {
  const slotLen = req.measureTicks / req.slotsPerMeasure;
  const nSlots = (req.toMeasure - req.fromMeasure) * req.slotsPerMeasure;
  const cands = diatonicCandidates(req.tonicPc);
  type State = { chord: Chord; degree: number | null; prior: number };
  const fixed: (Chord | null)[] = Array.from({ length: nSlots }, (_, i) => parseChord(req.chords[i] ?? ''));

  const fitOf = (chord: Chord, start: number, end: number) => {
    const pcs = chordPcs(chord);
    let score = 0;
    for (const n of req.melody.notes) {
      const ov = Math.min(end, n.endTick) - Math.max(start, n.startTick);
      if (ov <= 0) continue;
      const pc = ((n.midi % 12) + 12) % 12;
      const metric =
        n.startTick <= start ? 1.5 : (n.startTick - start) % req.beatTicks === 0 ? 1 : 0.6;
      const w = (ov / slotLen) * metric;
      score += w * (pcs.includes(pc) ? (pc === chord.root ? 1.2 : 1) : -0.7);
    }
    return score;
  };

  const layers: { s: State; total: number; back: number }[][] = [];
  for (let i = 0; i < nSlots; i++) {
    const start = (req.fromMeasure * req.slotsPerMeasure + i) * slotLen;
    const end = start + slotLen;
    const states: State[] = fixed[i]
      ? [
          {
            chord: fixed[i]!,
            degree:
              cands.find((c) => c.chord.root === fixed[i]!.root && chordPcs(c.chord).every((p) => chordPcs(fixed[i]!).includes(p)))
                ?.degree ?? null,
            prior: 0,
          },
        ]
      : cands.map((c) => ({ chord: c.chord, degree: c.degree, prior: c.prior }));
    const layer = states.map((s) => {
      let local = fitOf(s.chord, start, end) + s.prior;
      if (i === 0 && s.degree === 1) local += 0.4;
      if (i === nSlots - 1 && s.degree === 1) local += 0.8;
      if (i === nSlots - 1 && s.degree === 5) local += 0.2;
      return { s, total: local, back: -1 };
    });
    if (i > 0) {
      const prev = layers[i - 1];
      for (const cell of layer) {
        let best = -Infinity;
        let arg = 0;
        prev.forEach((p, pi) => {
          let t = p.total;
          if (p.s.degree && cell.s.degree) {
            t += PROGRESSION_BONUS[`${p.s.degree}>${cell.s.degree}`] ?? 0;
            if (p.s.degree === 5 && p.s.chord.quality === '7' && cell.s.degree === 1) t += 0.2;
          }
          if (t > best) {
            best = t;
            arg = pi;
          }
        });
        cell.total += best;
        cell.back = arg;
      }
    }
    layers.push(layer);
  }
  const out: Slot[] = new Array(nSlots);
  if (!nSlots) return out;
  let idx = layers[nSlots - 1].reduce((bi, c, i, arr) => (c.total > arr[bi].total ? i : bi), 0);
  for (let i = nSlots - 1; i >= 0; i--) {
    const cell = layers[i][idx];
    const start = (req.fromMeasure * req.slotsPerMeasure + i) * slotLen;
    out[i] = { start, end: start + slotLen, chord: cell.s.chord };
    idx = cell.back;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Time slices                                                         */
/* ------------------------------------------------------------------ */

function buildSlices(req: HarmonyRequest, slots: Slot[]): Slice[] {
  const melodyAt = (start: number, end: number): { midi: number | null; lyric?: string } => {
    let best: GridNote | null = null;
    let bestOv = 0;
    for (const n of req.melody.notes) {
      const ov = Math.min(end, n.endTick) - Math.max(start, n.startTick);
      const weighted = n.startTick <= start && n.endTick > start ? ov * 2 : ov;
      if (ov > 0 && weighted > bestOv) {
        bestOv = weighted;
        best = n;
      }
    }
    return { midi: best?.midi ?? null, lyric: best?.lyric };
  };

  if (req.rhythm === 'follow') {
    const out: Slice[] = [];
    for (const slot of slots) {
      for (const n of req.melody.notes) {
        const s = Math.max(slot.start, n.startTick);
        const e = Math.min(slot.end, n.endTick);
        if (e <= s) continue;
        out.push({
          start: s,
          end: e,
          chord: slot.chord,
          melody: n.midi,
          lyric: s === n.startTick ? n.lyric : undefined,
          attacks: [[s, e]],
        });
      }
    }
    return out;
  }

  return slots.map((slot) => {
    const { midi } = melodyAt(slot.start, slot.end);
    const attacks: [number, number][] = [];
    if (req.rhythm === 'pulse') {
      for (let t = slot.start; t < slot.end; t += req.beatTicks) attacks.push([t, Math.min(slot.end, t + req.beatTicks)]);
    } else {
      attacks.push([slot.start, slot.end]);
    }
    return { start: slot.start, end: slot.end, chord: slot.chord, melody: midi, attacks };
  });
}
