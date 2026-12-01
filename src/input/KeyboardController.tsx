import { useEffect } from 'react';
import { useEditor } from '../store/projectStore';
import { DURATION_KEYS } from '../lib/music';
import { openProjectFile, saveProjectFile } from '../store/fileActions';
import { restartPlayback, togglePause } from '../components/layout/TransportControls';
import { clearSamulHeldKeys, handleSamulKey, handleSamulKeyUp } from '../samulnori/keys';
import { copyCells, pasteCells, useSamul } from '../samulnori/samulStore';
import { t } from '../i18n';

/**
 * Global NWC-style keyboard input. It never subscribes to the store, so key
 * handling causes no React re-render by itself; only the resulting state change
 * re-renders the few measure columns it touches.
 *
 * Keys
 *   Up / Down            pitch by staff step (Ctrl: octave)
 *   Left / Right         move cursor (Ctrl: by bar)
 *   Alt+Up / Alt+Down    previous / next voice (also PageUp / PageDown)
 *   Home / End           start / end of bar
 *   1..6                 insert whole .. 32nd (note, or rest in rest mode)
 *   Alt+1..6             change duration of the current event
 *   R                    toggle rest mode
 *   # or +   b or -   n or =     sharp / flat / natural
 *   .                    cycle dots
 *   T or /               toggle tie to next note (or tie the dragged notes)
 *   S                    slur the dragged notes (again: remove that slur)
 *   L                    edit lyric
 *   Escape               clear the note selection
 *   Ctrl+C / Ctrl+V      copy the dragged notes / paste them at the cursor
 *   Backspace / Delete   delete before / after cursor
 *   Ctrl+Z / Ctrl+Y      undo / redo (also Ctrl+Shift+Z)
 *   Ctrl+S / Ctrl+O      save / open project file
 *   Space                pause / continue (works in every view)
 *   Enter                play from the cursor bar (works in every view)
 */
/** C / V by physical key, or by the character (also the Korean keys on C and V). */
function clipKey(e: KeyboardEvent): 'copy' | 'paste' | null {
  if (e.code === 'KeyC' || e.key === 'c' || e.key === 'C' || e.key === 'ㅊ') return 'copy';
  if (e.code === 'KeyV' || e.key === 'v' || e.key === 'V' || e.key === 'ㅍ') return 'paste';
  return null;
}

export function KeyboardController() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = !!target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      const s = useEditor.getState();

      // File shortcuts work everywhere (they would otherwise trigger browser save/open).
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyS') {
        e.preventDefault();
        saveProjectFile();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyO') {
        e.preventDefault();
        void openProjectFile();
        return;
      }
      // Text fields keep their native text undo.
      if (inField) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyZ' || e.code === 'KeyY')) {
        e.preventDefault();
        if (e.code === 'KeyY' || e.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (e.code === 'Space' && !e.ctrlKey && !e.altKey && !e.metaKey && !s.lyricEdit) {
        e.preventDefault();
        if (!e.repeat) togglePause();
        return;
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !s.lyricEdit) {
        e.preventDefault();
        if (!e.repeat) restartPlayback();
        return;
      }
      if (s.lyricEdit || s.view === 'grid') return;
      if (e.metaKey) return;

      // Copy / paste of the dragged notes or cells (an in-app clipboard).
      const clip = e.ctrlKey && !e.altKey && !e.shiftKey ? clipKey(e) : null;
      if (clip) {
        // Leave Ctrl+C alone when text on the page is selected (copying it as usual).
        if (clip === 'copy' && window.getSelection()?.toString()) return;
        e.preventDefault();
        if (s.project.mode === 'samulnori') {
          if (clip === 'paste') pasteCells();
          else if (!copyCells()) s.setStatus(t('Drag across the cells to copy first'));
        } else if (clip === 'paste') s.pasteClipboard();
        else s.copySelection();
        return;
      }

      if (s.project.mode === 'samulnori') {
        if (e.key === 'Escape' && useSamul.getState().sel) {
          useSamul.getState().setSel(null);
          e.preventDefault();
          return;
        }
        if (handleSamulKey(e)) e.preventDefault();
        return;
      }

      const ctrl = e.ctrlKey;
      let handled = true;

      // Alt+digit changes the duration of the current event (use code: Alt may alter key).
      const digit = /^Digit([1-6])$/.exec(e.code);
      if (e.altKey && digit) {
        s.changeCurrentDuration(DURATION_KEYS[digit[1]]);
        e.preventDefault();
        return;
      }

      switch (e.key) {
        case 'ArrowUp':
          if (e.altKey) s.cycleActiveTrack(-1);
          else if (ctrl) s.changeOctave(1);
          else s.changePitch(1);
          break;
        case 'ArrowDown':
          if (e.altKey) s.cycleActiveTrack(1);
          else if (ctrl) s.changeOctave(-1);
          else s.changePitch(-1);
          break;
        case 'PageUp':
          s.cycleActiveTrack(-1);
          break;
        case 'PageDown':
          s.cycleActiveTrack(1);
          break;
        case 'ArrowLeft':
          if (ctrl) s.moveMeasure(-1);
          else s.moveCursor(-1);
          break;
        case 'ArrowRight':
          if (ctrl) s.moveMeasure(1);
          else s.moveCursor(1);
          break;
        case 'Home':
          s.cursorHome();
          break;
        case 'End':
          s.cursorEnd();
          break;
        case 'Backspace':
          s.deleteBackward();
          break;
        case 'Delete':
          s.deleteForward();
          break;
        case 'Escape':
          if (s.selection) s.clearSelection();
          else handled = false;
          break;
        default:
          handled = false;
      }

      if (!handled && !ctrl && !e.altKey) {
        handled = true;
        // Normalise by physical key so Shift+3 means sharp on any layout / synthetic input.
        let k = e.key;
        if (e.shiftKey && e.code === 'Digit3') k = '#';
        else if (e.shiftKey && e.code === 'Equal') k = '+';
        else if (e.code === 'Period') k = '.';
        else if (e.code === 'Minus') k = '-';
        else if (e.code === 'Slash') k = '/';
        if (DURATION_KEYS[k] && e.shiftKey) k = '';
        if (DURATION_KEYS[k]) s.insertEvent(DURATION_KEYS[k]);
        else if (k === '#' || k === '+') s.setAccidental(1);
        else if (k === 'b' || k === '-') s.setAccidental(-1);
        else if (k === 'n' || k === '=') s.setAccidental(0);
        else if (k === '.') s.cycleDot();
        else if (k === 't' || k === 'T' || k === '/') s.toggleTie();
        else if (k === 's' || k === 'S') s.toggleSlur();
        else if (k === 'r' || k === 'R') s.toggleRestMode();
        else if (k === 'l' || k === 'L') s.beginLyric();
        else handled = false;
      }

      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    // Samulnori writes once per key press (see samulnori/keys.ts); keyup ends the press.
    window.addEventListener('keyup', handleSamulKeyUp);
    window.addEventListener('blur', clearSamulHeldKeys);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', handleSamulKeyUp);
      window.removeEventListener('blur', clearSamulHeldKeys);
    };
  }, []);

  return null;
}
