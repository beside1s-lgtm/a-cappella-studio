import type {
  CorrectionStats,
  HarmonyRequest,
  HarmonyResult,
  MelodyExtractOptions,
  MelodyExtractResult,
} from '../types/dsp';
import type { CorrectNote } from './correct';

/** Messages between the UI thread (dsp/client.ts) and the DSP worker. */
export type WorkerJob =
  | {
      kind: 'melody';
      /** Mono mix; or the left channel when `right` is given. */
      pcm: Float32Array;
      /** Right channel: when present, the centre of the stereo mix is isolated first (vocal emphasis). */
      right?: Float32Array;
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
  | { kind: 'harmony'; request: HarmonyRequest }
  | { kind: 'suggest'; request: HarmonyRequest };

export type WorkerResult =
  | { kind: 'melody'; result: MelodyExtractResult }
  | { kind: 'level'; result: { activeRmsDb: number; peakDb: number } }
  | { kind: 'correct'; data: Float32Array; stats: CorrectionStats }
  | { kind: 'harmony'; result: HarmonyResult }
  | { kind: 'suggest'; chords: string[] };

export type WorkerReply =
  | { type: 'progress'; stage: string; value: number }
  | { type: 'done'; result: WorkerResult }
  | { type: 'error'; message: string };
