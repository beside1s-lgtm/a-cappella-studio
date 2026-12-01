import { create } from 'zustand';
import type { TakeScore } from '../types/dsp';

export type LivePhase =
  | 'IDLE'
  | 'MIC_CHECK'
  | 'COUNTDOWN'
  | 'ACTIVE'
  | 'PAUSED'
  | 'RESUME_COUNTDOWN'
  | 'RESULT';

export type LiveGrade = 'perfect' | 'great' | 'good' | 'miss';

export interface GradeCounts {
  perfect: number;
  great: number;
  good: number;
  miss: number;
}

interface LiveTestState {
  phase: LivePhase;
  /** Track currently being live-tested, or null when idle. */
  trackId: string | null;
  currentBar: number;
  totalBars: number;
  progressPct: number;
  accuracyPct: number | null;
  score: number;
  combo: number;
  maxCombo: number;
  multiplier: 1 | 2 | 4;
  /** Instantaneous pitch deviation in cents (-50..+50), or null when silent. */
  cents: number | null;
  /** Signed timing error (ms, + = late) of the latest judged hit, for the rhythm HUD; null before any. */
  lastTimingMs: number | null;
  /** Counts judged hits so the HUD can re-animate even when the error repeats. */
  hitSeq: number;
  counts: GradeCounts;
  /** Rhythm parts: loud strokes where the score has none (they break the combo and cost accuracy). */
  strays: number;
  judgedCount: number;
  scoreSum: number;
  timingErrorSumMs: number;
  timingErrorCount: number;
  missedMeasures: number[];
  reviewMissed: boolean;
  result: TakeScore | null;

  openMicCheck: (trackId: string, totalBars: number) => void;
  setPhase: (phase: LivePhase) => void;
  updateProgress: (currentBar: number, totalBars: number, progressPct: number) => void;
  setCents: (cents: number | null) => void;
  recordGrade: (grade: LiveGrade, noteScorePct: number, timingErrMs: number | null, measureIndex: number) => void;
  recordStray: () => void;
  setResult: (result: TakeScore) => void;
  toggleReviewMissed: () => void;
  resetRun: (trackId: string, totalBars: number) => void;
  exitTest: () => void;
}

function multiplierFor(combo: number): 1 | 2 | 4 {
  if (combo >= 15) return 4;
  if (combo >= 5) return 2;
  return 1;
}

const INITIAL_COUNTS: GradeCounts = { perfect: 0, great: 0, good: 0, miss: 0 };

/** An extra stroke weighs half a missed note in the live accuracy. */
const STRAY_WEIGHT = 0.5;
const accuracyOf = (scoreSum: number, judged: number, strays: number) =>
  judged + strays > 0 ? Math.round(scoreSum / (judged + strays * STRAY_WEIGHT)) : null;

export const useLiveTest = create<LiveTestState>()((set) => ({
  phase: 'IDLE',
  trackId: null,
  currentBar: 1,
  totalBars: 1,
  progressPct: 0,
  accuracyPct: null,
  score: 0,
  combo: 0,
  maxCombo: 0,
  multiplier: 1,
  cents: null,
  lastTimingMs: null,
  hitSeq: 0,
  counts: { ...INITIAL_COUNTS },
  strays: 0,
  judgedCount: 0,
  scoreSum: 0,
  timingErrorSumMs: 0,
  timingErrorCount: 0,
  missedMeasures: [],
  reviewMissed: false,
  result: null,

  openMicCheck: (trackId, totalBars) =>
    set({
      phase: 'MIC_CHECK',
      trackId,
      currentBar: 1,
      totalBars: Math.max(1, totalBars),
      progressPct: 0,
      accuracyPct: null,
      score: 0,
      combo: 0,
      maxCombo: 0,
      multiplier: 1,
      cents: null,
      lastTimingMs: null,
      hitSeq: 0,
      counts: { ...INITIAL_COUNTS },
      strays: 0,
      judgedCount: 0,
      scoreSum: 0,
      timingErrorSumMs: 0,
      timingErrorCount: 0,
      missedMeasures: [],
      reviewMissed: false,
      result: null,
    }),

  setPhase: (phase) => set({ phase }),

  updateProgress: (currentBar, totalBars, progressPct) =>
    set((s) =>
      s.currentBar === currentBar && s.totalBars === totalBars && Math.abs(s.progressPct - progressPct) < 1
        ? s
        : { currentBar, totalBars, progressPct },
    ),

  setCents: (cents) =>
    set((s) => (s.cents === cents || (s.cents !== null && cents !== null && Math.abs(s.cents - cents) < 2) ? s : { cents })),

  recordGrade: (grade, noteScorePct, timingErrMs, measureIndex) =>
    set((s) => {
      const counts = {
        ...s.counts,
        [grade]: s.counts[grade] + 1,
      };
      const judgedCount = s.judgedCount + 1;
      const scoreSum = s.scoreSum + noteScorePct;
      const accuracyPct = accuracyOf(scoreSum, judgedCount, s.strays);
      const hit = grade !== 'miss';
      const combo = hit ? s.combo + 1 : 0;
      const maxCombo = Math.max(s.maxCombo, combo);
      const multiplier = multiplierFor(combo);
      const basePts = grade === 'perfect' ? 100 : grade === 'great' ? 80 : grade === 'good' ? 50 : 0;
      const score = s.score + basePts * multiplier;
      const timingErrorSumMs = s.timingErrorSumMs + (timingErrMs ?? 0);
      const timingErrorCount = s.timingErrorCount + (timingErrMs !== null ? 1 : 0);
      const missedMeasures =
        grade === 'miss' && !s.missedMeasures.includes(measureIndex)
          ? [...s.missedMeasures, measureIndex].sort((a, b) => a - b)
          : s.missedMeasures;

      return {
        lastTimingMs: timingErrMs ?? s.lastTimingMs,
        hitSeq: s.hitSeq + 1,
        counts,
        judgedCount,
        scoreSum,
        accuracyPct,
        combo,
        maxCombo,
        multiplier,
        score,
        timingErrorSumMs,
        timingErrorCount,
        missedMeasures,
      };
    }),

  recordStray: () =>
    set((s) => ({
      strays: s.strays + 1,
      combo: 0,
      multiplier: 1,
      accuracyPct: accuracyOf(s.scoreSum, s.judgedCount, s.strays + 1),
    })),

  setResult: (result) =>
    set((s) => {
      const weak = Object.entries(result.measures)
        .filter(([, v]) => v < 0.6)
        .map(([m]) => Number(m))
        .sort((a, b) => a - b);
      const merged = Array.from(new Set([...s.missedMeasures, ...weak])).sort((a, b) => a - b);
      return { phase: 'RESULT', result, missedMeasures: merged };
    }),

  toggleReviewMissed: () => set((s) => ({ reviewMissed: !s.reviewMissed })),

  resetRun: (trackId, totalBars) =>
    set({
      phase: 'COUNTDOWN',
      trackId,
      currentBar: 1,
      totalBars: Math.max(1, totalBars),
      progressPct: 0,
      accuracyPct: null,
      score: 0,
      combo: 0,
      maxCombo: 0,
      multiplier: 1,
      cents: null,
      lastTimingMs: null,
      hitSeq: 0,
      counts: { ...INITIAL_COUNTS },
      strays: 0,
      judgedCount: 0,
      scoreSum: 0,
      timingErrorSumMs: 0,
      timingErrorCount: 0,
      missedMeasures: [],
      reviewMissed: false,
      result: null,
    }),

  exitTest: () =>
    set({
      phase: 'IDLE',
      trackId: null,
      cents: null,
      reviewMissed: false,
      result: null,
    }),
}));
