import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../../store/projectStore';
import { moveLyricCell, setLyricAtCursor, useSamul } from '../../samulnori/samulStore';
import { cellLyric, cellsPerRow, readRow } from '../../samulnori/grid';
import { useT } from '../../i18n';

/**
 * Lyric (chant) entry box under the cursor cell. Space or Tab writes the word
 * and moves to the next cell (Shift+Tab: previous), Enter writes and closes,
 * Escape closes without writing. Leaving the box writes the word; clicking
 * another score cell keeps the box open there (see `keepLyricBox`).
 */

let keep = false;
/** Called by a score cell click so the box moves to the clicked cell instead of closing. */
export function keepLyricBox() {
  keep = true;
}

export function LyricInput({ x, y, width, pos }: { x: number; y: number; width: number; /** Cursor cell id: the box is reused when it moves. */ pos: string }) {
  const t = useT();
  const ref = useRef<HTMLInputElement>(null);
  const current = useEditor((s) => {
    const track = s.project.tracks.find((tr) => tr.id === s.activeTrackId);
    const m = track?.measures[s.cursor.measureIndex];
    return m ? cellLyric(readRow(m, cellsPerRow(s.project.timeSignature))[useSamul.getState().cell]) : '';
  });
  const [text, setText] = useState(current);
  const done = useRef(false);

  // Same box for every cell (no remount, so moving on never blurs it): reload the text on a move.
  useEffect(() => {
    setText(current);
    done.current = false;
    ref.current?.focus();
    ref.current?.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos]);

  const write = (value: string) => {
    done.current = true;
    setLyricAtCursor(value);
  };
  const close = () => useSamul.getState().setLyricMode(false);

  return (
    <input
      ref={ref}
      value={text}
      aria-label={t('Lyric under this cell')}
      title={t('Space / Tab: next cell, Shift+Tab: previous, Enter: done, Esc: cancel')}
      onChange={(e) => {
        const v = e.target.value;
        // A space ends the word (also when the Korean IME was composing): write it and go on.
        // Pasted text with several words fills one cell per word.
        if (v.includes(' ')) {
          const words = v.split(' ');
          const last = words.pop() ?? '';
          words.forEach((w, i) => {
            if (i > 0 && !w) return; // runs of spaces count once
            write(w);
            moveLyricCell(1);
          });
          if (last) write(last); // the word still being typed; the box reloads it in the new cell
          return;
        }
        setText(v);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Tab') {
          e.preventDefault();
          write(text);
          moveLyricCell(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          write(text);
          close();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          done.current = true;
          close();
        }
      }}
      onBlur={() => {
        if (!done.current) setLyricAtCursor(text);
        if (!keep) close();
        keep = false;
      }}
      className="absolute z-30 h-[18px] rounded-sm border border-blue-500 bg-white px-1 text-[12.5px] text-slate-900 shadow outline-none"
      style={{ left: x, top: y, width, fontFamily: "'Batang','Nanum Myeongjo',serif" }}
    />
  );
}
