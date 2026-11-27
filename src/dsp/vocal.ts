import { decimate, fft, hann } from './math';
import type { StereoPan } from '../types/dsp';

/**
 * Stereo position focus for melody extraction. 'centre' keeps the centre of
 * a stereo mix, where a lead vocal (and usually the bass) is panned, and
 * lowers everything panned to one side. 'left' / 'right' keep what leans to
 * that side (a guitar or keyboard panned away from the vocal). Local, no
 * network.
 *
 * Both channels are decimated to about 11 kHz (all the melody extractor
 * looks at), then for every STFT bin the two channels are compared: a bin
 * whose left and right parts are equal in level and phase is centre and
 * kept; one that leans to a side, or is out of phase, is turned down (or,
 * for a side, the reverse). Bins below the lowest pitch searched for are
 * dropped too. Other instruments at the same position stay; this is not
 * source separation.
 */

const FRAME = 1024;
const HOP = 256;
/** Sharpness of the centre mask: higher keeps only bins very close to centre. */
const MASK_POWER = 4;
/** Side mask: bins leaning less than this toward the side are dropped... */
const SIDE_FROM = 0.1;
/** ...and bins leaning this much more are kept in full. */
const SIDE_SPAN = 0.5;

type Progress = (stage: string, p: number) => void;

export function stereoFocus(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  lowHz: number,
  pan: StereoPan,
  progress: Progress,
): { data: Float32Array; sr: number } {
  const stage = pan === 'centre' ? 'Isolating centre' : pan === 'left' ? 'Isolating left side' : 'Isolating right side';
  progress(stage, 0);
  const L = decimate(left, sampleRate, 11000);
  const R = decimate(right, sampleRate, 11000);
  const sr = L.sr;
  const n = Math.min(L.data.length, R.data.length);
  const out = new Float32Array(n);
  const norm = new Float32Array(n);
  const win = hann(FRAME);
  const lr = new Float32Array(FRAME);
  const li = new Float32Array(FRAME);
  const rr = new Float32Array(FRAME);
  const ri = new Float32Array(FRAME);
  const half = FRAME / 2;
  const mask = new Float32Array(half + 1);
  const binHz = sr / FRAME;
  // Smooth step from 0.7x to 0.9x of the lowest voice pitch.
  const cutLo = (lowHz * 0.7) / binHz;
  const cutHi = (lowHz * 0.9) / binHz;

  const frames = Math.ceil(n / HOP) + 1;
  for (let fi = 0; fi < frames; fi++) {
    const off = fi * HOP - (FRAME - HOP);
    for (let i = 0; i < FRAME; i++) {
      const j = off + i;
      const inside = j >= 0 && j < n;
      lr[i] = inside ? L.data[j] * win[i] : 0;
      rr[i] = inside ? R.data[j] * win[i] : 0;
      li[i] = 0;
      ri[i] = 0;
    }
    fft(lr, li);
    fft(rr, ri);
    for (let k = 0; k <= half; k++) {
      const pl = lr[k] * lr[k] + li[k] * li[k];
      const pr = rr[k] * rr[k] + ri[k] * ri[k];
      const hp = k <= cutLo ? 0 : k >= cutHi ? 1 : (k - cutLo) / (cutHi - cutLo);
      if (pan === 'centre') {
        const dot = lr[k] * rr[k] + li[k] * ri[k];
        // 1 when left == right (centre), lower when panned, <= 0 when out of phase.
        const sim = pl + pr > 1e-12 ? Math.max(0, (2 * dot) / (pl + pr)) : 0;
        mask[k] = Math.pow(sim, MASK_POWER) * hp;
      } else {
        const al = Math.sqrt(pl);
        const ar = Math.sqrt(pr);
        // -1 hard left .. 0 centre .. +1 hard right.
        const pos = al + ar > 1e-9 ? (ar - al) / (ar + al) : 0;
        const lean = pan === 'left' ? -pos : pos;
        const m = Math.max(0, Math.min(1, (lean - SIDE_FROM) / SIDE_SPAN));
        mask[k] = m * m * hp;
      }
    }
    // Masked spectrum (mid for centre, that side's channel for a side), then
    // inverse FFT as conj(FFT(conj(X))) / N.
    for (let k = 0; k < FRAME; k++) {
      const m = mask[k <= half ? k : FRAME - k];
      if (pan === 'centre') {
        lr[k] = 0.5 * (lr[k] + rr[k]) * m;
        li[k] = -0.5 * (li[k] + ri[k]) * m;
      } else if (pan === 'left') {
        lr[k] = lr[k] * m;
        li[k] = -li[k] * m;
      } else {
        lr[k] = rr[k] * m;
        li[k] = -ri[k] * m;
      }
    }
    fft(lr, li);
    for (let i = 0; i < FRAME; i++) {
      const j = off + i;
      if (j < 0 || j >= n) continue;
      out[j] += (lr[i] / FRAME) * win[i];
      norm[j] += win[i] * win[i];
    }
    if (fi % 500 === 0) progress(stage, fi / frames);
  }
  for (let i = 0; i < n; i++) if (norm[i] > 1e-6) out[i] /= norm[i];
  progress(stage, 1);
  return { data: out, sr };
}
