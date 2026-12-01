import { useEffect, useRef } from 'react';
import { engine } from '../../audio/engine';
import { getAudioContext } from '../../audio/context';
import { createLivePitchDetector, type LivePitchDetector } from '../../audio/livePitch';
import { positionAt, type SongTimeline, type TimedNote } from '../../audio/timeline';
import { isSamulPreset } from '../../samulnori/strokes';
import { useLiveTest, type LiveGrade } from '../../store/liveTestStore';
import { useMixer } from '../../store/mixerStore';
import { useEditor } from '../../store/projectStore';
import { columnRegistry, xForTick } from './columnRegistry';

interface CachedBox {
  x: number;
  y: number;
  w: number;
  h: number;
  measureIndex: number;
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where things are on a score view, in the coordinate space of the container
 * passed to LiveTestFeedback. The staff view (VexFlow) works without one, from
 * the rendered columns; the samulnori grid supplies its own, computed from its
 * cell geometry (no DOM reads).
 */
export interface LiveGeometry {
  /** x of a play position, or null outside the score. */
  playheadX(mi: number, tick: number): number | null;
  /** Vertical span of the playhead laser. */
  playheadSpan(): { top: number; height: number } | null;
  /** Box of a note / stroke cell of a part. */
  noteRect(trackId: string, mi: number, tick: number, durTicks: number): { x: number; y: number; w: number; h: number } | null;
  /** Box of a whole bar (every part), for the missed-bar review. */
  barRect(mi: number): Rect | null;
  /** Width of the instrument names pinned at the left edge; effects are clipped out of it. */
  pinnedLeft: number;
}

interface NoteAccumulator {
  pitchSum: number;
  frames: number;
  onsetSec: number | null;
  wasSounding: boolean;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

interface Shockwave {
  active: boolean;
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: string;
}

interface FloatText {
  active: boolean;
  x: number;
  y: number;
  label: string;
  color: string;
  life: number;
  maxLife: number;
}

interface RibbonPoint {
  active: boolean;
  x: number;
  y: number;
  color: string;
  sec: number;
}

/** A judged stroke cell, kept coloured for the rest of the run (samulnori grid). */
interface CellMark {
  x: number;
  y: number;
  w: number;
  h: number;
  grade: LiveGrade;
}

/** A stroke that is judged on its own: its time and the onset window around it. */
interface RhythmTarget {
  index: number;
  start: number;
  pre: number;
  post: number;
}

interface RhythmCandidate {
  onset: number;
  db: number;
}

interface RhythmState {
  /** Notes array the targets were built from (a resume rebuilds the timeline). */
  notes: TimedNote[] | null;
  targets: RhythmTarget[];
  /** Grace and silent strokes: a hit near one is neither judged nor counted as extra. */
  quiet: number[];
  /** First target not yet past its window. */
  sweep: number;
  /** Attacks heard in a target's window, waiting for the pick (key: target position). */
  open: Map<number, RhythmCandidate[]>;
  /** Onset chosen for each judged target, so its tail (flam, rebound) is not an extra stroke. */
  chosen: Map<number, number>;
  /** Recent peaks of the player's own strokes (dB, normalised to full velocity). */
  peaks: number[];
}

const MAX_PARTICLES = 60;
const MAX_SHOCKWAVES = 12;
const MAX_TEXTS = 20;
const MAX_RIBBON = 90;

const GRADE_COLOR: Record<LiveGrade, string> = {
  perfect: '#10B981',
  great: '#22C55E',
  good: '#F59E0B',
  miss: '#F43F5E',
};

const GRADE_LABEL: Record<LiveGrade, string> = {
  perfect: 'PERFECT',
  great: 'GREAT',
  good: 'GOOD',
  miss: 'MISS',
};

interface Pools {
  particles: Particle[];
  shockwaves: Shockwave[];
  texts: FloatText[];
  ribbon: RibbonPoint[];
  ribbonHead: number;
}

function createPools(): Pools {
  return {
    particles: Array.from({ length: MAX_PARTICLES }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      maxLife: 0.45,
      size: 3,
      color: '#10B981',
    })),
    shockwaves: Array.from({ length: MAX_SHOCKWAVES }, () => ({
      active: false,
      x: 0,
      y: 0,
      radius: 4,
      maxRadius: 28,
      life: 0,
      maxLife: 0.35,
      color: '#10B981',
    })),
    texts: Array.from({ length: MAX_TEXTS }, () => ({
      active: false,
      x: 0,
      y: 0,
      label: '',
      color: '#10B981',
      life: 0,
      maxLife: 0.72,
    })),
    ribbon: Array.from({ length: MAX_RIBBON }, () => ({ active: false, x: 0, y: 0, color: '#10B981', sec: 0 })),
    ribbonHead: 0,
  };
}

function resetPools(p: Pools) {
  for (const a of p.particles) a.active = false;
  for (const a of p.shockwaves) a.active = false;
  for (const a of p.texts) a.active = false;
  for (const a of p.ribbon) a.active = false;
  p.ribbonHead = 0;
}

function freshRhythm(): RhythmState {
  return { notes: null, targets: [], quiet: [], sweep: 0, open: new Map(), chosen: new Map(), peaks: [] };
}

/** How long an attack waits for a louder one in the same window before it is judged. */
const RHYTHM_HOLD_SEC = 0.05;
/** Attacks are reported ~20 ms after they start (peak measurement); windows close this much later. */
const RHYTHM_SLACK_SEC = 0.06;
/** Attacks this far (dB) below the player's own strokes are someone else (a neighbour, voices). */
const RHYTHM_LEVEL_MARGIN_DB = 14;
/** Attacks within this of a chosen stroke or a grace/silent stroke are part of it. */
const RHYTHM_TAIL_SEC = 0.1;
const RHYTHM_PEAK_HISTORY = 8;

/** The player's stroke level: second loudest recent stroke (one freak peak does not set it). */
function playerLevel(peaks: number[]): number | null {
  if (peaks.length < 2) return null;
  const s = [...peaks].sort((a, b) => b - a);
  return s.length >= 3 ? s[1] : s[s.length - 1];
}

const velDb = (vel: number | undefined) => 20 * Math.log10(Math.max(0.05, vel ?? 1));

/** Seconds before a note's start in which its onset may be detected (never reaching back to the previous note). */
const PRE_WINDOW_SEC = 0.25;

/* Rhythm (samulnori) judgement: timing only. */
const RHYTHM_PERFECT_SEC = 0.05;
const RHYTHM_GREAT_SEC = 0.1;
const RHYTHM_GOOD_SEC = 0.16;

function rhythmGrade(errSec: number): LiveGrade {
  const a = Math.abs(errSec);
  return a <= RHYTHM_PERFECT_SEC ? 'perfect' : a <= RHYTHM_GREAT_SEC ? 'great' : a <= RHYTHM_GOOD_SEC ? 'good' : 'miss';
}

const RHYTHM_PCT: Record<LiveGrade, number> = { perfect: 100, great: 85, good: 60, miss: 0 };

/** Strokes judged on their own: sounding strokes, not grace notes or silent stops; windows split the gaps. */
function rhythmTargets(notes: TimedNote[]): RhythmTarget[] {
  const idx: number[] = [];
  notes.forEach((n, i) => {
    if (!n.grace && (n.vel ?? 1) > 0) idx.push(i);
  });
  return idx.map((i, k) => {
    const start = notes[i].start;
    const prev = k > 0 ? notes[idx[k - 1]].start : -Infinity;
    const next = k < idx.length - 1 ? notes[idx[k + 1]].start : Infinity;
    return {
      index: i,
      start,
      pre: Math.min(RHYTHM_GOOD_SEC, (start - prev) / 2),
      post: Math.min(RHYTHM_GOOD_SEC, (next - start) / 2),
    };
  });
}

const fold = (d: number) => d - 12 * Math.round(d / 12);
const pitchDiff = (sung: number, target: number) =>
  Math.abs(sung - target) <= 13.5 ? fold(sung - target) : sung - target;
const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * High-FPS Canvas VFX & real-time note evaluator for Performance Test Mode.
 * Renders nothing (null) in Normal Score Playback Mode.
 * Sung parts are judged on pitch and onset; samulnori parts on timing only
 * (attack detection matched to the stroke grid, rhythm-game style).
 */
export function LiveTestFeedback({
  containerRef,
  geometry,
  pinnedLeft = 0,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** Layout of a non-staff view (samulnori grid); the staff view leaves it out. */
  geometry?: LiveGeometry;
  /** Staff view: width of the pinned part names. */
  pinnedLeft?: number;
}) {
  const phase = useLiveTest((s) => s.phase);
  const trackId = useLiveTest((s) => s.trackId);
  const reviewMissed = useLiveTest((s) => s.reviewMissed);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const geometryRef = useRef<LiveGeometry | undefined>(geometry);
  geometryRef.current = geometry;
  const pinnedLeftRef = useRef(pinnedLeft);
  pinnedLeftRef.current = pinnedLeft;
  const cachedBoxesRef = useRef<Map<string, CachedBox>>(new Map());
  const cachedColsRef = useRef<Map<number, Rect>>(new Map());
  const detectorRef = useRef<LivePitchDetector | null>(null);
  /** Stream the current detector listens to (a restart opens a new microphone stream). */
  const detectorStreamRef = useRef<MediaStream | null>(null);
  /** VFX pools live across phase changes so a re-run of the draw effect never drops callouts in flight. */
  const poolsRef = useRef<Pools | null>(null);
  if (!poolsRef.current) poolsRef.current = createPools();
  const judgedRef = useRef<Set<number>>(new Set());
  const accRef = useRef<Map<number, NoteAccumulator>>(new Map());
  const rhythmRef = useRef<RhythmState>(freshRhythm());
  const marksRef = useRef<CellMark[]>([]);
  const lastPlayheadXRef = useRef<number | null>(null);
  const lastTargetYRef = useRef<number>(120);
  /** Level of the previous analysed frame, kept across effect re-runs so a phase change is not read as an attack. */
  const prevDbRef = useRef(-100);

  // Staff view: build / refresh the coordinate cache once per run and on (debounced) resize.
  useEffect(() => {
    if (phase === 'IDLE') {
      cachedBoxesRef.current.clear();
      cachedColsRef.current.clear();
      return;
    }
    const box = containerRef.current;
    if (!box || geometryRef.current) return;

    const rebuildCache = () => {
      const br = box.getBoundingClientRect();
      const nextNotes = new Map<string, CachedBox>();
      const nextCols = new Map<number, Rect>();

      columnRegistry.forEach((entry, mi) => {
        const cr = entry.el.getBoundingClientRect();
        const left = cr.left - br.left;
        const top = cr.top - br.top;
        nextCols.set(mi, { left, top, height: cr.height, width: cr.width });
        entry.noteBoxes?.forEach((nb, id) => {
          nextNotes.set(id, {
            x: left + nb.x * entry.scale,
            y: top + nb.y * entry.scale,
            w: nb.w * entry.scale,
            h: nb.h * entry.scale,
            measureIndex: mi,
          });
        });
      });

      cachedBoxesRef.current = nextNotes;
      cachedColsRef.current = nextCols;
    };

    rebuildCache();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(rebuildCache, 150);
    });
    ro.observe(box);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [phase, containerRef]);

  // Reset per-run evaluation state when returning to IDLE or starting a new COUNTDOWN.
  useEffect(() => {
    const box = containerRef.current;
    if (phase === 'IDLE' || phase === 'MIC_CHECK' || phase === 'COUNTDOWN') {
      judgedRef.current.clear();
      accRef.current.clear();
      rhythmRef.current = freshRhythm();
      marksRef.current = [];
      lastPlayheadXRef.current = null;
      if (poolsRef.current) resetPools(poolsRef.current);
      if (box) {
        box.querySelectorAll('[data-grade]').forEach((el) => el.removeAttribute('data-grade'));
      }
    }
    // A new run (or the end of one) gets a fresh detector on the new microphone stream.
    if (phase === 'IDLE' || phase === 'RESULT' || phase === 'COUNTDOWN') {
      detectorRef.current?.dispose();
      detectorRef.current = null;
      detectorStreamRef.current = null;
    }
  }, [phase, containerRef]);

  // Main 60fps canvas VFX & evaluation loop (count-in, test, pause, resume count-in, missed-bar review).
  useEffect(() => {
    const canvas = canvasRef.current;
    const clearCanvas = () => {
      const c = canvas?.getContext('2d');
      if (!canvas || !c) return;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, canvas.width, canvas.height);
    };

    // COUNTDOWN is included so notes are judged from the very first recorded frame,
    // not only after the countdown overlay hands over to ACTIVE.
    const showCanvas =
      phase === 'COUNTDOWN' ||
      phase === 'ACTIVE' ||
      phase === 'PAUSED' ||
      phase === 'RESUME_COUNTDOWN' ||
      (phase === 'RESULT' && reviewMissed);
    if (!showCanvas || !trackId) {
      clearCanvas();
      return;
    }

    const box = containerRef.current;
    const scrollView = box?.parentElement;
    if (!box || !canvas || !scrollView) return;

    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    // Pre-allocated object pools (zero heap allocations inside rAF), kept across effect re-runs.
    const pools = poolsRef.current!;
    const { particles, shockwaves, texts, ribbon } = pools;
    let lastCentsTs = 0;

    const spawnBurst = (x: number, y: number, grade: LiveGrade) => {
      const color = GRADE_COLOR[grade];
      if (grade !== 'miss') {
        let spawned = 0;
        for (let i = 0; i < particles.length && spawned < 10; i++) {
          if (particles[i].active) continue;
          const ang = (Math.PI * 2 * spawned) / 10 + (Math.random() - 0.5) * 0.3;
          const spd = 45 + Math.random() * 65;
          particles[i].active = true;
          particles[i].x = x;
          particles[i].y = y;
          particles[i].vx = Math.cos(ang) * spd;
          particles[i].vy = Math.sin(ang) * spd;
          particles[i].life = 0;
          particles[i].maxLife = 0.35 + Math.random() * 0.15;
          particles[i].size = 2.2 + Math.random() * 1.8;
          particles[i].color = color;
          spawned++;
        }
        for (let i = 0; i < shockwaves.length; i++) {
          if (shockwaves[i].active) continue;
          shockwaves[i].active = true;
          shockwaves[i].x = x;
          shockwaves[i].y = y;
          shockwaves[i].radius = 5;
          shockwaves[i].maxRadius = grade === 'perfect' ? 30 : 22;
          shockwaves[i].life = 0;
          shockwaves[i].maxLife = 0.34;
          shockwaves[i].color = color;
          break;
        }
      }
      for (let i = 0; i < texts.length; i++) {
        if (texts[i].active) continue;
        texts[i].active = true;
        texts[i].x = x;
        texts[i].y = y - 14;
        texts[i].label = GRADE_LABEL[grade];
        texts[i].color = color;
        texts[i].life = 0;
        texts[i].maxLife = 0.72;
        break;
      }
    };

    /** Floats an "EXTRA" tag on the player's row where a stroke with no note landed. */
    const showStray = (tl: SongTimeline, onset: number) => {
      const geo = geometryRef.current;
      if (!geo) return;
      const pos = positionAt(tl, Math.max(0, onset));
      const r = geo.noteRect(trackId, pos.measureIndex, pos.tick, 1);
      if (!r) return;
      for (let i = 0; i < texts.length; i++) {
        if (texts[i].active) continue;
        texts[i].active = true;
        texts[i].x = r.x + r.w / 2;
        texts[i].y = r.y + r.h / 2 - 14;
        texts[i].label = 'EXTRA';
        texts[i].color = '#FB923C';
        texts[i].life = 0;
        texts[i].maxLife = 0.6;
        break;
      }
    };

    /** Marks a judged note on the score and bursts the effect at it. */
    const showJudgement = (tl: SongTimeline, n: TimedNote, grade: LiveGrade) => {
      const geo = geometryRef.current;
      if (geo) {
        const pos = positionAt(tl, n.start);
        const r = geo.noteRect(trackId, pos.measureIndex, pos.tick, n.dur / tl.secPerTick);
        if (r) {
          marksRef.current.push({ ...r, grade });
          spawnBurst(r.x + r.w / 2, r.y + r.h / 2, grade);
        }
        return;
      }
      const ids = n.eventIds ?? [];
      for (const id of ids) {
        box.querySelectorAll<SVGElement>(`[data-note-id="${id}"]`).forEach((el) => {
          el.setAttribute('data-grade', grade);
        });
      }
      const nb = ids[0] ? cachedBoxesRef.current.get(ids[0]) : undefined;
      if (nb) spawnBurst(nb.x, nb.y, grade);
    };

    const project = useEditor.getState().project;
    const totalBars = project.measureCount;
    const track = project.tracks.find((t) => t.id === trackId);
    const pitched = track ? !isSamulPreset(track.preset) : true;

    let lastTs = performance.now();
    let raf = 0;

    const syncCanvasSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vw = scrollView.clientWidth;
      const vh = scrollView.clientHeight;
      if (canvas.width !== Math.floor(vw * dpr) || canvas.height !== Math.floor(vh * dpr)) {
        canvas.width = Math.floor(vw * dpr);
        canvas.height = Math.floor(vh * dpr);
        canvas.style.width = `${vw}px`;
        canvas.style.height = `${vh}px`;
      }
      return { dpr, vw, vh };
    };

    const step = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastTs) / 1000));
      lastTs = nowMs;

      // Where the (sticky) canvas sits over the container: works whatever comes before the
      // container in the scroll view (e.g. the samulnori title) and however far it is scrolled.
      const cr = canvas.getBoundingClientRect();
      const br = box.getBoundingClientRect();
      const viewLeft = cr.left - br.left;
      const viewTop = cr.top - br.top;
      const { dpr, vw, vh } = syncCanvasSize();
      const geo = geometryRef.current;
      const pinned = geo ? geo.pinnedLeft : pinnedLeftRef.current;

      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, vw, vh);
      ctx2d.save();
      ctx2d.translate(-viewLeft, -viewTop);
      // Keep effects off the pinned part names.
      ctx2d.beginPath();
      ctx2d.rect(viewLeft + pinned, viewTop, Math.max(0, vw - pinned), vh);
      ctx2d.clip();

      const curPhase = useLiveTest.getState().phase;
      const barRect = (mi: number) => (geo ? geo.barRect(mi) : cachedColsRef.current.get(mi) ?? null);

      // Review Missed Notes highlight in RESULT phase
      if (curPhase === 'RESULT' && useLiveTest.getState().reviewMissed) {
        const missed = useLiveTest.getState().missedMeasures;
        ctx2d.fillStyle = 'rgba(244, 63, 94, 0.16)';
        ctx2d.strokeStyle = 'rgba(244, 63, 94, 0.55)';
        ctx2d.lineWidth = 2;
        for (const mi of missed) {
          const col = barRect(mi);
          if (!col || col.left + col.width < viewLeft || col.left > viewLeft + vw) continue;
          ctx2d.fillRect(col.left, col.top, col.width, col.height);
          ctx2d.strokeRect(col.left + 1, col.top + 1, col.width - 2, col.height - 2);
        }
        ctx2d.restore();
        // Keep redrawing so the highlights follow the score when it is scrolled.
        raf = requestAnimationFrame(step);
        return;
      }

      if (curPhase === 'ACTIVE' || curPhase === 'COUNTDOWN' || curPhase === 'RESUME_COUNTDOWN') {
        const stream = engine.getLiveStream();
        if (stream && detectorStreamRef.current !== stream) {
          detectorRef.current?.dispose();
          detectorRef.current = null;
          detectorStreamRef.current = null;
          try {
            detectorRef.current = createLivePitchDetector(getAudioContext(), stream);
            detectorStreamRef.current = stream;
          } catch {
            /* retry next frame */
          }
        }

        const tl = engine.getTimeline();
        const pos = engine.getPlayhead();
        const rawSec = engine.getPlayheadSec();
        const mixerState = useMixer.getState();

        if (tl && pos) {
          if (geo) {
            const x = geo.playheadX(pos.measureIndex, pos.tick);
            if (x !== null) lastPlayheadXRef.current = x;
          } else {
            const colEntry = columnRegistry.get(pos.measureIndex);
            const colRect = cachedColsRef.current.get(pos.measureIndex);
            if (colEntry && colRect) {
              lastPlayheadXRef.current = colRect.left + xForTick(colEntry.marks, pos.tick) * colEntry.scale;
            }
          }
          const pct = rawSec !== null && tl.totalSec > 0 ? Math.min(100, Math.max(0, Math.round((rawSec / tl.totalSec) * 100))) : 0;
          useLiveTest.getState().updateProgress(pos.measureIndex + 1, totalBars, pct);
        }

        const transport = mixerState.transport;
        if (!pitched && tl && rawSec !== null && (transport === 'recording' || transport === 'countIn')) {
          /* ---------------- Rhythm (samulnori): attacks matched to the stroke grid ---------------- */
          const notes = tl.tracks.find((t) => t.trackId === trackId)?.notes ?? [];
          const rs = rhythmRef.current;
          if (rs.notes !== notes) {
            // First frame, or a resume rebuilt the timeline: same strokes, same indices.
            rs.notes = notes;
            rs.targets = rhythmTargets(notes);
            rs.quiet = notes.filter((n) => n.grace || (n.vel ?? 1) <= 0).map((n) => n.start);
            rs.sweep = 0;
            rs.open.clear();
            rs.chosen.clear();
          }
          const det = detectorRef.current;
          // The fallback (no AudioWorklet) detector finds attacks while sampling.
          det?.sample();
          const compSec = engine.getInputLatencySec() + mixerState.liveSyncOffsetMs / 1000;
          const sec = rawSec - compSec;
          // Attacks come stamped with the audio clock, so a slow or throttled frame rate
          // delays the effect but never the measured timing.
          const attacks = det ? det.takeOnsets() : [];

          // Each attack is placed by its own audio-clock time, so a first stroke played a hair early
          // (still inside the count-in) is judged too; count-in clicks fall before every window.
          {
            const level = playerLevel(rs.peaks);
            const judge = (target: RhythmTarget, grade: LiveGrade, errSec: number | null) => {
              judgedRef.current.add(target.index);
              const n = notes[target.index];
              const mi = positionAt(tl, n.start).measureIndex;
              useLiveTest.getState().recordGrade(grade, RHYTHM_PCT[grade], errSec === null ? null : Math.round(errSec * 1000), mi);
              showJudgement(tl, n, grade);
            };
            const stray = (onset: number) => {
              // Until the player's own level is known, a neighbour could pass for them: no penalty yet.
              if (level === null) return;
              useLiveTest.getState().recordStray();
              showStray(tl, onset);
            };
            /** Loud enough to be the player at this velocity (anyone counts until their level is known). */
            const isPlayer = (db: number, vel: number | undefined) =>
              level === null || db - velDb(vel) >= level - RHYTHM_LEVEL_MARGIN_DB;
            // Also the later hits of a roll: they belong to the roll, judged on its first hit.
            const nearQuiet = (onset: number) =>
              rs.quiet.some((q) => Math.abs(q - onset) <= RHYTHM_TAIL_SEC) ||
              notes.some((n) => n.roll && onset > n.start && onset <= n.start + n.dur + RHYTHM_TAIL_SEC);
            const windowOf = (onset: number) => {
              for (let k = Math.max(0, rs.sweep - 2); k < rs.targets.length; k++) {
                const tg = rs.targets[k];
                if (onset < tg.start - tg.pre) return -1;
                if (onset <= tg.start + tg.post) return k;
              }
              return -1;
            };

            for (const a of attacks) {
              const song = engine.songSecAtCtx(a.t);
              if (song === null) continue;
              const onset = song - compSec;
              const k = windowOf(onset);
              const tg = k >= 0 ? rs.targets[k] : null;
              if (tg && !judgedRef.current.has(tg.index)) {
                // Background (quieter than the player) is ignored; the rest wait for the pick.
                if (!isPlayer(a.db, notes[tg.index].vel)) continue;
                const list = rs.open.get(k);
                if (list) list.push({ onset, db: a.db });
                else rs.open.set(k, [{ onset, db: a.db }]);
                continue;
              }
              // No stroke to claim it: an extra stroke, unless it is background, a grace/silent
              // stroke, or the tail of a stroke already judged. Before the song, nothing counts.
              if (onset < 0 || !isPlayer(a.db, 1) || nearQuiet(onset)) continue;
              const c = k >= 0 ? rs.chosen.get(k) : undefined;
              if (c !== undefined && Math.abs(onset - c) < RHYTHM_TAIL_SEC) continue;
              if (transport === 'recording') stray(onset);
            }

            // Pick each waiting window's stroke: the loudest attack (the player is nearest the mic);
            // among near-equal ones the best-timed. Other loud attacks well apart are extra strokes.
            for (const [k, list] of [...rs.open]) {
              const tg = rs.targets[k];
              if (sec <= list[0].onset + RHYTHM_HOLD_SEC && sec <= tg.start + tg.post + RHYTHM_SLACK_SEC) continue;
              rs.open.delete(k);
              const loud = Math.max(...list.map((c) => c.db));
              let best = list[0];
              for (const c of list) {
                if (c.db < loud - 4) continue;
                if (best.db < loud - 4 || Math.abs(c.onset - tg.start) < Math.abs(best.onset - tg.start)) best = c;
              }
              const err = best.onset - tg.start;
              rs.chosen.set(k, best.onset);
              rs.peaks.push(best.db - velDb(notes[tg.index].vel));
              if (rs.peaks.length > RHYTHM_PEAK_HISTORY) rs.peaks.shift();
              judge(tg, rhythmGrade(err), err);
              for (const c of list) {
                if (c !== best && c.db >= loud - 6 && Math.abs(c.onset - best.onset) >= RHYTHM_TAIL_SEC && !nearQuiet(c.onset)) {
                  stray(c.onset);
                }
              }
            }

            // Strokes whose window has closed without a hit.
            while (transport === 'recording' && rs.sweep < rs.targets.length) {
              const tg = rs.targets[rs.sweep];
              if (sec <= tg.start + tg.post + RHYTHM_SLACK_SEC || rs.open.has(rs.sweep)) break;
              if (!judgedRef.current.has(tg.index)) judge(tg, 'miss', null);
              rs.sweep++;
            }
          }
        } else if (pitched && tl && rawSec !== null && transport === 'recording') {
          /* ---------------- Sung parts: pitch + onset ---------------- */
          const tlTrack = tl.tracks.find((t) => t.trackId === trackId);
          const notes = tlTrack?.notes ?? [];

          let minHz = 70;
          let maxHz = 1050;
          if (notes.length) {
            let lo = Infinity;
            let hi = -Infinity;
            for (const n of notes) {
              if (n.midi < lo) lo = n.midi;
              if (n.midi > hi) hi = n.midi;
            }
            minHz = Math.max(60, midiToHz(lo - 14));
            maxHz = Math.min(1400, midiToHz(hi + 14));
          }

          const reading = detectorRef.current ? detectorRef.current.sample(minHz, maxHz) : { db: -100, midi: NaN };
          const dbJump = reading.db - prevDbRef.current;
          prevDbRef.current = reading.db;

          const sec = rawSec - engine.getInputLatencySec() - mixerState.liveSyncOffsetMs / 1000;

          let activeNoteMidi: number | null = null;
          let activeNoteY: number | null = null;

          for (let i = 0; i < notes.length; i++) {
            const n = notes[i];
            const nEnd = n.start + n.dur;

            if (sec >= n.start && sec <= nEnd) {
              activeNoteMidi = n.midi;
              const firstId = n.eventIds?.[0];
              const nb = firstId ? cachedBoxesRef.current.get(firstId) : undefined;
              if (nb) {
                activeNoteY = nb.y;
                lastTargetYRef.current = nb.y;
              }
            }

            if (judgedRef.current.has(i)) continue;

            // Onset window opens before the note, but never earlier than halfway from the
            // previous note's start, so a fast earlier hit is not taken as this note's onset.
            const prevStart = i > 0 ? notes[i - 1].start : -Infinity;
            const preWin = Math.min(PRE_WINDOW_SEC, (n.start - prevStart) / 2);

            if (sec >= n.start - preWin && sec <= nEnd + 0.05) {
              const valid = !Number.isNaN(reading.midi);
              const diff = valid ? Math.abs(pitchDiff(reading.midi, n.midi)) : Infinity;
              const isMatch = diff <= 1.0;

              let entry = accRef.current.get(i);
              if (!entry) {
                // A pitch already held when the window opens (a repeated note sung legato)
                // is not an onset: wait for a fresh attack instead.
                entry = { pitchSum: 0, frames: 0, onsetSec: null, wasSounding: isMatch };
                accRef.current.set(i, entry);
              }

              if (entry.onsetSec === null && isMatch && (!entry.wasSounding || dbJump >= 4)) {
                entry.onsetSec = sec;
              }
              entry.wasSounding = isMatch;

              if (sec >= n.start - 0.02 && sec <= nEnd + 0.03) {
                entry.frames++;
                if (valid) {
                  const credit = diff <= 0.5 ? 1 : diff >= 1.0 ? 0 : 1 - (diff - 0.5) / 0.5;
                  entry.pitchSum += credit;
                }
              }
            }

            if (sec > nEnd + 0.05) {
              judgedRef.current.add(i);
              const entry = accRef.current.get(i);
              const pitchScore = entry && entry.frames > 0 ? entry.pitchSum / entry.frames : 0;

              let timingScore = 0;
              let errMs: number | null = null;
              if (entry && entry.onsetSec !== null) {
                const err = entry.onsetSec - n.start;
                errMs = Math.round(err * 1000);
                const absErr = Math.abs(err);
                timingScore = absErr <= 0.1 ? 1 : absErr >= 0.26 ? 0 : 1 - (absErr - 0.1) / 0.16;
              } else if (pitchScore >= 0.6) {
                timingScore = 0.75;
              }

              const total = 0.6 * pitchScore + 0.4 * timingScore;
              let grade: LiveGrade = 'miss';
              if (total >= 0.9) grade = 'perfect';
              else if (total >= 0.72) grade = 'great';
              else if (total >= 0.45) grade = 'good';

              const mi = positionAt(tl, n.start).measureIndex;
              useLiveTest.getState().recordGrade(grade, Math.round(total * 100), errMs, mi);
              showJudgement(tl, n, grade);
            }
          }

          // Update HUD tuner cents & live pitch ribbon
          if (!Number.isNaN(reading.midi) && activeNoteMidi !== null) {
            const signedDiff = pitchDiff(reading.midi, activeNoteMidi);
            // Clamped to ±99 so the HUD can still tell "way off" (red) from the ±50 scale edge.
            const cents = Math.max(-99, Math.min(99, Math.round(signedDiff * 100)));
            // ~20 Hz is plenty for the HUD needle and spares React a re-render every frame.
            if (nowMs - lastCentsTs >= 50) {
              lastCentsTs = nowMs;
              useLiveTest.getState().setCents(cents);
            }

            const px = lastPlayheadXRef.current;
            const ty = activeNoteY ?? lastTargetYRef.current;
            if (px !== null) {
              const absCents = Math.abs(signedDiff * 100);
              const rColor = absCents <= 35 ? '#10B981' : absCents <= 50 ? '#F59E0B' : '#F43F5E';
              const pt = ribbon[pools.ribbonHead];
              pt.active = true;
              pt.x = px;
              pt.y = ty - Math.max(-36, Math.min(36, signedDiff * 6));
              pt.color = rColor;
              pt.sec = rawSec;
              pools.ribbonHead = (pools.ribbonHead + 1) % MAX_RIBBON;
            }
          } else if (useLiveTest.getState().cents !== null) {
            useLiveTest.getState().setCents(null);
          }
        }
      }

      // Judged stroke cells (samulnori grid), coloured for the rest of the run.
      const marks = marksRef.current;
      for (let i = 0; i < marks.length; i++) {
        const m = marks[i];
        if (m.x + m.w < viewLeft || m.x > viewLeft + vw) continue;
        const color = GRADE_COLOR[m.grade];
        ctx2d.globalAlpha = 0.2;
        ctx2d.fillStyle = color;
        ctx2d.fillRect(m.x + 1, m.y + 1, m.w - 2, m.h - 2);
        ctx2d.globalAlpha = 0.95;
        ctx2d.fillRect(m.x + 2, m.y + m.h - 4, m.w - 4, 3);
      }
      ctx2d.globalAlpha = 1;

      // Draw live pitch ribbon (off-screen culled)
      ctx2d.lineWidth = 3;
      ctx2d.lineCap = 'round';
      for (let i = 1; i < MAX_RIBBON; i++) {
        const aIdx = (pools.ribbonHead + i - 1) % MAX_RIBBON;
        const bIdx = (pools.ribbonHead + i) % MAX_RIBBON;
        const a = ribbon[aIdx];
        const b = ribbon[bIdx];
        if (!a.active || !b.active || b.x < a.x || b.sec - a.sec > 0.15) continue;
        if (b.x < viewLeft || a.x > viewLeft + vw) continue;
        ctx2d.strokeStyle = b.color;
        ctx2d.beginPath();
        ctx2d.moveTo(a.x, a.y);
        ctx2d.lineTo(b.x, b.y);
        ctx2d.stroke();
      }

      // Draw glowing playhead laser (frozen cleanly during PAUSED / RESUME_COUNTDOWN)
      const px = lastPlayheadXRef.current;
      if (px !== null && px >= viewLeft - 40 && px <= viewLeft + vw + 40) {
        let span: { top: number; height: number } | null;
        if (geo) span = geo.playheadSpan();
        else {
          const col = cachedColsRef.current.values().next().value;
          span = col ? { top: col.top, height: col.height } : null;
        }
        const top = span ? span.top : viewTop;
        const height = span ? span.height : vh;

        const trail = ctx2d.createLinearGradient(px - 36, 0, px, 0);
        trail.addColorStop(0, 'rgba(6, 182, 212, 0)');
        trail.addColorStop(1, 'rgba(6, 182, 212, 0.25)');
        ctx2d.fillStyle = trail;
        ctx2d.fillRect(px - 36, top, 36, height);

        ctx2d.strokeStyle = '#06B6D4';
        ctx2d.lineWidth = 2.5;
        ctx2d.shadowColor = '#06B6D4';
        ctx2d.shadowBlur = 10;
        ctx2d.beginPath();
        ctx2d.moveTo(px, top);
        ctx2d.lineTo(px, top + height);
        ctx2d.stroke();
        ctx2d.shadowBlur = 0;
      }

      // Update & draw shockwaves
      for (let i = 0; i < shockwaves.length; i++) {
        const sw = shockwaves[i];
        if (!sw.active) continue;
        sw.life += dt;
        if (sw.life >= sw.maxLife) {
          sw.active = false;
          continue;
        }
        if (sw.x < viewLeft - 40 || sw.x > viewLeft + vw + 40) continue;
        const t = sw.life / sw.maxLife;
        ctx2d.globalAlpha = 1 - t;
        ctx2d.strokeStyle = sw.color;
        ctx2d.lineWidth = 2;
        ctx2d.beginPath();
        ctx2d.arc(sw.x, sw.y, sw.radius + (sw.maxRadius - sw.radius) * t, 0, Math.PI * 2);
        ctx2d.stroke();
      }

      // Update & draw hit particles
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (!p.active) continue;
        p.life += dt;
        if (p.life >= p.maxLife) {
          p.active = false;
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 120 * dt;
        if (p.x < viewLeft - 20 || p.x > viewLeft + vw + 20) continue;
        ctx2d.globalAlpha = 1 - p.life / p.maxLife;
        ctx2d.fillStyle = p.color;
        ctx2d.beginPath();
        ctx2d.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx2d.fill();
      }

      // Update & draw judgment callouts
      ctx2d.font = '800 11px system-ui, -apple-system, sans-serif';
      ctx2d.textAlign = 'center';
      for (let i = 0; i < texts.length; i++) {
        const ft = texts[i];
        if (!ft.active) continue;
        ft.life += dt;
        if (ft.life >= ft.maxLife) {
          ft.active = false;
          continue;
        }
        if (ft.x < viewLeft - 60 || ft.x > viewLeft + vw + 60) continue;
        const t = ft.life / ft.maxLife;
        const y = ft.y - t * 22;
        ctx2d.globalAlpha = t < 0.2 ? t / 0.2 : 1 - (t - 0.2) / 0.8;
        ctx2d.fillStyle = '#0F172A';
        ctx2d.fillText(ft.label, ft.x + 0.8, y + 0.8);
        ctx2d.fillStyle = ft.color;
        ctx2d.fillText(ft.label, ft.x, y);
      }

      ctx2d.globalAlpha = 1;
      ctx2d.restore();

      if (
        curPhase === 'COUNTDOWN' ||
        curPhase === 'ACTIVE' ||
        curPhase === 'PAUSED' ||
        curPhase === 'RESUME_COUNTDOWN'
      ) {
        raf = requestAnimationFrame(step);
      }
    };

    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      // Never leave a stale frame (playhead, ribbon, review boxes) behind.
      clearCanvas();
    };
  }, [phase, trackId, reviewMissed, containerRef]);

  if (phase === 'IDLE') return null;

  return (
    <div className="pointer-events-none sticky left-0 top-0 z-30 h-0 w-0 overflow-visible">
      <canvas ref={canvasRef} aria-hidden="true" className="block" />
    </div>
  );
}
