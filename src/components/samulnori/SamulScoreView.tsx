import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StrokePopup } from './StrokePopup';
import { keepLyricBox, LyricInput } from './LyricInput';
import { useMixer } from '../../store/mixerStore';
import { engine } from '../../audio/engine';
import { getAudioContext } from '../../audio/context';
import { warmSamulSounds } from '../../audio/samulVoice';
import { CELL } from '../../samulnori/grid';
import { useEditor } from '../../store/projectStore';
import { useSamul } from '../../samulnori/samulStore';
import { hitCell, LYRIC_H, makeGeo, passageRanges, rowOriginX, rowSvg, sectionH, sectionSvg, type Block, type Geo } from '../../samulnori/render';
import type { VoiceTrack } from '../../types/score';
import { PLAYER_ONLY } from '../../mobile/playerMode';
import { MIX_BUTTONS_W, PlayerPartLabel } from '../player/PartMixButtons';
import { jumpToCursorBar } from '../layout/TransportControls';
import { LiveTestFeedback, type LiveGeometry } from '../score/LiveTestFeedback';
import { useLiveTest } from '../../store/liveTestStore';

/**
 * Samulnori grid score editor: every instrument on one long line (no wrapping),
 * cells at a fixed comfortable width, scrolled sideways. Instrument names stay
 * pinned at the left. The printed score flows the same rows onto A4 pages
 * (samulnori/printSamul.ts). Click a cell to put the cursor there; typing is
 * handled by samulnori/keys.ts.
 */

const CELL_W = 40;
// Phone screen: wider pinned names to hold the Solo / Mute buttons.
const NAME_W = 76 + (PLAYER_ONLY ? MIX_BUTTONS_W + 4 : 0);
const ABOVE = 16; // room for badges and accents, the same for every bar so a line stays straight
const LINE_GAP = 10;
const NUM_H = 16;
/** Left padding of the line area (`pl-2`): lines start at LINE_PAD + NAME_W. */
const LINE_PAD = 8;

/**
 * Geometry of one bar on the continuous line: no end cap, and only the first
 * bar keeps the lead space (for a grace stroke before the very first cell).
 * Grace strokes of later bars reach back over the previous bar's end.
 */
function barGeo(geo: Geo, mi: number): Geo {
  const lead = mi === 0 ? geo.lead : 0;
  return { ...geo, lead, capW: 0, width: lead + geo.cells * geo.cellW };
}

const BarView = memo(function BarView({
  html,
  width,
  height,
  geo,
  trackId,
  mi,
  onPick,
}: {
  html: string;
  width: number;
  height: number;
  geo: Geo;
  trackId: string;
  mi: number;
  /** Opens the stroke picker at the clicked cell (`same`: the cursor was already there). */
  onPick: (same: boolean) => void;
}) {
  const onMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    // An open lyric box follows the click instead of closing.
    if (useSamul.getState().lyricMode) keepLyricBox();
    // Leave any toolbar text field so the keys go to the score again.
    (document.activeElement as HTMLElement | null)?.blur?.();
    const rect = e.currentTarget.getBoundingClientRect();
    const hit = hitCell(geo, 0, e.clientX - rect.left);
    if (!hit) return;
    const ui = useSamul.getState();
    const ed = useEditor.getState();
    const part = ui.halfMode ? hit.half : 0;
    const same = ed.activeTrackId === trackId && ed.cursor.measureIndex === mi && ui.cell === hit.cell && ui.part === part;
    ui.place(trackId, mi, hit.cell, part);
    if (PLAYER_ONLY) jumpToCursorBar();
    onPick(same);
  };
  return (
    <div
      data-samul-bar=""
      className="shrink-0 cursor-pointer [&_svg]:overflow-visible"
      style={{ width, height }}
      onMouseDown={onMouseDown}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

const RUNNING = new Set(['countIn', 'playing', 'recording']);

/**
 * Playback line over the instrument lines, moved in the DOM from a
 * requestAnimationFrame loop on the engine clock (no React re-render). When
 * the playing bar leaves the view, the view scrolls so the bar starts at the
 * left edge, next to the pinned names.
 */
function SamulPlayhead({
  scrollRef,
  xOf,
  top,
  height,
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /** Line x (inside the line area) of a playback position, or null outside the score. */
  xOf: { current: (mi: number, tick: number) => number | null };
  top: number;
  height: number;
}) {
  const running = useMixer((s) => RUNNING.has(s.transport) || (s.transport === 'stopped' && s.pausedSec !== null));
  const recording = useMixer((s) => s.transport === 'recording' || s.transport === 'countIn');
  // The live test draws its own playhead laser; this line then only drives the auto-scroll.
  const testing = useLiveTest((s) => s.phase !== 'IDLE' && s.phase !== 'MIC_CHECK');
  const lineRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!running) return;
    let raf = 0;
    let lastMeasure = -1;
    const step = () => {
      const line = lineRef.current;
      const view = scrollRef.current;
      const pos = engine.getPlayhead();
      const x = pos ? xOf.current(pos.measureIndex, pos.tick) : null;
      if (line && view && pos && x !== null) {
        line.style.transform = `translateX(${NAME_W + x}px)`;
        line.style.display = 'block';
        if (pos.measureIndex !== lastMeasure) {
          lastMeasure = pos.measureIndex;
          const barX = xOf.current(pos.measureIndex, 0) ?? x;
          const visible = view.clientWidth - NAME_W - 24;
          if (barX < view.scrollLeft || barX + 40 > view.scrollLeft + visible) {
            view.scrollTo({ left: barX, behavior: 'smooth' });
          }
        }
      } else if (line) {
        line.style.display = 'none';
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      if (lineRef.current) lineRef.current.style.display = 'none';
    };
  }, [running, scrollRef, xOf]);

  return (
    <div
      ref={lineRef}
      aria-hidden="true"
      className={`pointer-events-none absolute left-2 z-[5] w-0.5 ${recording ? 'bg-red-500' : 'bg-emerald-500'}`}
      style={{ display: 'none', top, height, willChange: 'transform', opacity: testing ? 0 : 1 }}
    />
  );
}

export const SamulScoreView = memo(function SamulScoreView({ onlyTrackId, readOnly }: { onlyTrackId?: string; readOnly?: boolean } = {}) {
  const fullProject = useEditor((s) => s.project);
  // Phone solo: only the selected instrument's line.
  const project = useMemo(
    () => (onlyTrackId ? { ...fullProject, tracks: fullProject.tracks.filter((t) => t.id === onlyTrackId) } : fullProject),
    [fullProject, onlyTrackId],
  );
  const allIds = useMemo(() => fullProject.tracks.map((t) => t.id), [fullProject.tracks]);
  const activeTrackId = useEditor((s) => s.activeTrackId);
  const mi = useEditor((s) => s.cursor.measureIndex);
  const cell = useSamul((s) => s.cell);
  const part = useSamul((s) => s.part);
  const cursorRef = useRef<HTMLDivElement>(null);
  // Build the instrument sounds ahead of the first play.
  useEffect(() => warmSamulSounds(getAudioContext().sampleRate), []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const [picker, setPicker] = useState(false);
  // A second click on the same cell closes the picker; a click on another cell moves it there.
  const openPicker = useCallback(
    (same: boolean) => setPicker((open) => !readOnly && !PLAYER_ONLY && !useSamul.getState().lyricMode && !(open && same)),
    [readOnly],
  );
  const lyricMode = useSamul((s) => s.lyricMode);
  useEffect(() => {
    if (lyricMode) setPicker(false);
  }, [lyricMode]);
  const closePicker = useCallback(() => setPicker(false), []);

  const notation = useSamul((s) => s.notation);
  const geo = useMemo(() => makeGeo(project, 0, 'instrument', CELL_W, notation), [project, notation]);

  // Bar widths and x offsets along the line.
  const { geos, widths, xs, total } = useMemo(() => {
    const geos: Geo[] = [];
    const widths: number[] = [];
    const xs: number[] = [];
    let x = 0;
    for (let m = 0; m < project.measureCount; m++) {
      const g = barGeo(geo, m);
      geos.push(g);
      xs.push(x);
      widths.push(g.width);
      x += g.width;
    }
    return { geos, widths, xs, total: x };
  }, [project.measureCount, geo]);

  const passages = useMemo(() => passageRanges(project), [project]);
  const headH = Math.max(0, ...passages.map((p) => sectionH(p.section))) + NUM_H;
  const lineH = ABOVE + geo.rowH + 2;
  const trackIndex = project.tracks.findIndex((t) => t.id === activeTrackId);

  // A lyric strip under an instrument's line when it has lyrics (or the lyric box is open on it).
  const { lyrH, tops, linesH } = useMemo(() => {
    const lyrH = project.tracks.map((t, ti) =>
      t.measures.some((m) => m.events.some((e) => e.lyric)) || (lyricMode && ti === trackIndex) ? LYRIC_H : 0,
    );
    const tops: number[] = [];
    let y = 0;
    lyrH.forEach((l) => {
      tops.push(y);
      y += lineH + l + LINE_GAP;
    });
    return { lyrH, tops, linesH: y - LINE_GAP };
  }, [project.tracks, lyricMode, trackIndex, lineH]);

  const lines = useMemo(
    () =>
      project.tracks.map((t: VoiceTrack, ti) =>
        Array.from({ length: project.measureCount }, (_, m) => {
          const b: Extract<Block, { kind: 'row' }> = {
            kind: 'row',
            h: lineH + lyrH[ti],
            lyricH: lyrH[ti],
            track: t,
            mi: m,
            indent: 0,
            named: false,
            first: m === 0,
            above: ABOVE,
            line: true,
          };
          return rowSvg(project, geos[m], b);
        }),
      ),
    [project, geos, lineH, lyrH],
  );

  // Playback position to line x, kept in a ref so the playhead loop always sees the current layout.
  const xOf = useRef<(mi: number, tick: number) => number | null>(() => null);
  xOf.current = (m: number, tick: number) =>
    m < 0 || m >= xs.length ? null : xs[m] + geos[m].lead + Math.min(tick / CELL, geo.cells) * geo.cellW;

  // Live test layout: the stroke cells in the line area's coordinates, straight from the grid geometry.
  const liveGeometry: LiveGeometry = {
    pinnedLeft: LINE_PAD + NAME_W,
    playheadX: (m, tick) => {
      const x = xOf.current(m, tick);
      return x === null ? null : LINE_PAD + NAME_W + x;
    },
    playheadSpan: () => ({ top: headH, height: linesH }),
    noteRect: (trackId, m, tick, durTicks) => {
      const ti = project.tracks.findIndex((t) => t.id === trackId);
      const x = xOf.current(m, tick);
      if (ti < 0 || x === null) return null;
      const w = Math.max(geo.cellW / 2, Math.min(geo.cellW, (durTicks / CELL) * geo.cellW));
      return { x: LINE_PAD + NAME_W + x, y: headH + tops[ti] + ABOVE, w, h: geo.rowH };
    },
    barRect: (m) =>
      m < 0 || m >= xs.length
        ? null
        : { left: LINE_PAD + NAME_W + xs[m] + geos[m].lead, top: headH, width: geo.cells * geo.cellW, height: linesH },
  };

  const cursor =
    trackIndex >= 0 && mi < project.measureCount
      ? {
          x: NAME_W + xs[mi] + rowOriginX(geos[mi], 0) + cell * geo.cellW + (part === 2 ? geo.cellW / 2 : 0),
          y: headH + tops[trackIndex] + ABOVE,
          w: part === 0 ? geo.cellW : geo.cellW / 2,
        }
      : null;

  useEffect(() => {
    cursorRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTrackId, mi, cell, part]);

  return (
    <div ref={scrollRef} className="h-full overflow-auto bg-[#FAF9F6] text-slate-900" style={{ scrollPaddingLeft: NAME_W + 8 }}>
      <div className="sticky left-0 px-6 pt-4 pb-2 text-lg font-bold" style={{ width: 'max-content' }}>
        {project.title}
      </div>
      <div ref={linesRef} className="relative w-max pr-10 pb-24 pl-2">
        <LiveTestFeedback containerRef={linesRef} geometry={liveGeometry} />
        <SamulPlayhead
          scrollRef={scrollRef}
          xOf={xOf}
          top={headH}
          height={linesH}
        />
        {/* Passage headers and bar numbers above the lines. */}
        <div className="flex" style={{ height: headH }}>
          <div className="sticky left-0 z-10 shrink-0 bg-[#FAF9F6]" style={{ width: NAME_W }} />
          <div className="relative" style={{ width: total, height: headH }}>
            {passages.map((p) =>
              p.section ? (
                <div
                  key={`s${p.from}`}
                  className="absolute top-0 overflow-hidden"
                  style={{ left: xs[p.from] + geos[p.from].lead, width: Math.min(440, xs[p.to - 1] + widths[p.to - 1] - xs[p.from]) }}
                  dangerouslySetInnerHTML={{
                    __html: sectionSvg(
                      project,
                      // Tempo sign right after the title, not at the far end of a long passage.
                      { ...geo, width: 440 },
                      p.section,
                      p.from,
                    ),
                  }}
                />
              ) : null,
            )}
            {xs.map((x, m) => (
              <div
                key={m}
                className={`absolute text-[11px] ${m === mi ? 'font-bold text-blue-600' : 'text-slate-500'}`}
                style={{ left: x + geos[m].lead + 2, bottom: 0 }}
              >
                {m + 1}
              </div>
            ))}
          </div>
        </div>
        {project.tracks.map((t, ti) => (
          <div key={t.id} className="flex" style={{ height: lineH + lyrH[ti], marginBottom: LINE_GAP }}>
            <div
              className={`sticky left-0 z-10 flex shrink-0 items-end justify-end bg-[#FAF9F6] pr-2 text-sm font-medium ${
                ti === trackIndex ? 'text-blue-600' : 'text-slate-700'
              }`}
              style={{ width: NAME_W, paddingBottom: geo.rowH * 0.25 + lyrH[ti] }}
            >
              {PLAYER_ONLY ? (
                <PlayerPartLabel trackId={t.id} name={t.name} active={ti === trackIndex} trackIds={allIds} className="-mb-1 text-xs" />
              ) : (
                t.name
              )}
            </div>
            {lines[ti]?.map((html, m) => (
              <BarView key={m} html={html} width={widths[m]} height={lineH + lyrH[ti]} geo={geos[m]} trackId={t.id} mi={m} onPick={openPicker} />
            ))}
          </div>
        ))}
        {cursor && (
          <div
            ref={cursorRef}
            className="pointer-events-none absolute rounded-sm border-2 border-blue-600 bg-blue-500/15"
            style={{ left: cursor.x + 8 - 1, top: cursor.y - 1, width: cursor.w + 2, height: geo.rowH + 2 }}
          />
        )}
        {lyricMode && cursor && (
          <LyricInput
            pos={`${activeTrackId}-${mi}-${cell}`}
            x={NAME_W + xs[mi] + rowOriginX(geos[mi], 0) + cell * geo.cellW + 8}
            y={cursor.y + geo.rowH + 1}
            width={Math.max(64, geo.cellW * 2)}
          />
        )}
        {picker && cursor && (
          <StrokePopup x={cursor.x + 8 - 1} y={cursor.y + geo.rowH + 6} onClose={closePicker} />
        )}
      </div>
    </div>
  );
});
