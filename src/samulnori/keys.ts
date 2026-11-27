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
 *   Up / Down            accent up / down on the stroke
 *   -                    shade the cell (gungchae)
 *   Left / Right         previous / next cell (half cell in half mode); Ctrl: row
 *   Alt+Up / Alt+Down    previous / next instrument (also PageUp / PageDown); Ctrl+Up / Ctrl+Down: row
 *   Home / End           first / last cell of the row
 *   Backspace / Delete   clear the previous / current cell
 *   L                    write lyrics (chant) under the cells
 */
export function handleSamulKey(e: KeyboardEvent): boolean {
  const ctrl = e.ctrlKey;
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
      else if (e.altKey) moveTrack(-1);
      else toggleAccent('up');
      return true;
    case 'ArrowDown':
      if (ctrl) moveRow(1);
      else if (e.altKey) moveTrack(1);
      else toggleAccent('down');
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
      useSamul.getState().toggleHalfMode();
      return true;
    }
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
      shadeCell();
      return true;
    }
  }
  if (e.code === 'KeyL' && !e.shiftKey) {
    useSamul.getState().setLyricMode(true);
    return true;
  }
  // Use the physical key: Shift changes the character (Shift+1 is "!").
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
  if (!m) return false;
  if (m[1] === '0') {
    if (e.shiftKey) return false;
    clearCell(true);
    return true;
  }
  const code = strokeKey(m[1]);
  if (code === null) return false;
  if (e.shiftKey) inputGrace(code);
  else inputStroke(code);
  return true;
}
