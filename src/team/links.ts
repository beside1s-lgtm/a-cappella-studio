/**
 * Links the team feature reads and writes:
 * - the connection address (Apps Script web app, .../exec)
 * - the team folder link the leader pastes (Drive folder)
 * - the invite link for members: <app>#join=SSS1-<code>
 *   (code = connection address + team folder id + join key, base64url JSON)
 */

const ID_RE = /^[A-Za-z0-9_-]{15,120}$/;
const INVITE_PREFIX = 'SSS1-';

export interface Invite {
  bridgeUrl: string;
  teamId: string;
  joinKey: string;
}

function b64urlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text: string): string {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function isBridgeUrl(text: string): boolean {
  try {
    const u = new URL(text.trim());
    return (
      // Personal accounts: /macros/s/<id>/exec; Workspace (school) accounts: /a/macros/<domain>/s/<id>/exec.
      (u.hostname === 'script.google.com' && /^(?:\/a\/macros\/[A-Za-z0-9.-]+|\/macros)\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/(?:exec|dev)$/.test(u.pathname)) ||
      // Test bridges served by the dev server (browser tests).
      (import.meta.env.DEV && /^(localhost|127\.0\.0\.1)$/.test(u.hostname) && u.pathname.includes('bridge'))
    );
  } catch {
    return false;
  }
}

/** Drops query and hash from a connection address. */
export function normalizeBridgeUrl(text: string): string {
  const u = new URL(text.trim());
  return `${u.origin}${u.pathname}`;
}

/** Drive folder link or bare folder id -> folder id; null when it is not one. */
export function folderIdFrom(input: string): string | null {
  const text = input.trim();
  if (ID_RE.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.hostname !== 'drive.google.com') return null;
  const m = /\/folders\/([A-Za-z0-9_-]+)/.exec(url.pathname);
  if (m && ID_RE.test(m[1])) return m[1];
  const id = url.searchParams.get('id');
  return id && ID_RE.test(id) && !/\/file\/d\//.test(url.pathname) ? id : null;
}

export function inviteCode(inv: Invite): string {
  return INVITE_PREFIX + b64urlEncode(JSON.stringify({ b: inv.bridgeUrl, t: inv.teamId, k: inv.joinKey }));
}

export function inviteLink(inv: Invite): string {
  return `${location.origin}${location.pathname}#join=${inviteCode(inv)}`;
}

/** Invite from a pasted link or code; null when it is not one. */
export function parseInvite(input: string): Invite | null {
  const text = input.trim();
  const m = /[#&]join=([^&\s]+)/.exec(text);
  const code = m ? decodeURIComponent(m[1]) : text;
  if (!code.startsWith(INVITE_PREFIX)) return null;
  try {
    const raw = JSON.parse(b64urlDecode(code.slice(INVITE_PREFIX.length))) as Record<string, unknown>;
    if (typeof raw.b !== 'string' || !isBridgeUrl(raw.b)) return null;
    if (typeof raw.t !== 'string' || !ID_RE.test(raw.t)) return null;
    if (typeof raw.k !== 'string' || !raw.k) return null;
    return { bridgeUrl: normalizeBridgeUrl(raw.b), teamId: raw.t, joinKey: raw.k.slice(0, 100) };
  } catch {
    return null;
  }
}

/** Invite in the page address (#join=...), if any. */
export function inviteFromLocation(): Invite | null {
  return /[#&]join=/.test(location.hash) ? parseInvite(location.hash) : null;
}

export function clearInviteFromLocation(): void {
  history.replaceState(null, '', location.pathname + location.search);
}
