import {
  backspace,
  clearCell,
  inputGrace,
  inputStroke,
  moveCell,
  moveRow,
  moveTrack,
  rowEdge,
  shadeCell,
  strokeKey,
  toggleAccent,
  useSamul,
} from './samulStore';

/**
 * Samulnori grid keys (score editor in samulnori mode). Returns true when the
 * key was used.
 *
 * Number keys keep the strokes easy to remember (letters spread over the
 * whole keyboard were hard to learn); the numeric keypad works too.
 *
 *   1 ... 9              stroke of the instrument, in palette order; Shift+number: grace stroke before it
 *   0                    leave the cell empty and move on
 *   /                    half-cell mode on / off
 *   [ / ]                up / down triangle on the stroke
 *   -                    shade the cell (gungchae)
 *   Left / Right         previous / next cell (half cell in half mode); Ctrl: row
 *   Up / Down            previous / next instrument (also Alt+Up / Alt+Down, PageUp / PageDown); Ctrl+Up / Ctrl+Down: row
 *   Home / End           first / last cell of the row
 *   Backspace / Delete   clear the previous / current cell
 *   L                    write lyrics (chant) under the cells
 */
/**
 * Writing keys held down (physical code). One press writes once: a second
 * keydown before the keyup is ignored. That covers key auto-repeat and the
 * IME case, where Chrome with a Korean IME on sends a keyCode 229 ("Process")
 * keydown and then the real keydown for the same key.
 */
const held = new Set<string>();

export function handleSamulKeyUp(e: KeyboardEvent) {
  held.delete(e.code);
}

export function clearSamulHeldKeys() {
  held.clear();
}

/** Writes once per physical press; false when this press already wrote. */
function firstPress(e: KeyboardEvent): boolean {
  if (e.repeat || held.has(e.code)) return false;
  held.add(e.code);
  return true;
}

export function handleSamulKey(e: KeyboardEvent): boolean {
  const ctrl = e.ctrlKey;
  // Numpad digits are strokes even with NumLock off (then e.key is End, ArrowDown, ...).
  const pad = /^Numpad([0-9])$/.exec(e.code);
  if (pad && !ctrl && !e.altKey) return digitKey(e, pad[1]);
  switch (e.key) {
    case 'ArrowLeft':
      if (ctrl) moveRow(-1);
      else moveCell(-1);
      return true;
    case 'ArrowRight':
      if (ctrl) moveRow(1);
      else moveCell(1);
      return true;
    case 'ArrowUp':
      if (ctrl) moveRow(-1);
      else moveTrack(-1);
      return true;
    case 'ArrowDown':
      if (ctrl) moveRow(1);
      else moveTrack(1);
      return true;
    case 'PageUp':
      moveTrack(-1);
      return true;
    case 'PageDown':
      moveTrack(1);
      return true;
    case 'Home':
      rowEdge(false);
      return true;
    case 'End':
      rowEdge(true);
      return true;
    case 'Backspace':
      backspace();
      return true;
    case 'Delete':
      clearCell(false);
      return true;
    default:
      break;
  }
  if (ctrl || e.altKey) return false;
  if (!e.shiftKey) {
    if (e.code === 'Slash' || e.code === 'NumpadDivide') {
      if (firstPress(e)) useSamul.getState().toggleHalfMode();
      return true;
    }
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
      if (firstPress(e)) shadeCell();
      return true;
    }
    // [ and ]: the up / down triangle (physical key, so it works with the Korean IME too).
    if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      if (firstPress(e)) toggleAccent(e.code === 'BracketLeft' ? 'up' : 'down');
      return true;
    }
  }
  if (e.code === 'KeyL' && !e.shiftKey) {
    useSamul.getState().setLyricMode(true);
    return true;
  }
  // Use the physical key: Shift changes the character (Shift+1 is "!").
  const m = /^Digit([0-9])$/.exec(e.code);
  if (!m) return false;
  return digitKey(e, m[1]);
}

/** 0: empty cell; 1-9: stroke of the instrument (Shift: grace stroke). */
function digitKey(e: KeyboardEvent, d: string): boolean {
  if (d === '0') {
    if (e.shiftKey) return false;
    if (firstPress(e)) clearCell(true);
    return true;
  }
  const code = strokeKey(d);
  if (code === null) return false;
  if (!firstPress(e)) return true;
  if (e.shiftKey) inputGrace(code);
  else inputStroke(code);
  return true;
}
