/**
 * Small DSP helpers shared by the worker jobs. Pure functions, no DOM, so they
 * run inside a Web Worker.
 */

export function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** In-place iterative radix-2 FFT. Length must be a power of two. */
export function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/**
 * Low-pass filtered integer decimation to roughly `targetSr` or above.
 * Windowed-sinc FIR evaluated only at the kept samples.
 */
export function decimate(x: Float32Array, sr: number, targetSr: number): { data: Float32Array; sr: number } {
  const factor = Math.max(1, Math.floor(sr / targetSr));
  if (factor === 1) return { data: x, sr };
  const taps = 63;
  const half = (taps - 1) / 2;
  const cutoff = 0.45 / factor;
  const h = new Float32Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const k = i - half;
    const sinc = k === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * k) / (Math.PI * k);
    const win = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1));
    h[i] = sinc * win;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  const n = Math.floor(x.length / factor);
  const out = new Float32Array(n);
  for (let o = 0; o < n; o++) {
    const c = o * factor;
    let acc = 0;
    const lo = Math.max(0, c - half);
    const hi = Math.min(x.length - 1, c + half);
    for (let i = lo; i <= hi; i++) acc += x[i] * h[i - c + half];
    out[o] = acc;
  }
  return { data: out, sr: sr / factor };
}

export function median(values: number[]): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function percentile(values: ArrayLike<number>, p: number): number {
  const s = Array.from(values).filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
}

export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);
export const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
export const toDb = (amp: number) => (amp > 0 ? 20 * Math.log10(amp) : -Infinity);

export interface PitchFrame {
  /** MIDI (fractional) or NaN when unvoiced. */
  midi: number;
  /** Frame RMS in dBFS. */
  db: number;
}

/**
 * YIN pitch tracking (de Cheveigne and Kawahara 2002). Suited to a single
 * voice such as a recorded take. `hopSec` frames, f0 between minHz and maxHz.
 */
export function yinTrack(
  x: Float32Array,
  sr: number,
  hopSec: number,
  minHz: number,
  maxHz: number,
  onProgress?: (p: number) => void,
): PitchFrame[] {
  const hop = Math.max(1, Math.round(sr * hopSec));
  const tauMax = Math.ceil(sr / minHz);
  const tauMin = Math.max(2, Math.floor(sr / maxHz));
  const w = Math.max(tauMax, Math.round(sr * 0.03));
  const frames: PitchFrame[] = [];
  const d = new Float32Array(tauMax + 1);
  const total = Math.max(1, Math.floor((x.length - w - tauMax) / hop));
  for (let f = 0, start = 0; start + w + tauMax < x.length; f++, start += hop) {
    let energy = 0;
    for (let j = 0; j < w; j++) energy += x[start + j] * x[start + j];
    const db = toDb(Math.sqrt(energy / w));
    if (db < -60) {
      frames.push({ midi: NaN, db });
      continue;
    }
    for (let tau = tauMin; tau <= tauMax; tau++) {
      let acc = 0;
      for (let j = 0; j < w; j++) {
        const diff = x[start + j] - x[start + j + tau];
        acc += diff * diff;
      }
      d[tau] = acc;
    }
    // Cumulative mean normalised difference.
    let running = 0;
    for (let tau = 1; tau < tauMin; tau++) {
      let acc = 0;
      for (let j = 0; j < w; j++) {
        const diff = x[start + j] - x[start + j + tau];
        acc += diff * diff;
      }
      running += acc;
    }
    let best = -1;
    let bestVal = Infinity;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      running += d[tau];
      const v = running > 0 ? (d[tau] * tau) / running : 1;
      d[tau] = v;
    }
    for (let tau = tauMin + 1; tau < tauMax; tau++) {
      if (d[tau] < 0.15 && d[tau] <= d[tau + 1]) {
        best = tau;
        bestVal = d[tau];
        break;
      }
      if (d[tau] < bestVal) {
        bestVal = d[tau];
        best = tau;
      }
    }
    if (best < 0 || bestVal > 0.35) {
      frames.push({ midi: NaN, db });
    } else {
      const a = d[best - 1];
      const b = d[best];
      const c = d[best + 1] ?? b;
      const den = a - 2 * b + c;
      const shift = den !== 0 ? (0.5 * (a - c)) / den : 0;
      const tau = best + Math.max(-1, Math.min(1, shift));
      frames.push({ midi: hzToMidi(sr / tau), db });
    }
    if (onProgress && f % 200 === 0) onProgress(f / total);
  }
  return frames;
}
