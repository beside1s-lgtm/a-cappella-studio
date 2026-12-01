import { useEffect, useRef } from 'react';
import { engine } from '../../audio/engine';
import { getAudioContext } from '../../audio/context';
import { createLivePitchDetector, type LivePitchDetector } from '../../audio/livePitch';
import { positionAt } from '../../audio/timeline';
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

/** Seconds before a note's start in which its onset may be detected (never reaching back to the previous note). */
const PRE_WINDOW_SEC = 0.25;

const fold = (d: number) => d - 12 * Math.round(d / 12);
const pitchDiff = (sung: number, target: number) =>
  Math.abs(sung - target) <= 13.5 ? fold(sung - target) : sung - target;
const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * High-FPS Canvas VFX & real-time note evaluator for Performance Test Mode.
 * Renders nothing (null) in Normal Score Playback Mode.
 * All VexFlow coordinates are cached during MIC_CHECK / debounced resize so
 * zero layout thrashing occurs inside the 60fps requestAnimationFrame loop.
 */
export function LiveTestFeedback({ containerRef }: { containerRef: React.RefObject<HTMLDivElement | null> }) {
  const phase = useLiveTest((s) => s.phase);
  const trackId = useLiveTest((s) => s.trackId);
  const reviewMissed = useLiveTest((s) => s.reviewMissed);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cachedBoxesRef = useRef<Map<string, CachedBox>>(new Map());
  const cachedColsRef = useRef<Map<number, { left: number; top: number; height: number; width: number }>>(new Map());
  const detectorRef = useRef<LivePitchDetector | null>(null);
  /** Stream the current detector listens to (a restart opens a new microphone stream). */
  const detectorStreamRef = useRef<MediaStream | null>(null);
  /** VFX pools live across phase changes so a re-run of the draw effect never drops callouts in flight. */
  const poolsRef = useRef<Pools | null>(null);
  if (!poolsRef.current) poolsRef.current = createPools();
  const judgedRef = useRef<Set<number>>(new Set());
  const accRef = useRef<Map<number, NoteAccumulator>>(new Map());
  const lastPlayheadXRef = useRef<number | null>(null);
  const lastTargetYRef = useRef<number>(120);
  /** Level of the previous analysed frame, kept across effect re-runs so a phase change is not read as an attack. */
  const prevDbRef = useRef(-100);

  // Build / refresh coordinate cache only during MIC_CHECK or debounced resize.
  useEffect(() => {
    if (phase === 'IDLE') {
      cachedBoxesRef.current.clear();
      cachedColsRef.current.clear();
      return;
    }
    const box = containerRef.current;
    if (!box) return;

    const rebuildCache = () => {
      const br = box.getBoundingClientRect();
      const nextNotes = new Map<string, CachedBox>();
      const nextCols = new Map<number, { left: number; top: number; height: number; width: number }>();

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

  // Main 60fps Canvas VFX & pitch-evaluation loop (active ONLY during ACTIVE / PAUSED / RESUME_COUNTDOWN / RESULT review).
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

      const { dpr, vw, vh } = syncCanvasSize();
      const scrollLeft = scrollView.scrollLeft;
      const scrollTop = scrollView.scrollTop;

      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, vw, vh);
      ctx2d.save();
      ctx2d.translate(-scrollLeft, -scrollTop);

      const curPhase = useLiveTest.getState().phase;

      // Review Missed Notes highlight in RESULT phase
      if (curPhase === 'RESULT' && useLiveTest.getState().reviewMissed) {
        const missed = useLiveTest.getState().missedMeasures;
        ctx2d.fillStyle = 'rgba(244, 63, 94, 0.16)';
        ctx2d.strokeStyle = 'rgba(244, 63, 94, 0.55)';
        ctx2d.lineWidth = 2;
        for (const mi of missed) {
          const col = cachedColsRef.current.get(mi);
          if (!col || col.left + col.width < scrollLeft || col.left > scrollLeft + vw) continue;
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
          const colEntry = columnRegistry.get(pos.measureIndex);
          const colRect = cachedColsRef.current.get(pos.measureIndex);
          if (colEntry && colRect) {
            lastPlayheadXRef.current = colRect.left + xForTick(colEntry.marks, pos.tick) * colEntry.scale;
          }
          const pct = rawSec !== null && tl.totalSec > 0 ? Math.min(100, Math.max(0, Math.round((rawSec / tl.totalSec) * 100))) : 0;
          useLiveTest.getState().updateProgress(pos.measureIndex + 1, totalBars, pct);
        }

        if (tl && rawSec !== null && mixerState.transport === 'recording') {
          const tlTrack = tl.tracks.find((t) => t.trackId === trackId);
          const notes = tlTrack?.notes ?? [];

          let minHz = 70;
          let maxHz = 1050;
          if (pitched && notes.length) {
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
              const isHit = reading.db >= -42;

              let entry = accRef.current.get(i);
              if (!entry) {
                // Something already sounding when the window opens (a held repeated pitch, a
                // ringing drum) is not an onset: wait for a fresh attack instead.
                entry = { pitchSum: 0, frames: 0, onsetSec: null, wasSounding: pitched ? isMatch : isHit };
                accRef.current.set(i, entry);
              }

              if (pitched) {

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
              } else {
                if (entry.onsetSec === null && isHit && (!entry.wasSounding || dbJump >= 4)) {
                  entry.onsetSec = sec;
                }
                entry.wasSounding = isHit;
                if (sec >= n.start - 0.02 && sec <= nEnd + 0.03) {
                  entry.frames++;
                  entry.pitchSum += reading.db >= -32 ? 1 : reading.db >= -42 ? 0.6 : 0;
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

              const total = pitched ? 0.6 * pitchScore + 0.4 * timingScore : timingScore;
              let grade: LiveGrade = 'miss';
              if (total >= 0.9) grade = 'perfect';
              else if (total >= 0.72) grade = 'great';
              else if (total >= 0.45) grade = 'good';

              const mi = positionAt(tl, n.start).measureIndex;
              useLiveTest.getState().recordGrade(grade, Math.round(total * 100), errMs, mi);

              const ids = n.eventIds ?? [];
              for (const id of ids) {
                box.querySelectorAll<SVGElement>(`[data-note-id="${id}"]`).forEach((el) => {
                  el.setAttribute('data-grade', grade);
                });
              }
              const nb = ids[0] ? cachedBoxesRef.current.get(ids[0]) : undefined;
              if (nb) spawnBurst(nb.x, nb.y, grade);
            }
          }

          // Update HUD tuner cents & live pitch ribbon
          if (pitched && !Number.isNaN(reading.midi) && activeNoteMidi !== null) {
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

      // Draw live pitch ribbon (off-screen culled)
      ctx2d.lineWidth = 3;
      ctx2d.lineCap = 'round';
      for (let i = 1; i < MAX_RIBBON; i++) {
        const aIdx = (pools.ribbonHead + i - 1) % MAX_RIBBON;
        const bIdx = (pools.ribbonHead + i) % MAX_RIBBON;
        const a = ribbon[aIdx];
        const b = ribbon[bIdx];
        if (!a.active || !b.active || b.x < a.x || b.sec - a.sec > 0.15) continue;
        if (b.x < scrollLeft || a.x > scrollLeft + vw) continue;
        ctx2d.strokeStyle = b.color;
        ctx2d.beginPath();
        ctx2d.moveTo(a.x, a.y);
        ctx2d.lineTo(b.x, b.y);
        ctx2d.stroke();
      }

      // Draw glowing playhead laser (frozen cleanly during PAUSED / RESUME_COUNTDOWN)
      const px = lastPlayheadXRef.current;
      if (px !== null && px >= scrollLeft - 40 && px <= scrollLeft + vw + 40) {
        const col = cachedColsRef.current.values().next().value;
        const top = col ? col.top : scrollTop;
        const height = col ? col.height : vh;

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
        if (sw.x < scrollLeft - 40 || sw.x > scrollLeft + vw + 40) continue;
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
        if (p.x < scrollLeft - 20 || p.x > scrollLeft + vw + 20) continue;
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
        if (ft.x < scrollLeft - 60 || ft.x > scrollLeft + vw + 60) continue;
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
