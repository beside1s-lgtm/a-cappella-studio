import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { VoiceTrack } from '../../types/score';
import { slurPiecesFor, tieInFor, tieOutFor } from './scoreGeometry';
import { orderedSelection, useEditor, type NoteSelection } from '../../store/projectStore';
import { MeasureColumn } from './MeasureColumn';
import { Playhead } from './Playhead';
import { measureMinWidth, type ColumnCursor, type TrackRenderInput } from './renderColumn';
import { columnBodyWidth, COLUMN_TOP_PAD, LABEL_GUTTER, layoutRows, STAVE_OFFSET, TRACK_HEIGHT } from './layout';

interface Props {
  /** Restrict to these track ids (part focus view); undefined shows all voices. */
  onlyTrackId?: string;
  scale: number;
}

function useContainerWidth(ref: React.RefObject<HTMLDivElement | null>) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** True once the element is within (or near) the scroll viewport. */
function useNearViewport(ref: React.RefObject<HTMLDivElement | null>, root: React.RefObject<HTMLDivElement | null>) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: root.current,
      rootMargin: '600px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, root]);
  return near;
}

/** Selected event range of one track inside one bar. */
function selectedIn(track: VoiceTrack, mi: number, sel: NoteSelection | null): { from: number; to: number } | null {
  if (!sel || sel.trackId !== track.id) return null;
  const [a, b] = orderedSelection(sel);
  if (mi < a.measureIndex || mi > b.measureIndex) return null;
  const len = track.measures[mi]?.events.length ?? 0;
  const from = mi === a.measureIndex ? a.index : 0;
  const to = mi === b.measureIndex ? b.index : len - 1;
  return to >= from ? { from, to } : null;
}

export function ScoreView({ onlyTrackId, scale }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const width = useContainerWidth(innerRef);

  const project = useEditor((s) => s.project);
  const { activeTrackId, cursor, cursorPitch, restMode, lyricEdit, selection } = useEditor(
    useShallow((s) => ({
      selection: s.selection,
      activeTrackId: s.activeTrackId,
      cursor: s.cursor,
      cursorPitch: s.cursorPitch,
      restMode: s.restMode,
      lyricEdit: s.lyricEdit,
    })),
  );

  const tracks = useMemo(
    () => (onlyTrackId ? project.tracks.filter((t) => t.id === onlyTrackId) : project.tracks),
    [project.tracks, onlyTrackId],
  );

  const bodyWidths = useMemo(() => {
    const out: number[] = [];
    for (let mi = 0; mi < project.measureCount; mi++) {
      out.push(columnBodyWidth(tracks.map((t) => measureMinWidth(t.measures[mi], t.clef, project.keySignature))));
    }
    return out;
  }, [tracks, project.measureCount, project.keySignature]);

  const available = Math.max(320, width - LABEL_GUTTER * scale - 8);
  const rows = useMemo(
    () => layoutRows(bodyWidths, project.keySignature, available, scale),
    [bodyWidths, project.keySignature, available, scale],
  );

  const activeIndex = tracks.findIndex((t) => t.id === activeTrackId);

  return (
    <div ref={scrollRef} className="h-full overflow-auto bg-[#FAF9F6]">
      <div ref={innerRef} className="relative mx-auto max-w-[1800px] px-4 py-6">
        <Playhead containerRef={innerRef} />
        {width > 0 &&
          rows.map((row, ri) => {
            const hasCursor = activeIndex >= 0 && row.measures.includes(cursor.measureIndex);
            return (
              <ScoreRow
                key={ri}
                root={scrollRef}
                forceRender={hasCursor}
                firstMeasure={row.measures[0]}
                lastMeasure={row.measures[row.measures.length - 1]}
                scale={scale}
                height={(COLUMN_TOP_PAD + tracks.length * TRACK_HEIGHT) * scale}
                labels={tracks.map((t) => t.name)}
                activeIndex={activeIndex}
              >
                {(visible) =>
                  visible &&
                  row.measures.map((mi, ci) => {
                    const inputs: TrackRenderInput[] = tracks.map((t) => ({
                      trackId: t.id,
                      clef: t.clef,
                      range: t.range,
                      measure: t.measures[mi],
                      tieIn: tieInFor(t, mi),
                      tieOut: tieOutFor(t, mi),
                      selected: selectedIn(t, mi, selection),
                      slurs: slurPiecesFor(t, mi),
                    }));
                    const colCursor: ColumnCursor | null =
                      activeIndex >= 0 && cursor.measureIndex === mi
                        ? { trackIndex: activeIndex, index: cursor.index, pitch: restMode ? null : cursorPitch }
                        : null;
                    const lyricEventId =
                      lyricEdit && lyricEdit.measureIndex === mi && tracks.some((t) => t.id === lyricEdit.trackId)
                        ? lyricEdit.eventId
                        : null;
                    return (
                      <MeasureColumn
                        key={mi}
                        tracks={inputs}
                        measureIndex={mi}
                        width={row.widths[ci]}
                        isRowStart={ci === 0}
                        isRowEnd={ci === row.measures.length - 1}
                        showTimeSig={mi === 0}
                        keySignature={project.keySignature}
                        timeSignature={project.timeSignature}
                        scale={scale}
                        cursor={colCursor}
                        lyricEventId={lyricEventId}
                      />
                    );
                  })
                }
              </ScoreRow>
            );
          })}
        <div className="h-24" />
      </div>
    </div>
  );
}

interface RowProps {
  root: React.RefObject<HTMLDivElement | null>;
  forceRender: boolean;
  firstMeasure: number;
  lastMeasure: number;
  scale: number;
  height: number;
  labels: string[];
  activeIndex: number;
  children: (visible: boolean) => React.ReactNode;
}

function ScoreRow({ root, forceRender, firstMeasure, lastMeasure, scale, height, labels, activeIndex, children }: RowProps) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearViewport(ref, root);
  const visible = near || forceRender;
  return (
    <div
      ref={ref}
      className="mb-6 flex"
      style={{ minHeight: height }}
      data-first-measure={firstMeasure}
      data-last-measure={lastMeasure}
    >
      <div className="shrink-0" style={{ width: LABEL_GUTTER * scale }}>
        {labels.map((name, i) => (
          <div
            key={i}
            className={`flex items-center justify-end pr-3 text-right text-xs font-medium ${
              i === activeIndex ? 'text-blue-600' : 'text-slate-600'
            }`}
            style={{
              position: 'relative',
              top: COLUMN_TOP_PAD * scale,
              height: TRACK_HEIGHT * scale,
              lineHeight: 1.1,
              alignItems: 'flex-start',
              paddingTop: (STAVE_OFFSET + 13) * scale,
            }}
          >
            {name}
          </div>
        ))}
      </div>
      <div className="flex">{children(visible)}</div>
    </div>
  );
}
