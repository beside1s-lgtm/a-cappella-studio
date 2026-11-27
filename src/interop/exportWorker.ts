/**
 * Export worker: PCM WAV encoding plus CRC-32, off the UI thread and away from
 * the playback engine. One job per worker; the client terminates it after.
 */
import { encodeWav } from './wav';
import { crc32Update } from './zip';

export type ExportJob = { kind: 'wav'; channels: Float32Array[]; sampleRate: number; bitDepth: 16 | 24 };
export type ExportReply = { type: 'done'; bytes: Uint8Array; crc: number } | { type: 'error'; message: string };

interface WorkerScope {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((ev: MessageEvent<ExportJob>) => void) | null;
}
const ctx = self as unknown as WorkerScope;

ctx.onmessage = (ev) => {
  try {
    const job = ev.data;
    const bytes = encodeWav(job.channels, job.sampleRate, job.bitDepth);
    const crc = crc32Update(0, bytes);
    ctx.postMessage({ type: 'done', bytes, crc } satisfies ExportReply, [bytes.buffer as ArrayBuffer]);
  } catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) } satisfies ExportReply, []);
  }
};
