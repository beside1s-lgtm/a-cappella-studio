import type { WorkerJob, WorkerReply, WorkerResult } from './protocol';

export class JobCancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

export interface JobHandle<K extends WorkerResult['kind']> {
  promise: Promise<Extract<WorkerResult, { kind: K }>>;
  cancel: () => void;
}

/**
 * Runs one job in a fresh worker. Large PCM arrays are transferred, not
 * copied, so pass a copy if the caller still needs the samples.
 */
export function runJob<J extends WorkerJob>(
  job: J,
  onProgress?: (stage: string, value: number) => void,
): JobHandle<J['kind']> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let settle: ((err: Error | null, value?: WorkerResult) => void) | null = null;
  const promise = new Promise<Extract<WorkerResult, { kind: J['kind'] }>>((resolve, reject) => {
    settle = (err, value) => {
      settle = null;
      worker.terminate();
      if (err) reject(err);
      else resolve(value as Extract<WorkerResult, { kind: J['kind'] }>);
    };
  });
  worker.onmessage = (ev: MessageEvent<WorkerReply>) => {
    const msg = ev.data;
    if (msg.type === 'progress') onProgress?.(msg.stage, msg.value);
    else if (msg.type === 'done') settle?.(null, msg.result);
    else settle?.(new Error(msg.message));
  };
  worker.onerror = (ev) => {
    ev.preventDefault();
    settle?.(new Error(ev.message || 'The analysis worker failed'));
  };
  const transfer: Transferable[] = 'pcm' in job ? [job.pcm.buffer as ArrayBuffer] : [];
  if ('right' in job && job.right) transfer.push(job.right.buffer as ArrayBuffer);
  worker.postMessage(job, transfer);
  return { promise, cancel: () => settle?.(new JobCancelled()) };
}

/** Mono mix of an AudioBuffer (new array, safe to transfer). */
export function monoOf(buf: AudioBuffer): Float32Array {
  const out = new Float32Array(buf.length);
  const n = buf.numberOfChannels;
  for (let c = 0; c < n; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / n;
  }
  return out;
}
