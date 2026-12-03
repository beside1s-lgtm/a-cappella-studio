import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { VoiceTrack } from '../../types/score';
import { dynamicsShiftFor, slurPiecesFor, tieInFor, tieOutFor } from './scoreGeometry';
import { hairpinPieceFor } from '../../lib/dynamics';
import { orderedSelection, useEditor, type NoteSelection } from '../../store/projectStore';
import { useTools } from '../../store/toolsStore';
import { gradeTone } from '../tools/ScoringTool';
import { MeasureColumn } from './MeasureColumn';
import { Playhead } from './Playhead';
import { LiveTestFeedback } from './LiveTestFeedback';
import { barRepeatView, repeatExtraWidth } from './drawRepeats';
import { measureMinWidth, type ColumnCursor, type TrackRenderInput } from './renderColumn';
import { PLAYER_ONLY } from '../../mobile/playerMode';
import { MIX_BUTTONS_W, PlayerPartLabel } from '../player/PartMixButtons';
import { columnBodyWidth, COLUMN_TOP_PAD, LABEL_GUTTER, layoutLine, STAVE_OFFSET, TRACK_HEIGHT } from './layout';

interface Props {
  /** Restrict to these track ids (part focus view); undefined shows all voices. */
  onlyTrackId?: string;
  scale: number;
}

/** True once the element is within (or near) the scroll viewport. */
function useNearViewport(ref: React.RefObject<HTMLDivElement | null>, root: React.RefObject<HTMLDivElement | null>) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: root.current,
      rootMargin: '600px 1200px',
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

/**
 * Staff score editor: all voices on one long line, every bar at its natural
 * width, scrolling sideways (and down when there are many voices). Bars are
 * drawn only near the visible area. Voice names stay pinned at the left.
 * The printed score breaks lines for A4 itself (print/printLayout.ts).
 */
export function ScoreView({ onlyTrackId, scale }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);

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

  const scores = useTools((s) => (s.showScoreOnStaff ? s.scores : null));

  const tracks = useMemo(
    () => (onlyTrackId ? project.tracks.filter((t) => t.id === onlyTrackId) : project.tracks),
    [project.tracks, onlyTrackId],
  );

  const repeatViews = useMemo(
    () => Array.from({ length: project.measureCount }, (_, mi) => barRepeatView(project, mi)),
    // Only the marks and the bar count matter; the views are compared by value in the columns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project.repeats, project.rehearsal, project.measureCount, project.mode],
  );

  const bodyWidths = useMemo(() => {
    const out: number[] = [];
    for (let mi = 0; mi < project.measureCount; mi++) {
      const body = columnBodyWidth(tracks.map((t) => measureMinWidth(t.measures[mi], t.clef, project.keySignature)));
      out.push(Math.ceil(body + repeatExtraWidth(repeatViews[mi], body, 13)));
    }
    return out;
  }, [tracks, project.measureCount, project.keySignature, repeatViews]);

  const line = useMemo(() => layoutLine(bodyWidths, project.keySignature), [bodyWidths, project.keySignature]);

  const activeIndex = tracks.findIndex((t) => t.id === activeTrackId);
  // Phone screen: the pinned names get room for whole names plus Solo / Mute buttons.
  const gutter = PLAYER_ONLY ? Math.max(LABEL_GUTTER * scale, 52) + MIX_BUTTONS_W + 8 : LABEL_GUTTER * scale;
  const allIds = useMemo(() => project.tracks.map((t) => t.id), [project.tracks]);
  const height = (COLUMN_TOP_PAD + tracks.length * TRACK_HEIGHT) * scale;
  const last = line.measures.length - 1;

  return (
    <div
      ref={scrollRef}
      className="h-full overflow-auto bg-[#FAF9F6]"
      // Keeps bars scrolled into view clear of the pinned voice names.
      style={{ scrollPaddingLeft: gutter + 8, scrollPaddingRight: 24 }}
    >
      <div ref={innerRef} className="relative w-max min-w-full py-6 pr-6">
        <Playhead containerRef={innerRef} pinnedLeft={gutter} />
        <LiveTestFeedback containerRef={innerRef} pinnedLeft={gutter} />
        <div className="flex" style={{ minHeight: height }}>
          <div className="sticky left-0 z-20 shrink-0 bg-[#FAF9F6]" style={{ width: gutter }}>
            {PLAYER_ONLY && tracks.map((t, i) => (
              <div
                key={t.id}
                className="flex items-center pr-1.5 pl-1 text-[11px] font-medium"
                style={{
                  position: 'relative',
                  top: COLUMN_TOP_PAD * scale,
                  height: TRACK_HEIGHT * scale,
                  alignItems: 'flex-start',
                  // Buttons centred on the five stave lines (40 units tall).
                  paddingTop: Math.max(0, (STAVE_OFFSET + 20) * scale - 11),
                }}
              >
                <PlayerPartLabel trackId={t.id} name={t.name} active={i === activeIndex} trackIds={allIds} />
              </div>
            ))}
            {!PLAYER_ONLY && tracks.map((t, i) => (
              <div
                key={t.id}
                className={`flex items-center justify-end text-right font-medium ${scale < 0.7 ? 'pr-1.5 text-[10px]' : 'pr-3 text-xs'} ${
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
                {t.name}
              </div>
            ))}
          </div>
          <div className="flex">
            {line.measures.map((mi, ci) => {
              const hasCursor = activeIndex >= 0 && cursor.measureIndex === mi;
              return (
                <ColumnSlot
                  key={mi}
                  root={scrollRef}
                  measureIndex={mi}
                  width={line.widths[ci] * scale}
                  height={height}
                  forceRender={hasCursor}
                  highlight={PLAYER_ONLY && cursor.measureIndex === mi}
                  grades={
                    scores
                      ? tracks.map((t) => {
                          const j = scores[t.id];
                          return j?.status === 'done' ? j.result.measures[mi] : undefined;
                        })
                      : undefined
                  }
                  scale={scale}
                >
                  {() => {
                    const inputs: TrackRenderInput[] = tracks.map((t) => ({
                      trackId: t.id,
                      clef: t.clef,
                      range: t.range,
                      measure: t.measures[mi],
                      tieIn: tieInFor(t, mi),
                      tieOut: tieOutFor(t, mi),
                      selected: selectedIn(t, mi, selection),
                      slurs: slurPiecesFor(t, mi),
                      hairpin: hairpinPieceFor(t, mi),
                      dynShift: dynamicsShiftFor(t, mi, project.mode === 'orchestra'),
                      aboveShift: dynamicsShiftFor(t, mi, false),
                    }));
                    const colCursor: ColumnCursor | null = hasCursor
                      ? { trackIndex: activeIndex, index: cursor.index, pitch: restMode || PLAYER_ONLY ? null : cursorPitch }
                      : null;
                    const lyricEventId =
                      lyricEdit && lyricEdit.measureIndex === mi && tracks.some((t) => t.id === lyricEdit.trackId)
                        ? lyricEdit.eventId
                        : null;
                    return (
                      <MeasureColumn
                        tracks={inputs}
                        measureIndex={mi}
                        width={line.widths[ci]}
                        isRowStart={ci === 0}
                        isRowEnd={ci === last}
                        showTimeSig={mi === 0}
                        keySignature={project.keySignature}
                        timeSignature={project.timeSignature}
                        scale={scale}
                        cursor={colCursor}
                        lyricEventId={lyricEventId}
                        dynamicsBelow={project.mode === 'orchestra'}
                        repeat={repeatViews[mi]}
                      />
                    );
                  }}
                </ColumnSlot>
              );
            })}
          </div>
        </div>
        <div className="h-24" />
      </div>
    </div>
  );
}

interface SlotProps {
  root: React.RefObject<HTMLDivElement | null>;
  measureIndex: number;
  width: number;
  height: number;
  forceRender: boolean;
  /** Phone screen: the bar playback starts from. */
  highlight?: boolean;
  /** Per displayed voice: the take's grade for this bar (0..1), if graded. */
  grades?: (number | undefined)[];
  scale: number;
  children: () => React.ReactNode;
}

const GRADE_TINT = { good: 'rgba(16,185,129,0.10)', fair: 'rgba(245,158,11,0.14)', poor: 'rgba(239,68,68,0.14)' } as const;
const GRADE_LINE = { good: 'rgb(16,185,129)', fair: 'rgb(245,158,11)', poor: 'rgb(239,68,68)' } as const;

/** Fixed-size place of one bar; the bar is drawn only while near the visible area. */
function ColumnSlot({ root, measureIndex, width, height, forceRender, highlight, grades, scale, children }: SlotProps) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearViewport(ref, root);
  const graded = grades?.some((g) => g !== undefined);
  return (
    <div
      ref={ref}
      data-measure={measureIndex}
      className={`relative shrink-0 ${highlight ? 'bg-blue-500/10' : ''}`}
      style={{ width, minHeight: height }}
    >
      {graded &&
        grades!.map((g, i) => {
          if (g === undefined) return null;
          const tone = gradeTone(g);
          return (
            <div
              key={i}
              aria-hidden
              data-grade={Math.round(g * 100)}
              className="pointer-events-none absolute inset-x-0"
              style={{
                top: (COLUMN_TOP_PAD + i * TRACK_HEIGHT) * scale,
                height: TRACK_HEIGHT * scale,
                background: GRADE_TINT[tone],
                borderTop: `3px solid ${GRADE_LINE[tone]}`,
              }}
            />
          );
        })}
      {(near || forceRender) && (graded ? <div className="relative">{children()}</div> : children())}
    </div>
  );
}
