import { create } from 'zustand';
import {
  DEFAULT_CORRECTION,
  DEFAULT_LEVEL,
  type CorrectionJob,
  type LevelSettings,
  type ScoreJob,
  type TakeLevel,
  type VoiceCorrectionSettings,
} from '../types/dsp';
import { useEditor } from './projectStore';
import { useMixer } from './mixerStore';

/**
 * Stage 3 state (correction settings, level measurements, job progress).
 * Separate from the editor and mixer stores so neither changes shape.
 * Runtime only, like the takes it refers to.
 */
interface ToolsState {
  level: LevelSettings;
  corrections: Record<string, VoiceCorrectionSettings>;
  levels: Record<string, TakeLevel>;
  jobs: Record<string, CorrectionJob>;
  /** Take grading against the score, keyed by VoiceTrack.id. */
  scores: Record<string, ScoreJob>;
  /** Tint each bar of the staff by the grade of the voice's take. */
  showScoreOnStaff: boolean;

  setLevel: (patch: Partial<LevelSettings>) => void;
  setCorrection: (trackId: string, patch: Partial<VoiceCorrectionSettings>) => void;
  setShowScoreOnStaff: (on: boolean) => void;
}

export function correctionOf(s: Pick<ToolsState, 'corrections'>, trackId: string): VoiceCorrectionSettings {
  return s.corrections[trackId] ?? DEFAULT_CORRECTION;
}

export const useTools = create<ToolsState>()((set) => ({
  level: DEFAULT_LEVEL,
  corrections: {},
  levels: {},
  jobs: {},
  scores: {},
  showScoreOnStaff: true,

  setShowScoreOnStaff: (on) => set({ showScoreOnStaff: on }),
  setLevel: (patch) => set((s) => ({ level: { ...s.level, ...patch } })),
  setCorrection: (trackId, patch) =>
    set((s) => {
      const next = { ...correctionOf(s, trackId), ...patch };
      next.pitchStrength = Math.max(0, Math.min(1, next.pitchStrength));
      next.timingStrength = Math.max(0, Math.min(1, next.timingStrength));
      return { corrections: { ...s.corrections, [trackId]: next } };
    }),
}));

/** Drop per-voice entries for deleted voices and level data for replaced takes. */
function prune() {
  const alive = new Set(useEditor.getState().project.tracks.map((t) => t.id));
  const recs = useMixer.getState().recordings;
  const s = useTools.getState();
  const keep = <T,>(obj: Record<string, T>, ok: (id: string, v: T) => boolean) => {
    const out: Record<string, T> = {};
    let changed = false;
    for (const [id, v] of Object.entries(obj)) {
      if (ok(id, v)) out[id] = v;
      else changed = true;
    }
    return changed ? out : obj;
  };
  const corrections = keep(s.corrections, (id) => alive.has(id));
  const levels = keep(s.levels, (id, v) => recs[id]?.id === v.recordingId);
  const jobs = keep(s.jobs, (id) => !!recs[id]);
  const scores = keep(s.scores, (id) => !!recs[id]);
  if (corrections !== s.corrections || levels !== s.levels || jobs !== s.jobs || scores !== s.scores) {
    useTools.setState({ corrections, levels, jobs, scores });
  }
}

useEditor.subscribe((s, prev) => {
  if (s.project.tracks !== prev.project.tracks) prune();
});
useMixer.subscribe((s, prev) => {
  if (s.recordings !== prev.recordings) prune();
});

if (import.meta.env.DEV) {
  (window as unknown as { __tools: typeof useTools }).__tools = useTools;
}
