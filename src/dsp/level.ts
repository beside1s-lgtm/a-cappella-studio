import { toDb } from './math';

/**
 * Loudness of the sung (active) part of a take. 50 ms RMS frames; frames more
 * than 30 dB below the loudest frame (or below -55 dBFS) are treated as
 * silence and left out, so long pauses do not make a take look quiet.
 */
export function measureLevel(x: Float32Array, sr: number): { activeRmsDb: number; peakDb: number } {
  const frame = Math.max(1, Math.round(sr * 0.05));
  const energies: number[] = [];
  let peak = 0;
  for (let i = 0; i + frame <= x.length; i += frame) {
    let e = 0;
    for (let j = i; j < i + frame; j++) {
      const v = x[j];
      e += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    energies.push(e / frame);
  }
  if (!energies.length) return { activeRmsDb: -Infinity, peakDb: toDb(peak) };
  const loudest = Math.max(...energies);
  const gate = Math.max(Math.pow(10, -55 / 10), loudest * Math.pow(10, -30 / 10));
  let sum = 0;
  let n = 0;
  for (const e of energies) {
    if (e >= gate) {
      sum += e;
      n++;
    }
  }
  return { activeRmsDb: n ? 10 * Math.log10(sum / n) : -Infinity, peakDb: toDb(peak) };
}
