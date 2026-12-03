import {
  backspace,
  cellsInRow,
  clearCell,
  extendSelection,
  inputGrace,
  inputHalfStroke,
  inputStroke,
  insertBlankCells,
  moveCell,
  moveRow,
  moveTrack,
  removeCells,
  rowEdge,
  shadeCell,
  strokeKey,
  toggleAccent,
  typeBlankCell,
  useSamul,
} from './samulStore';

/**
 * Samulnori grid keys (score editor in samulnori mode). Returns true when the
 * key was used.
 *
 * Number keys keep the strokes easy to remember (letters spread over the
 * whole keyboard were hard to learn); the numeric keypad works too.
 *
 *   1 ... 9              stroke of the instrument, in palette order (whole cell)
 *   Shift+1 ... 9        the same stroke in half a cell: first half, then second half
 *                        (Shift+4 Shift+4 = gae-gae in one cell)
 *   Alt+1 ... 9          grace stroke before the stroke
 *   R                    roll (kkwaenggwari: garreureu...); Shift+R: half a cell
 *   0                    put an empty cell in here (the rest of the line moves back)
 *                        and move on; Shift+0: empty half a cell
 *   /                    half-cell mode on / off
 *   [ / ]                up / down triangle on the stroke
 *   -                    shade the cell (gungchae)
 *   Left / Right         previous / next cell (half cell in half mode); Ctrl: row
 *   Up / Down            previous / next instrument (also Alt+Up / Alt+Down, PageUp / PageDown); Ctrl+Up / Ctrl+Down: row
 *   Home / End           first / last cell of the row
 *   Shift+arrows         select a block of cells from the cursor (to copy); Shift+Ctrl+Left / Right:
 *                        a whole row at a time; Shift+Home / End: to the start / end of the row
 *   Backspace / Delete   clear the previous / current cell
 *   Insert               put an empty cell here, moving the rest of the line back
 *                        (as many as the dragged cells, on every dragged line)
 *   Ctrl+Delete          remove the cell (or dragged cells), moving the rest forward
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
  if (pad && !ctrl) return digitKey(e, pad[1]);
  if (e.shiftKey && !e.altKey && blockKey(e, ctrl)) return true;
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
      if (ctrl) removeCells();
      else clearCell(false);
      return true;
    case 'Insert':
      if (ctrl) return false;
      insertBlankCells();
      return true;
    default:
      break;
  }
  if (ctrl) return false;
  // Alt+number: grace stroke (the only Alt key here besides Alt+Up / Alt+Down).
  const digit = /^Digit([0-9])$/.exec(e.code);
  if (e.altKey) return digit ? digitKey(e, digit[1]) : false;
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
  if (e.code === 'KeyR') {
    const code = strokeKey('R');
    if (code === null) return false;
    if (firstPress(e)) write(e, code);
    return true;
  }
  // Use the physical key: Shift changes the character (Shift+1 is "!").
  if (!digit) return false;
  return digitKey(e, digit[1]);
}

/** Shift+arrow / Home / End: grows the selected block (false for other keys). */
function blockKey(e: KeyboardEvent, ctrl: boolean): boolean {
  const { cell } = useSamul.getState();
  const row = cellsInRow();
  switch (e.key) {
    case 'ArrowLeft':
      extendSelection(ctrl ? -row : -1, 0);
      return true;
    case 'ArrowRight':
      extendSelection(ctrl ? row : 1, 0);
      return true;
    case 'ArrowUp':
      extendSelection(0, -1);
      return true;
    case 'ArrowDown':
      extendSelection(0, 1);
      return true;
    case 'Home':
      extendSelection(-cell, 0);
      return true;
    case 'End':
      extendSelection(row - 1 - cell, 0);
      return true;
    default:
      return false;
  }
}

/** Plain: whole cell; Shift: half a cell; Alt: grace stroke before the stroke. */
function write(e: KeyboardEvent, code: number) {
  if (e.altKey) inputGrace(code);
  else if (e.shiftKey) inputHalfStroke(code);
  else inputStroke(code);
}

/** 0: empty cell (Shift: empty half); 1-9: stroke of the instrument. */
function digitKey(e: KeyboardEvent, d: string): boolean {
  if (d === '0') {
    if (e.altKey) return false;
    if (firstPress(e)) {
      if (e.shiftKey) inputHalfStroke(null);
      else typeBlankCell();
    }
    return true;
  }
  const code = strokeKey(d);
  if (code === null) return false;
  if (firstPress(e)) write(e, code);
  return true;
}
