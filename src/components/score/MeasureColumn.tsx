import { useT } from '../../i18n';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeySignature, TimeSignature } from '../../types/score';
import { useEditor, type EventPos } from '../../store/projectStore';
import { renderColumn, type ColumnCursor, type ColumnHitMap, type SlurPiece, type TrackRenderInput } from './renderColumn';
import { COLUMN_TOP_PAD, TRACK_HEIGHT } from './layout';
import { sameHairpin } from '../../lib/dynamics';
import { columnRegistry } from './columnRegistry';
import { sameRepeatView, type BarRepeatView } from './drawRepeats';
import { PLAYER_ONLY } from '../../mobile/playerMode';
import { jumpToCursorBar } from '../layout/TransportControls';

interface Props {
  tracks: TrackRenderInput[];
  measureIndex: number;
  width: number;
  isRowStart: boolean;
  isRowEnd: boolean;
  showTimeSig: boolean;
  keySignature: KeySignature;
  timeSignature: TimeSignature;
  scale: number;
  cursor: ColumnCursor | null;
  lyricEventId: string | null;
  dynamicsBelow: boolean;
  repeat: BarRepeatView | null;
}

/**
 * Drag selection in progress. Columns are separate components, so the drag
 * lives here: the column that got the mouse down sets it, and every column the
 * pointer moves over extends it.
 */
let drag: { trackId: string; anchor: EventPos; focus: EventPos } | null = null;
if (typeof window !== 'undefined') window.addEventListener('mouseup', () => (drag = null));

/** Index of the event whose notehead is nearest to x, or -1 for an empty bar. */
function nearestEvent(centers: number[], x: number): number {
  let nearest = -1;
  let best = Infinity;
  centers.forEach((c, i) => {
    const d = Math.abs(c - x);
    if (d < best) {
      best = d;
      nearest = i;
    }
  });
  return nearest;
}

function MeasureColumnImpl(props: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const hitRef = useRef<ColumnHitMap | null>(null);
  const [lyricAnchor, setLyricAnchor] = useState<{ x: number; y: number } | null>(null);
  const { scale, tracks, measureIndex, cursor, lyricEventId } = props;
  const height = COLUMN_TOP_PAD + tracks.length * TRACK_HEIGHT;

  useLayoutEffect(() => {
    if (!hostRef.current) return;
    try {
      hitRef.current = renderColumn(hostRef.current, props);
    } catch (err) {
      console.error(`Render failed for measure ${measureIndex + 1}`, err);
    }
    setLyricAnchor(lyricEventId ? hitRef.current?.anchors.get(lyricEventId) ?? null : null);
    if (hitRef.current) {
      columnRegistry.set(measureIndex, {
        el: hostRef.current,
        marks: hitRef.current.marks,
        scale,
        noteBoxes: hitRef.current.noteBoxes,
      });
    }
    // props is compared field-by-field in the memo below; re-run whenever it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props]);

  useEffect(() => {
    const el = hostRef.current;
    return () => {
      if (columnRegistry.get(measureIndex)?.el === el) columnRegistry.delete(measureIndex);
    };
  }, [measureIndex]);

  // Keep the cursor visible when it moves into this column.
  const hasCursor = cursor !== null;
  useEffect(() => {
    if (hasCursor) hostRef.current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [hasCursor]);

  const locate = (ev: React.MouseEvent) => {
    const hit = hitRef.current;
    if (!hit) return null;
    const rect = ev.currentTarget.getBoundingClientRect();
    const x = (ev.clientX - rect.left) / scale;
    const y = (ev.clientY - rect.top) / scale;
    const ti = hit.tracks.findIndex((t) => y >= t.top && y < t.bottom);
    if (ti < 0) return null;
    const centers = hit.tracks[ti].centers;
    let nearest = -1;
    let best = Infinity;
    centers.forEach((c, i) => {
      const d = Math.abs(c - x);
      if (d < best) {
        best = d;
        nearest = i;
      }
    });
    const index = nearest >= 0 && best < 14 ? nearest + 1 : centers.filter((c) => c < x).length;
    return { trackId: tracks[ti].trackId, index };
  };

  const onMouseDown = (ev: React.MouseEvent) => {
    const loc = locate(ev);
    if (!loc) return;
    // Playback-only screen: a tap picks the voice and the bar to play from, nothing else.
    if (PLAYER_ONLY) {
      useEditor.getState().setCursor(loc.trackId, measureIndex, 0);
      return jumpToCursorBar();
    }
    useEditor.getState().setCursor(loc.trackId, measureIndex, loc.index);
    drag = null;
    const hit = hitRef.current;
    const ti = tracks.findIndex((t) => t.trackId === loc.trackId);
    if (ev.button !== 0 || !hit || ti < 0) return;
    const x = (ev.clientX - ev.currentTarget.getBoundingClientRect().left) / scale;
    const ei = nearestEvent(hit.tracks[ti].centers, x);
    if (ei >= 0) {
      const anchor = { measureIndex, index: ei };
      drag = { trackId: loc.trackId, anchor, focus: anchor };
    }
  };

  const onMouseMove = (ev: React.MouseEvent) => {
    const hit = hitRef.current;
    if (!drag || !hit || !(ev.buttons & 1)) return;
    const ti = tracks.findIndex((t) => t.trackId === drag!.trackId);
    if (ti < 0) return;
    const x = (ev.clientX - ev.currentTarget.getBoundingClientRect().left) / scale;
    const ei = nearestEvent(hit.tracks[ti].centers, x);
    if (ei < 0) return;
    if (drag.focus.measureIndex === measureIndex && drag.focus.index === ei) return;
    drag.focus = { measureIndex, index: ei };
    useEditor.getState().setSelection(drag.trackId, drag.anchor, drag.focus);
  };

  const onDoubleClick = (ev: React.MouseEvent) => {
    if (PLAYER_ONLY) return;
    const loc = locate(ev);
    if (!loc) return;
    const s = useEditor.getState();
    s.setCursor(loc.trackId, measureIndex, loc.index);
    s.beginLyric();
  };

  return (
    <div className="relative shrink-0" style={{ width: props.width * scale, height: height * scale, marginRight: -1 }}>
      <div
        ref={hostRef}
        className="score-column cursor-text select-none"
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onDoubleClick={onDoubleClick}
      />
      {lyricEventId && lyricAnchor && (
        <LyricInput key={lyricEventId} eventId={lyricEventId} x={lyricAnchor.x * scale} y={lyricAnchor.y * scale} />
      )}
    </div>
  );
}

function LyricInput({ eventId, x, y }: { eventId: string; x: number; y: number }) {
  const [value, setValue] = useState(() => findLyric(eventId));
  const tt = useT();
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const stillEditing = () => useEditor.getState().lyricEdit?.eventId === eventId;

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const s = useEditor.getState();
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      s.commitLyric(value, 0);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelLyric();
    } else if (e.key === 'Tab' || e.key === ' ') {
      e.preventDefault();
      s.commitLyric(value, e.shiftKey ? -1 : 1);
    } else if (e.key === '-') {
      e.preventDefault();
      s.commitLyric(`${value}-`, 1);
    }
  };

  return (
    <input
      ref={ref}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => stillEditing() && useEditor.getState().commitLyric(value, 0)}
      aria-label={tt('Lyric syllable')}
      className="absolute z-10 h-6 w-20 rounded border border-blue-500 bg-white px-1 text-center text-xs text-slate-900 shadow outline-none"
      style={{ left: x - 40, top: y - 16 }}
    />
  );
}

function findLyric(eventId: string): string {
  const { project } = useEditor.getState();
  for (const t of project.tracks)
    for (const m of t.measures) for (const e of m.events) if (e.id === eventId) return e.lyric ?? '';
  return '';
}

function sameTracks(a: TrackRenderInput[], b: TrackRenderInput[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.trackId !== y.trackId ||
      x.clef !== y.clef ||
      x.measure !== y.measure ||
      x.tieIn !== y.tieIn ||
      x.tieOut !== y.tieOut ||
      x.selected?.from !== y.selected?.from ||
      x.selected?.to !== y.selected?.to ||
      !sameSlurs(x.slurs, y.slurs) ||
      !sameHairpin(x.hairpin, y.hairpin) ||
      x.dynShift !== y.dynShift ||
      x.aboveShift !== y.aboveShift ||
      x.range?.low !== y.range?.low ||
      x.range?.high !== y.range?.high
    )
      return false;
  }
  return true;
}

function sameSlurs(a: SlurPiece[], b: SlurPiece[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((p, i) => {
    const q = b[i];
    return p.from === q.from && p.to === q.to && p.above === q.above && p.apex === q.apex;
  });
}

function sameCursor(a: ColumnCursor | null, b: ColumnCursor | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.trackIndex === b.trackIndex &&
    a.index === b.index &&
    a.pitch?.step === b.pitch?.step &&
    a.pitch?.octave === b.pitch?.octave &&
    a.pitch?.alter === b.pitch?.alter
  );
}

/** Column only re-renders VexFlow output when its own bar data, layout or cursor change. */
export const MeasureColumn = memo(
  MeasureColumnImpl,
  (a, b) =>
    a.measureIndex === b.measureIndex &&
    a.width === b.width &&
    a.isRowStart === b.isRowStart &&
    a.isRowEnd === b.isRowEnd &&
    a.showTimeSig === b.showTimeSig &&
    a.keySignature === b.keySignature &&
    a.timeSignature.beats === b.timeSignature.beats &&
    a.timeSignature.beatValue === b.timeSignature.beatValue &&
    a.scale === b.scale &&
    a.lyricEventId === b.lyricEventId &&
    a.dynamicsBelow === b.dynamicsBelow &&
    sameRepeatView(a.repeat, b.repeat) &&
    sameCursor(a.cursor, b.cursor) &&
    sameTracks(a.tracks, b.tracks),
);
