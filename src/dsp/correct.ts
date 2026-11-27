import type { CorrectionStats } from '../types/dsp';
import { decimate, hann, median, yinTrack } from './math';

/**
 * Non-destructive pitch and timing correction of one take against the voice's
 * score notes. Returns a new buffer; the input is not modified.
 *
 * Pitch: each note's median sung pitch is compared with the written pitch
 * (octave-folded, so a part sung an octave down still matches). The note is
 * shifted by `pitchStrength` x error as a constant amount with short ramps, so
 * vibrato and expression survive. Errors above 1.5 semitones are treated as a
 * different note and left alone.
 *
 * Timing: the sung onset of each note is found near the written onset (where
 * the pitch settles onto the note, or an energy attack for repeated notes).
 * A piecewise-linear time map moves onsets by `timingStrength` x error.
 *
 * Rendering: overlap-add of resampled Hann grains read through the time map;
 * each grain is aligned to the already rendered output by cross-correlation
 * (SOLA) wherever pitch or tempo is being changed, which avoids phasing.
 */

export interface CorrectNote {
  /** Seconds in take time (0 = first sample of the take). */
  start: number;
  end: number;
  midi: number;
}

const ANALYSIS_HOP = 0.01;
const MAX_TIMING_SHIFT = 0.15;
const MAX_PITCH_ERROR = 1.5;
const RAMP_SEC = 0.025;

type Progress = (stage: string, p: number) => void;

export function correctTake(
  x: Float32Array,
  sr: number,
  notes: CorrectNote[],
  pitchStrength: number,
  timingStrength: number,
  progress: Progress,
): { data: Float32Array; stats: CorrectionStats } {
  const len = x.length;
  const dur = len / sr;
  const usable = notes.filter((n) => n.end > 0 && n.start < dur && n.end - n.start > 0.04);

  /* 1. Pitch analysis --------------------------------------------- */
  progress('Analysing take', 0);
  const { data: y, sr: ysr } = decimate(x, sr, 11000);
  const frames = yinTrack(y, ysr, ANALYSIS_HOP, 60, 1100, (p) => progress('Analysing take', p));
  const frameAt = (sec: number) => Math.round(sec / ANALYSIS_HOP);
  const near = (detected: number, target: number) => {
    const d = target - detected;
    return Math.abs(d - 12 * Math.round(d / 12));
  };

  /* 2. Per-note pitch error and sung onset -------------------------- */
  progress('Comparing with the score', 0);
  interface NoteFix {
    inStart: number;
    inEnd: number;
    shift: number;
  }
  const fixes: NoteFix[] = [];
  const anchors: { a: number; o: number }[] = [];
  let pitchErrSum = 0;
  let pitchErrN = 0;
  let timeErrSum = 0;
  let timeErrN = 0;
  let pitchCorrected = 0;

  usable.forEach((n, i) => {
    // Sung onset near the written onset.
    let onset: number | null = null;
    const prevSame = i > 0 && usable[i - 1].midi === n.midi && n.start - usable[i - 1].end < 0.05;
    const f0 = Math.max(1, frameAt(n.start - MAX_TIMING_SHIFT));
    const f1 = Math.min(frames.length - 4, frameAt(n.start + MAX_TIMING_SHIFT));
    if (!prevSame) {
      for (let f = f0; f <= f1; f++) {
        const settled = [0, 1, 2].every((k) => {
          const m = frames[f + k]?.midi;
          return m !== undefined && !Number.isNaN(m) && near(m, n.midi) < 0.8;
        });
        const before = frames[f - 1]?.midi;
        const arrived = before === undefined || Number.isNaN(before) || near(before, n.midi) >= 0.8;
        if (settled && arrived) {
          onset = f * ANALYSIS_HOP;
          break;
        }
      }
    } else {
      let best = 4; // dB rise needed for a re-attack
      for (let f = f0; f <= f1; f++) {
        const rise = (frames[f + 2]?.db ?? -100) - (frames[f - 1]?.db ?? -100);
        if (rise > best) {
          best = rise;
          onset = (f + 1) * ANALYSIS_HOP;
        }
      }
    }
    if (onset !== null) {
      const err = n.start - onset;
      timeErrSum += Math.abs(err);
      timeErrN++;
      if (timingStrength > 0) anchors.push({ a: onset, o: onset + timingStrength * err });
    }

    // Median pitch over the body of the note.
    const bodyStart = (onset ?? n.start) + Math.min(0.04, (n.end - n.start) * 0.2);
    const bodyEnd = n.end - Math.min(0.04, (n.end - n.start) * 0.2);
    const sung: number[] = [];
    for (let f = frameAt(bodyStart); f <= frameAt(bodyEnd) && f < frames.length; f++) {
      const m = frames[f]?.midi;
      if (m !== undefined && !Number.isNaN(m)) sung.push(m);
    }
    if (sung.length < 3) return;
    const detected = median(sung);
    let dev = n.midi - detected;
    dev -= 12 * Math.round(dev / 12);
    pitchErrSum += Math.abs(dev);
    pitchErrN++;
    if (Math.abs(dev) > MAX_PITCH_ERROR || pitchStrength <= 0 || Math.abs(dev) < 0.03) return;
    pitchCorrected++;
    fixes.push({ inStart: onset ?? n.start, inEnd: n.end, shift: pitchStrength * dev });
  });
  // A note's region ends where the next one begins.
  fixes.sort((p, q) => p.inStart - q.inStart);
  for (let i = 0; i + 1 < fixes.length; i++) fixes[i].inEnd = Math.min(fixes[i].inEnd, fixes[i + 1].inStart);

  /* 3. Monotonic time map (input -> output) ------------------------- */
  anchors.sort((p, q) => p.a - q.a);
  const map: { a: number; o: number }[] = [];
  for (const an of anchors) {
    const last = map[map.length - 1];
    if (!last) {
      map.push(an);
      continue;
    }
    const da = an.a - last.a;
    const dout = an.o - last.o;
    if (da < 0.03) continue;
    if (dout < da * 0.5 || dout > da * 2) continue; // would squash or stretch too hard
    map.push(an);
  }
  const outToIn = (t: number): number => {
    if (!map.length) return t;
    if (t <= map[0].o) return t - (map[0].o - map[0].a);
    for (let i = 1; i < map.length; i++) {
      if (t <= map[i].o) {
        const p = map[i - 1];
        const q = map[i];
        return p.a + ((t - p.o) * (q.a - p.a)) / (q.o - p.o);
      }
    }
    const l = map[map.length - 1];
    return t - (l.o - l.a);
  };
  const slopeAt = (t: number): number => {
    for (let i = 1; i < map.length; i++) {
      if (t <= map[i].o && t >= map[i - 1].o) return (map[i].a - map[i - 1].a) / (map[i].o - map[i - 1].o);
    }
    return 1;
  };
  let fixIdx = 0;
  const shiftAt = (tin: number): number => {
    while (fixIdx > 0 && fixes[fixIdx].inStart > tin) fixIdx--;
    while (fixIdx + 1 < fixes.length && fixes[fixIdx + 1].inStart <= tin) fixIdx++;
    const fx = fixes[fixIdx];
    if (!fx || tin < fx.inStart || tin > fx.inEnd) return 0;
    const ramp = Math.min(RAMP_SEC, (fx.inEnd - fx.inStart) / 3);
    const g = Math.min(1, (tin - fx.inStart) / ramp, (fx.inEnd - tin) / ramp);
    return fx.shift * Math.max(0, g);
  };

  const stats: CorrectionStats = {
    notes: usable.length,
    pitchCorrected,
    timingCorrected: Math.max(0, map.length),
    meanPitchErrorCents: pitchErrN ? Math.round((pitchErrSum / pitchErrN) * 100) : 0,
    meanTimingErrorMs: timeErrN ? Math.round((timeErrSum / timeErrN) * 1000) : 0,
  };
  if (!fixes.length && !map.length) {
    progress('Rendering', 1);
    return { data: x.slice(), stats };
  }

  /* 4. Granular SOLA rendering -------------------------------------- */
  const N = sr >= 32000 ? 2048 : 1024;
  const H = N / 4;
  const halfN = N / 2;
  const win = hann(N);
  const out = new Float32Array(len);
  const wsum = new Float32Array(len);
  const grain = new Float32Array(N);
  const D = Math.round(sr * 0.008);
  const read = (pos: number) => {
    const i = Math.floor(pos);
    if (i < 0 || i + 1 >= len) return 0;
    const fr = pos - i;
    return x[i] + (x[i + 1] - x[i]) * fr;
  };
  const fill = (center: number, ratio: number) => {
    for (let k = 0; k < N; k++) grain[k] = read(center + (k - halfN) * ratio);
  };
  const total = Math.ceil((len + N) / H);
  let g = 0;
  for (let T = 0; T < len + halfN; T += H, g++) {
    const tOut = T / sr;
    const tin = outToIn(tOut);
    const semis = shiftAt(tin);
    const ratio = Math.pow(2, semis / 12);
    let center = tin * sr;
    const modifying = Math.abs(semis) > 1e-3 || Math.abs(slopeAt(tOut) - 1) > 1e-3;
    if (modifying && T > N) {
      // SOLA: choose the read offset whose grain best continues the output.
      const ov = N - H;
      const base = T - halfN;
      let best = 0;
      let bestScore = -Infinity;
      let energy = 0;
      for (let k = 0; k < ov; k += 4) {
        const idx = base + k;
        if (idx >= 0 && idx < len && wsum[idx] > 1e-3) energy += Math.abs(out[idx]);
      }
      if (energy > 1e-3) {
        for (let dlt = -D; dlt <= D; dlt += 2) {
          let acc = 0;
          for (let k = 0; k < ov; k += 4) {
            const idx = base + k;
            if (idx < 0 || idx >= len || wsum[idx] <= 1e-3) continue;
            acc += (out[idx] / wsum[idx]) * read(center + dlt + (k - halfN) * ratio) * win[k];
          }
          if (acc > bestScore) {
            bestScore = acc;
            best = dlt;
          }
        }
        center += best;
      }
    }
    fill(center, ratio);
    const base = T - halfN;
    for (let k = 0; k < N; k++) {
      const idx = base + k;
      if (idx < 0 || idx >= len) continue;
      out[idx] += grain[k] * win[k];
      wsum[idx] += win[k];
    }
    if (g % 200 === 0) progress('Rendering', g / total);
  }
  for (let i = 0; i < len; i++) out[i] = wsum[i] > 1e-3 ? out[i] / wsum[i] : 0;
  progress('Rendering', 1);
  return { data: out, stats };
}
