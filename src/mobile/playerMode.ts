/**
 * Phones get a playback-only screen (landscape, full screen): the editor needs a
 * keyboard and room that a phone does not have. Decided once at start-up.
 *
 * Override per browser with `?view=player` or `?view=editor` (remembered),
 * and `?view=auto` to go back to the automatic choice.
 */

const KEY = 'acs.view';

function decide(): boolean {
  if (typeof window === 'undefined') return false;
  let stored: string | null = null;
  try {
    const q = new URLSearchParams(location.search).get('view');
    if (q === 'player' || q === 'editor') localStorage.setItem(KEY, q);
    else if (q === 'auto') localStorage.removeItem(KEY);
    stored = localStorage.getItem(KEY);
  } catch {
    /* storage blocked: automatic choice */
  }
  if (stored === 'player') return true;
  if (stored === 'editor') return false;
  // A phone: touch screen whose short side is under 600 CSS px (tablets keep the editor).
  const touch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  return touch && Math.min(screen.width, screen.height) < 600;
}

export const PLAYER_ONLY = decide();

type FsElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type FsDocument = Document & { webkitFullscreenElement?: Element | null };
type LockableOrientation = ScreenOrientation & { lock?: (o: 'landscape') => Promise<void> };

export function canFullscreen(): boolean {
  const el = document.documentElement as FsElement;
  return !!(el.requestFullscreen || el.webkitRequestFullscreen);
}

export function isFullscreen(): boolean {
  const d = document as FsDocument;
  return !!(d.fullscreenElement || d.webkitFullscreenElement);
}

/** Installed app opened from the home screen (no browser bars already). */
export function isStandalone(): boolean {
  return matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * Full screen, then lock to landscape. Must run inside a tap. Browsers that
 * cannot (iPhone Safari) simply stay as they are; the portrait notice covers them.
 */
export async function enterLandscapeFullscreen(): Promise<void> {
  const el = document.documentElement as FsElement;
  try {
    if (!isFullscreen()) {
      if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
      else await el.webkitRequestFullscreen?.();
    }
  } catch {
    /* refused: keep going without it */
  }
  try {
    await (screen.orientation as LockableOrientation | undefined)?.lock?.('landscape');
  } catch {
    /* lock needs full screen or is unsupported */
  }
}
