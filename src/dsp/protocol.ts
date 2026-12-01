import type {
  CorrectionStats,
  ScoredNote,
  HarmonyRequest,
  HarmonyResult,
  MelodyExtractOptions,
  MelodyExtractResult,
  StereoPan,
} from '../types/dsp';
import type { CorrectNote } from './correct';
import type { ScoreNoteInput } from './score';

/** Messages between the UI thread (dsp/client.ts) and the DSP worker. */
export type WorkerJob =
  | {
      kind: 'melody';
      /** Mono mix; or the left channel when `right` is given. */
      pcm: Float32Array;
      /** Right channel: when present, the stereo position `pan` is isolated first. */
      right?: Float32Array;
      pan?: StereoPan;
      sampleRate: number;
      options: MelodyExtractOptions;
    }
  | { kind: 'level'; pcm: Float32Array; sampleRate: number }
  | {
      kind: 'correct';
      pcm: Float32Array;
      sampleRate: number;
      notes: CorrectNote[];
      pitchStrength: number;
      timingStrength: number;
    }
  | { kind: 'score'; pcm: Float32Array; sampleRate: number; notes: ScoreNoteInput[]; pitched: boolean }
  | { kind: 'harmony'; request: HarmonyRequest }
  | { kind: 'suggest'; request: HarmonyRequest };

export type WorkerResult =
  | { kind: 'melody'; result: MelodyExtractResult }
  | { kind: 'level'; result: { activeRmsDb: number; peakDb: number } }
  | { kind: 'correct'; data: Float32Array; stats: CorrectionStats }
  | { kind: 'score'; notes: ScoredNote[]; extra: number }
  | { kind: 'harmony'; result: HarmonyResult }
  | { kind: 'suggest'; chords: string[] };

export type WorkerReply =
  | { type: 'progress'; stage: string; value: number }
  | { type: 'done'; result: WorkerResult }
  | { type: 'error'; message: string };
