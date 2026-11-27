import { StorageError } from './types';

/**
 * Turns whatever the user pasted into a folder id and, when present, a team
 * connection address. Accepted:
 * - Drive folder links (drive/folders/ID, drive/u/0/folders/ID, open?id=ID, folderview?id=ID)
 * - a bare folder id ("folder key")
 * - an invite code made by inviteCode() (connection address + folder id in one)
 * - an app link carrying #team=<invite code>
 * - the connection address itself (script.google.com/macros/s/.../exec)
 */

export interface ParsedFolderInput {
  folderId?: string;
  bridgeUrl?: string;
  teamKey?: string;
}

const ID_RE = /^[A-Za-z0-9_-]{15,120}$/;
const INVITE_PREFIX = 'ACS1-';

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
      (u.hostname === 'script.google.com' && /\/macros\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/(?:exec|dev)$/.test(u.pathname)) ||
      // Test bridges served by the dev server (used by the browser tests).
      (import.meta.env.DEV && /^(localhost|127\.0\.0\.1)$/.test(u.hostname) && u.pathname.includes('bridge'))
    );
  } catch {
    return false;
  }
}

/** Normalises a connection address: drops query and hash. */
export function normalizeBridgeUrl(text: string): string {
  const u = new URL(text.trim());
  return `${u.origin}${u.pathname}`;
}

export function inviteCode(folderId: string, bridgeUrl?: string, teamKey?: string): string {
  const payload: Record<string, string> = { f: folderId };
  if (bridgeUrl) payload.b = bridgeUrl;
  if (teamKey) payload.k = teamKey;
  return INVITE_PREFIX + b64urlEncode(JSON.stringify(payload));
}

function parseInvite(code: string): ParsedFolderInput {
  try {
    const raw = JSON.parse(b64urlDecode(code.slice(INVITE_PREFIX.length))) as Record<string, unknown>;
    const folderId = typeof raw.f === 'string' && ID_RE.test(raw.f) ? raw.f : undefined;
    const bridgeUrl = typeof raw.b === 'string' && isBridgeUrl(raw.b) ? normalizeBridgeUrl(raw.b) : undefined;
    const teamKey = typeof raw.k === 'string' ? raw.k.slice(0, 200) : undefined;
    if (!folderId) throw new Error('no folder');
    return { folderId, bridgeUrl, teamKey };
  } catch {
    throw new StorageError('bad_link', 'invite code damaged');
  }
}

export function parseFolderInput(input: string): ParsedFolderInput {
  const text = input.trim();
  if (!text) throw new StorageError('bad_link', 'empty');
  if (text.startsWith(INVITE_PREFIX)) return parseInvite(text);
  if (ID_RE.test(text)) return { folderId: text };

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new StorageError('bad_link', 'not a link or key');
  }
  const team = /[#&]team=([^&]+)/.exec(url.hash);
  if (team) return parseInvite(decodeURIComponent(team[1]));
  if (isBridgeUrl(text)) return { bridgeUrl: normalizeBridgeUrl(text) };

  const host = url.hostname;
  if (host === 'drive.google.com') {
    const m = /\/folders\/([A-Za-z0-9_-]+)/.exec(url.pathname);
    if (m && ID_RE.test(m[1])) return { folderId: m[1] };
    if (/\/file\/d\//.test(url.pathname)) throw new StorageError('not_folder', 'file link');
    const id = url.searchParams.get('id');
    if (id && ID_RE.test(id)) return { folderId: id };
  }
  if (host === 'docs.google.com') throw new StorageError('not_folder', 'document link');
  throw new StorageError('bad_link', 'unknown link');
}

/** App link that opens the team folder dialog with the invite filled in. */
export function inviteLink(code: string): string {
  return `${location.origin}${location.pathname}#team=${code}`;
}

/** Invite code found in the page address, if any. */
export function inviteFromLocation(): string | null {
  const m = /[#&]team=([^&]+)/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : null;
}
