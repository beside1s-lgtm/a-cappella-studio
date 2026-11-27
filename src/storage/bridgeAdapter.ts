import {
  emptyManifest,
  MANIFEST_FORMAT,
  MANIFEST_VERSION,
  StorageError,
  type FolderManifest,
  type FolderSnapshot,
  type PartUpload,
  type SharedFileRef,
  type StorageAdapter,
  type StorageErrorCode,
  type TransferProgress,
} from './types';

/**
 * Google Drive through a small Apps Script web app ("team connection").
 * One team member deploys the script (bridgeScript.ts) as a web app that runs
 * as that member; everyone else only needs its address and the folder id, no
 * Google sign-in. Requests are "simple" CORS requests (GET, or POST with a
 * text/plain body) so no preflight is needed. Files travel as base64 inside
 * JSON; XMLHttpRequest is used for upload and download progress.
 *
 * Protocol (all replies { ok: true, ... } or { ok: false, code, message }):
 *   GET  ?a=ping
 *   GET  ?a=manifest&folder=ID          -> { folderName, manifest | null }
 *   GET  ?a=file&folder=ID&id=FILE      -> { name, mimeType, data(base64) }
 *   POST { a: 'project', folder, text, title, projectId }    -> { manifest }
 *   POST { a: 'part', folder, slot, audio: {name, mimeType, data}, video? } -> { manifest }
 * Every request may carry key (team key) when the script sets one.
 */

/** Apps Script rejects request bodies above about 50 MB; base64 adds a third. */
export const BRIDGE_MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

const READ_TIMEOUT_MS = 60_000;
const WRITE_TIMEOUT_MS = 180_000;

type Reply = Record<string, unknown> & { ok?: boolean; code?: string; message?: string };

const KNOWN: StorageErrorCode[] = ['not_found', 'no_access', 'key', 'busy', 'too_large', 'format'];

function request(
  method: 'GET' | 'POST',
  url: string,
  body: string | null,
  opts: { timeout: number; onUp?: TransferProgress; onDown?: TransferProgress; expectBytes?: number; signal?: AbortSignal },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new StorageError('cancelled'));
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.timeout = opts.timeout;
    xhr.responseType = 'text';
    if (body !== null) xhr.setRequestHeader('Content-Type', 'text/plain;charset=utf-8');
    if (opts.onUp) xhr.upload.onprogress = (e) => e.lengthComputable && opts.onUp!(e.loaded / e.total);
    if (opts.onDown)
      xhr.onprogress = (e) => {
        const total = e.lengthComputable ? e.total : opts.expectBytes;
        if (total) opts.onDown!(Math.min(1, e.loaded / total));
      };
    const onAbort = () => xhr.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => opts.signal?.removeEventListener('abort', onAbort);
    xhr.onabort = () => (done(), reject(new StorageError('cancelled')));
    xhr.ontimeout = () => (done(), reject(new StorageError('network', 'timeout')));
    xhr.onerror = () => (done(), reject(new StorageError('network', 'request failed')));
    xhr.onload = () => {
      done();
      let reply: Reply;
      try {
        reply = JSON.parse(xhr.responseText) as Reply;
      } catch {
        // An HTML page: sign-in page, "script not found", or a server error.
        return reject(new StorageError(xhr.status >= 500 ? 'network' : 'bad_bridge', `HTTP ${xhr.status}`));
      }
      if (reply.ok === true) return resolve(reply);
      const code = KNOWN.includes(reply.code as StorageErrorCode) ? (reply.code as StorageErrorCode) : 'bad_bridge';
      reject(new StorageError(code, typeof reply.message === 'string' ? reply.message : ''));
    };
    xhr.send(body);
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(new StorageError('format', 'could not read recording'));
    r.readAsDataURL(blob);
  });
}

function base64ToBlob(data: string, mimeType: string): Blob {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates a manifest from the folder; unknown or damaged entries are dropped. */
export function sanitizeManifest(raw: unknown): FolderManifest {
  if (raw === null || raw === undefined) return emptyManifest();
  if (!isObj(raw) || raw.format !== MANIFEST_FORMAT) throw new StorageError('format', 'not a folder manifest');
  if (typeof raw.version === 'number' && raw.version > MANIFEST_VERSION) throw new StorageError('format', 'newer manifest');
  const ref = (v: unknown): SharedFileRef | undefined =>
    isObj(v) && typeof v.fileId === 'string' && v.fileId
      ? {
          fileId: v.fileId,
          name: typeof v.name === 'string' ? v.name : '',
          mimeType: typeof v.mimeType === 'string' ? v.mimeType : 'application/octet-stream',
          size: typeof v.size === 'number' ? v.size : 0,
        }
      : undefined;
  const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
  const slots: FolderManifest['slots'] = {};
  if (isObj(raw.slots)) {
    for (const [id, s] of Object.entries(raw.slots)) {
      if (!isObj(s)) continue;
      const audio = ref(s.audio);
      if (!audio) continue;
      const video = ref(s.video);
      slots[id] = {
        trackId: id,
        voiceName: str(s.voiceName),
        nickname: str(s.nickname).slice(0, 40),
        kind: video ? 'video' : 'audio',
        audio,
        video,
        durationSec: num(s.durationSec),
        startSongSec: num(s.startSongSec),
        latencyMs: num(s.latencyMs),
        offsetMs: num(s.offsetMs),
        revision: num(s.revision, 1),
        updatedAt: str(s.updatedAt),
      };
    }
  }
  const p = isObj(raw.project) ? raw.project : null;
  const pref = p ? ref(p) : undefined;
  return {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    updatedAt: str(raw.updatedAt),
    project:
      p && pref
        ? { ...pref, title: str(p.title), projectId: str(p.projectId), updatedAt: str(p.updatedAt) }
        : undefined,
    slots,
  };
}

export class BridgeAdapter implements StorageAdapter {
  readonly provider = 'bridge' as const;
  readonly canUpload = true;

  constructor(
    private readonly bridgeUrl: string,
    private readonly folderId: string,
    private readonly teamKey = '',
  ) {}

  private url(params: Record<string, string>): string {
    const q = new URLSearchParams({ ...params, folder: this.folderId });
    if (this.teamKey) q.set('key', this.teamKey);
    return `${this.bridgeUrl}?${q}`;
  }

  /** Checks that the address answers like our bridge (used before the first folder read). */
  static async ping(bridgeUrl: string, signal?: AbortSignal): Promise<void> {
    try {
      const r = await request('GET', `${bridgeUrl}?a=ping`, null, { timeout: READ_TIMEOUT_MS, signal });
      if (r.app !== 'acappella-studio-bridge') throw new StorageError('bad_bridge', 'unexpected reply');
    } catch (err) {
      // A CORS failure here usually means the web app is not open to "Anyone".
      if (err instanceof StorageError && err.code === 'network' && navigator.onLine) throw new StorageError('bad_bridge', err.message);
      throw err;
    }
  }

  async snapshot(signal?: AbortSignal): Promise<FolderSnapshot> {
    const r = await request('GET', this.url({ a: 'manifest' }), null, { timeout: READ_TIMEOUT_MS, signal });
    return { folderName: typeof r.folderName === 'string' ? r.folderName : '', manifest: sanitizeManifest(r.manifest) };
  }

  async readFile(ref: SharedFileRef, onProgress?: TransferProgress, signal?: AbortSignal): Promise<Blob> {
    const r = await request('GET', this.url({ a: 'file', id: ref.fileId }), null, {
      timeout: READ_TIMEOUT_MS * 3,
      onDown: onProgress,
      expectBytes: Math.ceil((ref.size * 4) / 3) + 200,
      signal,
    });
    if (typeof r.data !== 'string') throw new StorageError('format', 'file data missing');
    return base64ToBlob(r.data, typeof r.mimeType === 'string' && r.mimeType ? r.mimeType : ref.mimeType);
  }

  async writeProject(text: string, meta: { title: string; projectId: string }, onProgress?: TransferProgress) {
    const body = JSON.stringify({ a: 'project', folder: this.folderId, key: this.teamKey, text, ...meta });
    const r = await request('POST', this.bridgeUrl, body, { timeout: WRITE_TIMEOUT_MS, onUp: onProgress });
    return sanitizeManifest(r.manifest);
  }

  async uploadPart(part: PartUpload, onProgress?: TransferProgress) {
    const size = part.audio.blob.size + (part.video?.blob.size ?? 0);
    if (size > BRIDGE_MAX_UPLOAD_BYTES) throw new StorageError('too_large', String(size));
    const file = async (f: PartUpload['audio']) => ({ name: f.name, mimeType: f.mimeType, data: await blobToBase64(f.blob) });
    const body = JSON.stringify({
      a: 'part',
      folder: this.folderId,
      key: this.teamKey,
      slot: {
        trackId: part.trackId,
        voiceName: part.voiceName,
        nickname: part.nickname,
        durationSec: part.durationSec,
        startSongSec: part.startSongSec,
        latencyMs: part.latencyMs,
        offsetMs: part.offsetMs,
      },
      audio: await file(part.audio),
      video: part.video ? await file(part.video) : undefined,
    });
    const r = await request('POST', this.bridgeUrl, body, { timeout: WRITE_TIMEOUT_MS, onUp: onProgress });
    return sanitizeManifest(r.manifest);
  }
}
