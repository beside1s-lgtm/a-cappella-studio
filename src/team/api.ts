/**
 * Calls to the team connection (src/team/bridge.gs, Apps Script web app).
 * Requests are "simple" CORS requests (GET, or POST with a text/plain body),
 * so no preflight is needed and nobody but the leader signs in to Google.
 * Replies are { ok: true, ... } or { ok: false, code, message }.
 */

export type TeamErrorCode =
  | 'key'
  | 'auth'
  | 'pin'
  | 'locked'
  | 'name_taken'
  | 'exists'
  | 'no_team'
  | 'not_assigned'
  | 'not_found'
  | 'no_access'
  | 'busy'
  | 'too_large'
  | 'format'
  | 'bridge'
  | 'bad_bridge'
  | 'old_bridge'
  | 'network'
  | 'cancelled';

export class TeamError extends Error {
  constructor(
    readonly code: TeamErrorCode,
    readonly detail = '',
  ) {
    super(detail || code);
  }
}

const SERVER_CODES = new Set<string>([
  'key', 'auth', 'pin', 'locked', 'name_taken', 'exists', 'no_team', 'not_assigned', 'not_found', 'no_access', 'busy', 'too_large', 'format', 'bridge',
]);

/** Apps Script rejects request bodies above about 50 MB; base64 adds a third. */
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

export type Progress = (fraction: number) => void;
type Reply = Record<string, unknown>;

function send(
  method: 'GET' | 'POST',
  url: string,
  body: string | null,
  opts: { timeout: number; onDown?: Progress; signal?: AbortSignal },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new TeamError('cancelled'));
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.timeout = opts.timeout;
    xhr.responseType = 'text';
    if (body !== null) xhr.setRequestHeader('Content-Type', 'text/plain;charset=utf-8');
    // No xhr.upload listener: it turns the request into one that needs a CORS
    // preflight, which Apps Script does not answer (the POST then never leaves).
    if (opts.onDown) xhr.onprogress = (e) => e.lengthComputable && opts.onDown!(e.loaded / e.total);
    const onAbort = () => xhr.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => opts.signal?.removeEventListener('abort', onAbort);
    xhr.onabort = () => (done(), reject(new TeamError('cancelled')));
    xhr.ontimeout = () => (done(), reject(new TeamError('network', 'timeout')));
    xhr.onerror = () => (done(), reject(new TeamError('network', 'request failed')));
    xhr.onload = () => {
      done();
      let reply: Reply;
      try {
        reply = JSON.parse(xhr.responseText) as Reply;
      } catch {
        // An HTML page: Google sign-in, "script not found", or a server error.
        return reject(new TeamError(xhr.status >= 500 ? 'network' : 'bad_bridge', `HTTP ${xhr.status}`));
      }
      if (reply.ok === true) return resolve(reply);
      const code = typeof reply.code === 'string' && SERVER_CODES.has(reply.code) ? (reply.code as TeamErrorCode) : 'bridge';
      reject(new TeamError(code, typeof reply.message === 'string' ? reply.message : ''));
    };
    xhr.send(body);
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One action. Writes that meet a busy script (another member saving) are retried a few times. */
export async function call(
  bridgeUrl: string,
  body: Reply & { a: string },
  opts: { write?: boolean; timeout?: number; onDown?: Progress; signal?: AbortSignal } = {},
): Promise<Reply> {
  const timeout = opts.timeout ?? (opts.write ? 180_000 : 60_000);
  for (let attempt = 0; ; attempt++) {
    try {
      if (!opts.write) {
        // Small reads without a sign-in token go as GET; tokens never travel in an address.
        const flat = !('mt' in body) && !('lt' in body) && Object.values(body).every((v) => typeof v === 'string');
        if (flat) {
          const q = new URLSearchParams(body as Record<string, string>);
          if (q.toString().length < 1500) return await send('GET', `${bridgeUrl}?${q}`, null, { ...opts, timeout });
        }
      }
      return await send('POST', bridgeUrl, JSON.stringify(body), { ...opts, timeout });
    } catch (err) {
      if (err instanceof TeamError && err.code === 'busy' && attempt < 3) {
        await wait(1500 + Math.random() * 2500 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

/** Checks the address answers like the v2 connection script. */
export async function ping(bridgeUrl: string): Promise<void> {
  try {
    const r = await send('GET', `${bridgeUrl}?a=ping`, null, { timeout: 30_000 });
    if (r.app === 'acappella-studio-bridge') throw new TeamError('old_bridge');
    if (r.app !== 'sss-bridge') throw new TeamError('bad_bridge', 'unexpected reply');
  } catch (err) {
    // A CORS failure here usually means the web app is not open to "Anyone".
    if (err instanceof TeamError && err.code === 'network' && navigator.onLine) throw new TeamError('bad_bridge', err.detail);
    throw err;
  }
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(new TeamError('format', 'could not read recording'));
    r.readAsDataURL(blob);
  });
}

export function base64ToBlob(data: string, mimeType: string): Blob {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

export function errorCode(err: unknown): TeamErrorCode {
  return err instanceof TeamError ? err.code : 'network';
}
