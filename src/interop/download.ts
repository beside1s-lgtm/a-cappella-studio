import type { ExportJob, ExportReply } from './exportWorker';

/** Hands a Blob to the browser as a download and revokes the URL right after. */
export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function safeName(text: string, fallback = 'untitled'): string {
  return text.trim().replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').slice(0, 80) || fallback;
}

/** Encodes PCM to WAV in a dedicated worker. Channel arrays are transferred. */
export function encodeWavInWorker(job: ExportJob): Promise<{ bytes: Uint8Array; crc: number }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./exportWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<ExportReply>) => {
      worker.terminate();
      if (ev.data.type === 'done') resolve({ bytes: ev.data.bytes, crc: ev.data.crc });
      else reject(new Error(ev.data.message));
    };
    worker.onerror = (ev) => {
      ev.preventDefault();
      worker.terminate();
      reject(new Error(ev.message || 'The export worker failed'));
    };
    worker.postMessage(job, job.channels.map((c) => c.buffer as ArrayBuffer));
  });
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}
