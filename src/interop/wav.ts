/**
 * Lossless PCM WAV encoding (RIFF WAVE, integer PCM, little endian).
 * 16-bit output uses TPDF dither; 24-bit output is truncated-free rounding.
 * Pure function: runs in the export worker.
 */
export function encodeWav(channels: Float32Array[], sampleRate: number, bitDepth: 16 | 24): Uint8Array {
  const nCh = channels.length;
  const frames = channels[0]?.length ?? 0;
  const bytesPer = bitDepth / 8;
  const dataBytes = frames * nCh * bytesPer;
  const out = new Uint8Array(44 + dataBytes);
  const v = new DataView(out.buffer);
  const ascii = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, nCh, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nCh * bytesPer, true);
  v.setUint16(32, nCh * bytesPer, true);
  v.setUint16(34, bitDepth, true);
  ascii(36, 'data');
  v.setUint32(40, dataBytes, true);

  let o = 44;
  if (bitDepth === 16) {
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < nCh; c++) {
        const dither = (Math.random() - Math.random()) / 32768;
        const s = Math.max(-1, Math.min(1, channels[c][i] + dither));
        v.setInt16(o, Math.round(s < 0 ? s * 32768 : s * 32767), true);
        o += 2;
      }
    }
  } else {
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < nCh; c++) {
        const s = Math.max(-1, Math.min(1, channels[c][i]));
        let x = Math.round(s < 0 ? s * 8388608 : s * 8388607);
        if (x < 0) x += 0x1000000;
        out[o] = x & 0xff;
        out[o + 1] = (x >> 8) & 0xff;
        out[o + 2] = (x >> 16) & 0xff;
        o += 3;
      }
    }
  }
  return out;
}

/** Reads back a PCM WAV header (used by tests and by imports of WAV takes). */
export function readWavHeader(bytes: Uint8Array): { sampleRate: number; channels: number; bitDepth: number; frames: number } | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let p = 12;
  let fmt: { channels: number; sampleRate: number; bitDepth: number } | null = null;
  while (p + 8 <= bytes.length) {
    const id = tag(p);
    const size = v.getUint32(p + 4, true);
    if (id === 'fmt ') fmt = { channels: v.getUint16(p + 10, true), sampleRate: v.getUint32(p + 12, true), bitDepth: v.getUint16(p + 22, true) };
    if (id === 'data' && fmt) return { ...fmt, frames: size / (fmt.channels * (fmt.bitDepth / 8)) };
    p += 8 + size + (size % 2);
  }
  return null;
}
