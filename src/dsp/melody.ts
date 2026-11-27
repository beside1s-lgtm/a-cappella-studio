import type { GridNote, MelodyExtractOptions, MelodyExtractResult } from '../types/dsp';
import { decimate, fft, hann, median, midiToHz, percentile, toDb } from './math';

/**
 * Local (no network, no API key) melody draft extraction from a mixed song.
 *
 * 1. Downmixed audio is decimated to about 11 kHz.
 * 2. Every 10 ms a harmonic-summation salience is computed over the voice
 *    range (1/3-semitone bins) from an FFT magnitude spectrum.
 * 3. A Viterbi pass picks a smooth predominant-pitch path with an unvoiced
 *    state, so accompaniment chords and gaps do not make the line jump.
 * 4. Spectral flux gives onsets; a dynamic-programming beat tracker gives beat
 *    times (detected tempo, or a fixed tempo).
 * 5. The pitch path is cut into notes and quantised to the beat grid.
 */

const HOP_SEC = 0.01;
/** Analysis window length (samples at about 11 kHz). */
const FFT_SIZE = 1024;
/** Zero-padded transform length: a finer spectrum for reading pitch between bins. */
const PAD_SIZE = 2048;
const BINS_PER_SEMI = 3;
const HARMONICS = 8;

type Progress = (stage: string, p: number) => void;

export function extractMelody(
  input: Float32Array,
  inputSr: number,
  opts: MelodyExtractOptions,
  progress: Progress,
): MelodyExtractResult {
  const s0 = Math.max(0, Math.floor(opts.startSec * inputSr));
  const s1 = Math.min(input.length, Math.floor(opts.endSec * inputSr));
  if (s1 - s0 < inputSr) throw new Error('Choose at least one second of audio');
  progress('Resampling', 0);
  const { data: x, sr } = decimate(input.subarray(s0, s1), inputSr, 11000);
  const hop = Math.round(sr * HOP_SEC);
  const nFrames = Math.max(0, Math.floor((x.length - FFT_SIZE) / hop));
  if (nFrames < 50) throw new Error('The selection is too short to analyse');

  /* 1. Spectra -> salience candidates, energy, flux ---------------- */
  const win = hann(FFT_SIZE);
  const re = new Float32Array(PAD_SIZE);
  const im = new Float32Array(PAD_SIZE);
  const half = PAD_SIZE / 2;
  const mag = new Float32Array(half);
  const prevLog = new Float32Array(half);
  const binHz = sr / PAD_SIZE;
  const fluxTop = Math.min(half, Math.floor(4000 / binHz));

  const nCand = (opts.maxMidi - opts.minMidi) * BINS_PER_SEMI + 1;
  const candHz = Array.from({ length: nCand }, (_, i) => midiToHz(opts.minMidi + i / BINS_PER_SEMI));
  const bass = opts.profile === 'bass';
  // Bass: fewer, faster-falling harmonic weights, so a pitch an octave below a
  // voice or keyboard note (which shares its even harmonics) does not outscore
  // the real bass note, whose fundamental is strong.
  const hWeight = bass
    ? [1, 0.5, 0.35, 0.25, 0.18, 0.12]
    : Array.from({ length: HARMONICS }, (_, h) => Math.pow(0.8, h));
  const nHarm = hWeight.length;
  /** Leaps (semitones) the path takes without an extra penalty. */
  const freeLeap = bass ? 12 : 7;
  const leapCost = bass ? 0.08 : 0.12;

  const energyDb = new Float32Array(nFrames);
  const flux = new Float32Array(nFrames);
  const peaks: { midi: number; sal: number }[][] = [];
  const sal = new Float32Array(nCand);

  for (let f = 0; f < nFrames; f++) {
    const off = f * hop;
    let e = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const v = x[off + i];
      e += v * v;
      re[i] = v * win[i];
      im[i] = 0;
    }
    re.fill(0, FFT_SIZE);
    im.fill(0, FFT_SIZE);
    energyDb[f] = toDb(Math.sqrt(e / FFT_SIZE));
    fft(re, im);
    let fl = 0;
    for (let k = 0; k < half; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      mag[k] = Math.sqrt(m); // mild compression keeps weak harmonics useful
      const lg = Math.log(1 + 10 * m);
      if (k < fluxTop) {
        const dlt = lg - prevLog[k];
        if (dlt > 0) fl += dlt;
      }
      prevLog[k] = lg;
    }
    flux[f] = fl;

    for (let c = 0; c < nCand; c++) {
      let acc = 0;
      for (let h = 0; h < nHarm; h++) {
        const bin = (candHz[c] * (h + 1)) / binHz;
        if (bin >= half - 1) break;
        // Magnitude read at the exact harmonic frequency (linear between bins of the
        // zero-padded spectrum). Taking the larger neighbour instead made adjacent
        // semitones score alike for low or pure tones.
        const b = Math.floor(bin);
        const fr = bin - b;
        acc += hWeight[h] * (mag[b] * (1 - fr) + mag[b + 1] * fr);
      }
      sal[c] = acc;
    }
    // Keep the four strongest local maxima as path candidates.
    const local: { midi: number; sal: number }[] = [];
    for (let c = 1; c < nCand - 1; c++) {
      if (sal[c] > sal[c - 1] && sal[c] >= sal[c + 1]) {
        // Parabolic peak: pitch between candidates and its true height, so vibrato
        // passing between candidate pitches does not make the salience wobble.
        const a = sal[c - 1];
        const b = sal[c];
        const g = sal[c + 1];
        const den = a - 2 * b + g;
        const d = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - g)) / den)) : 0;
        local.push({ midi: opts.minMidi + (c + d) / BINS_PER_SEMI, sal: b - 0.25 * (a - g) * d });
      }
    }
    local.sort((a, b) => b.sal - a.sal);
    peaks.push(local.slice(0, 4));
    if (f % 250 === 0) progress('Analysing pitch', f / nFrames);
  }

  /* 2. Viterbi predominant pitch path ------------------------------ */
  progress('Tracking melody', 0);
  const loudDb = percentile(energyDb, 0.95);
  const silentDb = Math.max(-55, loudDb - 30);
  const salRef = percentile(
    peaks.map((p) => p[0]?.sal ?? 0),
    0.9,
  ) || 1;
  const UNVOICED = -1;
  type Cell = { midi: number; sal: number; cost: number; back: number };
  const lattice: Cell[][] = [];
  for (let f = 0; f < nFrames; f++) {
    const quiet = energyDb[f] < silentDb;
    const states: Cell[] = [{ midi: UNVOICED, sal: 0, cost: quiet ? 0 : 1.6, back: -1 }];
    for (const p of peaks[f]) {
      const norm = Math.min(1, p.sal / salRef);
      states.push({ midi: p.midi, sal: p.sal, cost: -Math.log(norm + 1e-3) + (quiet ? 6 : 0), back: -1 });
    }
    if (f > 0) {
      const prev = lattice[f - 1];
      for (const s of states) {
        let best = Infinity;
        let arg = 0;
        prev.forEach((p, i) => {
          let t: number;
          if (p.midi === UNVOICED && s.midi === UNVOICED) t = 0;
          else if (p.midi === UNVOICED || s.midi === UNVOICED) t = 1.2;
          else {
            const jump = Math.abs(p.midi - s.midi);
            t = leapCost * jump + (jump > freeLeap ? 3 : 0);
          }
          const c = p.cost + t;
          if (c < best) {
            best = c;
            arg = i;
          }
        });
        s.cost += best;
        s.back = arg;
      }
    }
    lattice.push(states);
  }
  const path = new Float32Array(nFrames).fill(NaN);
  const pathSal = new Float32Array(nFrames);
  let idx = lattice[nFrames - 1].reduce((bi, s, i, arr) => (s.cost < arr[bi].cost ? i : bi), 0);
  for (let f = nFrames - 1; f >= 0; f--) {
    const cell = lattice[f][idx];
    path[f] = cell.midi === UNVOICED ? NaN : cell.midi;
    pathSal[f] = cell.sal;
    idx = cell.back;
  }
  // 5-frame median smoothing of voiced runs.
  const smooth = new Float32Array(nFrames).fill(NaN);
  for (let f = 0; f < nFrames; f++) {
    if (Number.isNaN(path[f])) continue;
    const win5: number[] = [];
    for (let k = -2; k <= 2; k++) if (!Number.isNaN(path[f + k])) win5.push(path[f + k]);
    smooth[f] = median(win5);
  }
  const voicedRatio = smooth.reduce((n, v) => n + (Number.isNaN(v) ? 0 : 1), 0) / nFrames;
  if (voicedRatio < 0.03) throw new Error('No clear melody was found in the selection');

  /* 3. Onset envelope and beat tracking ---------------------------- */
  progress('Finding the beat', 0);
  const onset = normalise(highPass(flux));
  const beats = trackBeats(onset, opts.fixedBpm);
  const ibi = median(beats.slice(1).map((b, i) => b - beats[i])) * HOP_SEC;
  const bpm = opts.fixedBpm ?? Math.round(60 / ibi);

  /* 4. Pitch path -> note segments --------------------------------- */
  progress('Building notes', 0);
  const segs = segmentNotes(smooth, pathSal);

  /* 5. Grid quantisation ------------------------------------------- */
  const firstFrame = segs.length ? segs[0].start : 0;
  // Bar 1 starts on the last tracked beat at or just after-before the first note.
  let k0 = 0;
  for (let i = 0; i < beats.length; i++) if (beats[i] <= firstFrame + 0.25 * (ibi / HOP_SEC)) k0 = i;
  const beatPos = (frame: number) => {
    // Piecewise-linear frame -> beat number relative to beat k0.
    if (frame <= beats[0]) return (frame - beats[0]) / (ibi / HOP_SEC) - k0;
    for (let i = 1; i < beats.length; i++) {
      if (frame <= beats[i]) return i - 1 + (frame - beats[i - 1]) / (beats[i] - beats[i - 1]) - k0;
    }
    return beats.length - 1 + (frame - beats[beats.length - 1]) / (ibi / HOP_SEC) - k0;
  };
  const q = opts.gridTicks;
  const toTick = (frame: number) => Math.round((beatPos(frame) * 96) / q) * q;
  const notes: GridNote[] = [];
  for (const s of segs) {
    const startTick = Math.max(0, toTick(s.start));
    let endTick = toTick(s.end);
    if (endTick <= startTick) endTick = startTick + q;
    const prev = notes[notes.length - 1];
    if (prev) {
      if (startTick < prev.endTick) {
        if (startTick <= prev.startTick) {
          // Same grid slot: keep the longer note.
          if (endTick - startTick > prev.endTick - prev.startTick) notes.pop();
          else continue;
        } else prev.endTick = startTick;
      } else if (startTick - prev.endTick <= q && prev.midi !== s.midi) {
        prev.endTick = startTick; // absorb tiny breaths between notes (legato)
      }
    }
    notes.push({ startTick, endTick, midi: s.midi });
  }

  return {
    bpm,
    notes,
    keyGuess: guessKey(notes),
    originSec: opts.startSec + (beats[k0] * hop) / sr,
    analyzedSec: (s1 - s0) / inputSr,
    voicedRatio,
  };
}

/* ------------------------------------------------------------------ */

function highPass(x: Float32Array): Float32Array {
  // Subtract a moving average (about 0.3 s) so slow loudness changes are ignored.
  const out = new Float32Array(x.length);
  const r = 15;
  let acc = 0;
  for (let i = 0; i < Math.min(x.length, r); i++) acc += x[i];
  for (let i = 0; i < x.length; i++) {
    const add = i + r < x.length ? x[i + r] : 0;
    const drop = i - r - 1 >= 0 ? x[i - r - 1] : 0;
    acc += add - drop;
    const n = Math.min(x.length, i + r + 1) - Math.max(0, i - r);
    out[i] = Math.max(0, x[i] - acc / n);
  }
  return out;
}

function normalise(x: Float32Array): Float32Array {
  let m = 0;
  for (const v of x) m += v;
  m /= x.length || 1;
  let sd = 0;
  for (const v of x) sd += (v - m) * (v - m);
  sd = Math.sqrt(sd / (x.length || 1)) || 1;
  return x.map((v) => v / sd);
}

/**
 * Dynamic-programming beat tracker (Ellis 2007). Returns beat positions in
 * frames. With no fixed tempo the period comes from the onset autocorrelation
 * weighted towards 110 BPM.
 */
function trackBeats(onset: Float32Array, fixedBpm: number | null): number[] {
  const n = onset.length;
  const framesPerMin = 60 / HOP_SEC;
  let period: number;
  if (fixedBpm) {
    period = framesPerMin / fixedBpm;
  } else {
    let best = 0;
    period = framesPerMin / 110;
    for (let lag = Math.floor(framesPerMin / 180); lag <= Math.ceil(framesPerMin / 60); lag++) {
      let ac = 0;
      for (let i = 0; i + lag < n; i++) ac += onset[i] * onset[i + lag];
      ac /= n - lag;
      const bpm = framesPerMin / lag;
      const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 110) / 0.7, 2));
      if (ac * w > best) {
        best = ac * w;
        period = lag;
      }
    }
  }
  const alpha = 100;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2);
  const hi = Math.round(period * 2);
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    for (let p = t - hi; p <= t - lo; p++) {
      if (p < 0) continue;
      const pen = Math.log((t - p) / period);
      const v = score[p] - alpha * pen * pen;
      if (v > best || arg < 0) {
        best = v;
        arg = p;
      }
    }
    score[t] = onset[t] + (arg >= 0 ? Math.max(0, best) : 0);
    back[t] = arg >= 0 && best > 0 ? arg : -1;
  }
  // Start backtracking from the best-scoring frame within the last period.
  let t = n - 1;
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i] > score[t]) t = i;
  const beats: number[] = [];
  while (t >= 0) {
    beats.push(t);
    t = back[t];
  }
  beats.reverse();
  // Extend with the period before the first and after the last tracked beat.
  while (beats[0] - period >= 0) beats.unshift(beats[0] - period);
  while (beats[beats.length - 1] + period < n) beats.push(beats[beats.length - 1] + period);
  if (beats.length < 2) return [0, period];
  return beats;
}

interface Segment {
  start: number;
  end: number;
  midi: number;
}

/** Half-width (frames) of the window that averages vibrato out: about one cycle of 5-6 Hz vibrato. */
const VIBRATO_HALF = 9;
/** Pieces whose vibrato-free pitch differs less than this (semitones) are one note. */
const SAME_NOTE = 0.6;
/** Pieces shorter than this (frames) passing between two pitches are a slide, not a note. */
const GLIDE_FRAMES = 10;

/**
 * Pitch with vibrato averaged out: mean over about one vibrato cycle, within
 * the same voiced run and never across a re-attack (`breaks`). A sung note
 * with vibrato keeps a flat centre line here, while a real step to another
 * note still shows as a step.
 */
function vibratoFree(pitch: Float32Array, breaks: Set<number>): Float32Array {
  const out = new Float32Array(pitch.length).fill(NaN);
  let runStart = -1;
  for (let f = 0; f <= pitch.length; f++) {
    const voiced = f < pitch.length && !Number.isNaN(pitch[f]);
    if (voiced && runStart >= 0 && breaks.has(f)) {
      // Close the run at a re-attack and start a new one here.
      fillRun(pitch, out, runStart, f);
      runStart = f;
      continue;
    }
    if (voiced && runStart < 0) runStart = f;
    if (!voiced && runStart >= 0) {
      fillRun(pitch, out, runStart, f);
      runStart = -1;
    }
  }
  return out;
}

function fillRun(pitch: Float32Array, out: Float32Array, runStart: number, runEnd: number) {
  for (let k = runStart; k < runEnd; k++) {
    const a = Math.max(runStart, k - VIBRATO_HALF);
    const b = Math.min(runEnd - 1, k + VIBRATO_HALF);
    let s = 0;
    for (let j = a; j <= b; j++) s += pitch[j];
    out[k] = s / (b - a + 1);
  }
}

interface Piece {
  start: number;
  end: number;
  frames: number[];
  /** Starts after silence or a re-attack: never merged into the note before it. */
  hard: boolean;
}

/**
 * Cuts the pitch path into notes in two passes. The first pass splits
 * eagerly wherever the pitch moves (and at re-attacks). The second pass joins
 * neighbouring pieces whose vibrato-free pitch is the same, so vibrato, scoops
 * and small wobbles no longer chop one sung note into many short ones, while
 * runs of real short notes stay separate.
 */
function segmentNotes(pitch: Float32Array, sal: Float32Array): Segment[] {
  const MIN_FRAMES = 7;
  const pieces: Piece[] = [];
  let cur: number[] = [];
  let curStart = 0;
  let hard = true;
  const flush = (end: number) => {
    if (cur.length) pieces.push({ start: curStart, end, frames: cur, hard });
    cur = [];
  };
  let away = 0;
  /**
   * Re-attack on a held pitch: the melody's own salience dipped in the last
   * few frames and has just recovered. A drum hit under a held note raises
   * broadband flux but does not dip the melody, so it does not split notes.
   */
  const reattack = (f: number) => {
    if (f - curStart < 12) return false;
    const body: number[] = [];
    for (let k = Math.max(curStart, f - 36); k < f - 6; k++) body.push(sal[k]);
    if (body.length < 5) return false;
    const level = median(body);
    let low = Infinity;
    for (let k = f - 6; k < f; k++) low = Math.min(low, sal[k]);
    // Consonants dip the melody to about half; vibrato and mixing wobble stay above 0.62.
    return low < 0.62 * level && sal[f] >= 0.82 * level && sal[f] >= sal[f - 1];
  };
  for (let f = 0; f < pitch.length; f++) {
    const p = pitch[f];
    if (Number.isNaN(p)) {
      if (cur.length) flush(f);
      hard = true;
      away = 0;
      continue;
    }
    if (!cur.length) {
      curStart = f;
      cur.push(p);
      continue;
    }
    const ref = median(cur.slice(-10));
    if (Math.abs(p - ref) > 0.7) {
      away++;
      if (away >= 3) {
        // Pitch moved to a new note three frames ago.
        const keep = cur.slice(0, cur.length - (away - 1));
        const moved = cur.slice(cur.length - (away - 1));
        cur = keep;
        flush(f - (away - 1));
        hard = false;
        curStart = f - (away - 1);
        cur = [...moved, p];
        away = 0;
        continue;
      }
    } else {
      away = 0;
    }
    if (reattack(f)) {
      // Split where the dip was deepest (the start of the new syllable).
      let at = f - 6;
      for (let k = f - 6; k < f; k++) if (sal[k] < sal[at]) at = k;
      const keep = cur.slice(0, Math.max(0, at - curStart));
      const moved = cur.slice(Math.max(0, at - curStart));
      cur = keep;
      flush(at);
      hard = true;
      curStart = at;
      cur = moved;
    }
    cur.push(p);
  }
  if (cur.length) flush(pitch.length);

  // Second pass: join pieces that are the same note once vibrato is averaged out.
  const centre = vibratoFree(pitch, new Set(pieces.filter((pc) => pc.hard).map((pc) => pc.start)));
  const centreOf = (pc: Piece) => {
    let s = 0;
    for (let f = pc.start; f < pc.end; f++) s += centre[f];
    return s / Math.max(1, pc.end - pc.start);
  };
  const merged: Piece[] = [];
  for (const pc of pieces) {
    const prev = merged[merged.length - 1];
    if (prev && !pc.hard && pc.start === prev.end && Math.abs(centreOf(pc) - centreOf(prev)) < SAME_NOTE) {
      prev.end = pc.end;
      prev.frames = prev.frames.concat(pc.frames);
    } else merged.push({ ...pc, frames: pc.frames.slice() });
  }
  // A short glide piece left between two notes goes to the closer neighbour:
  // any piece too short to be a note, and a brief piece whose pitch lies
  // between its neighbours (a slide passing through, not a sung passing note).
  for (let i = 0; i < merged.length; i++) {
    const pc = merged[i];
    if (pc.hard) continue;
    const prev = merged[i - 1];
    const next = merged[i + 1];
    const c = centreOf(pc);
    const linked = prev && next && prev.end === pc.start && next.start === pc.end && !next.hard;
    const between = linked && (centreOf(prev) - c) * (c - centreOf(next)) > 0;
    if (pc.frames.length >= MIN_FRAMES && !(between && pc.frames.length < GLIDE_FRAMES)) continue;
    const toPrev = prev && prev.end === pc.start ? Math.abs(centreOf(prev) - c) : Infinity;
    const toNext = next && next.start === pc.end && !next.hard ? Math.abs(centreOf(next) - c) : Infinity;
    if (toPrev === Infinity && toNext === Infinity) continue;
    if (toPrev <= toNext) {
      prev.end = pc.end;
      prev.frames = prev.frames.concat(pc.frames);
    } else {
      next.start = pc.start;
      next.frames = pc.frames.concat(next.frames);
      next.hard = pc.hard;
    }
    merged.splice(i, 1);
    i--;
  }
  // The median of a note's frames is its centre even with vibrato or a scoop.
  return merged
    .filter((pc) => pc.frames.length >= MIN_FRAMES)
    .map((pc) => ({ start: pc.start, end: pc.end, midi: Math.round(median(pc.frames)) }));
}

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
/** Key-signature names per tonic pitch class, preferring fewer accidentals. */
export const KEY_BY_PC = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/** Krumhansl-Schmuckler fit against major and (relative) minor profiles. */
function guessKey(notes: GridNote[]): string {
  const hist = new Array(12).fill(0);
  for (const n of notes) hist[((n.midi % 12) + 12) % 12] += n.endTick - n.startTick;
  if (!hist.some((v) => v > 0)) return 'C';
  const minor = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  let best = -Infinity;
  let bestPc = 0;
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [profile, relMajorShift] of [
      [MAJOR_PROFILE, 0],
      [minor, 3],
    ] as const) {
      const r = correlate(hist, (i) => profile[(i - tonic + 12) % 12]);
      if (r > best) {
        best = r;
        bestPc = (tonic + relMajorShift) % 12;
      }
    }
  }
  return KEY_BY_PC[bestPc];
}

function correlate(a: number[], b: (i: number) => number): number {
  const bs = a.map((_, i) => b(i));
  const ma = a.reduce((s, v) => s + v, 0) / 12;
  const mb = bs.reduce((s, v) => s + v, 0) / 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    num += (a[i] - ma) * (bs[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (bs[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db || 1);
}
