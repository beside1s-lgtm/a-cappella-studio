/**
 * Stage 3 types: MP3 melody extraction, automatic harmony and take correction.
 *
 * Nothing here changes the score model (VoiceTrack / Measure / NoteEvent) or
 * VoiceRecording. Generated notes enter the score through the normal undoable
 * project update; correction results are derived audio kept in a runtime cache,
 * so the original take blob is never modified.
 */

/* ------------------------------------------------------------------ */
/* Take correction                                                     */
/* ------------------------------------------------------------------ */

/** Per-voice pitch / timing correction. Keyed by VoiceTrack.id. */
export interface VoiceCorrectionSettings {
  /** false plays the original take (non-destructive bypass). */
  enabled: boolean;
  /** 0..1 share of the pitch error (against the voice's score notes) that is removed. */
  pitchStrength: number;
  /** 0..1 share of the onset timing error that is removed. */
  timingStrength: number;
}

export const DEFAULT_CORRECTION: VoiceCorrectionSettings = {
  enabled: false,
  pitchStrength: 0.3,
  timingStrength: 0.3,
};

/** Cross-voice loudness matching and output protection. */
export interface LevelSettings {
  autoLevel: boolean;
  /** Target loudness of the active (non-silent) part of every take, in dBFS RMS. */
  targetDbfs: number;
  /** Brick-wall style limiter on the master output. */
  limiter: boolean;
}

export const DEFAULT_LEVEL: LevelSettings = { autoLevel: true, targetDbfs: -16, limiter: true };

/** Measured once per take (VoiceRecording.id). */
export interface TakeLevel {
  recordingId: string;
  activeRmsDb: number;
  peakDb: number;
}

/** Auto-level gain is limited to this many dB either way. */
export const MAX_LEVEL_GAIN_DB = 18;

export function levelGainDb(level: TakeLevel, targetDbfs: number): number {
  if (!Number.isFinite(level.activeRmsDb)) return 0;
  return Math.max(-MAX_LEVEL_GAIN_DB, Math.min(MAX_LEVEL_GAIN_DB, targetDbfs - level.activeRmsDb));
}

export interface CorrectionStats {
  notes: number;
  pitchCorrected: number;
  timingCorrected: number;
  /** Mean absolute pitch error before correction, in cents. */
  meanPitchErrorCents: number;
  /** Mean absolute onset error before correction, in ms. */
  meanTimingErrorMs: number;
}

/* ------------------------------------------------------------------ */
/* Take scoring                                                        */
/* ------------------------------------------------------------------ */

/** Result of grading one note of a take against the score. */
export interface ScoredNote {
  /** Written bar (index into project measures). */
  measure: number;
  /** Seconds in take time. */
  start: number;
  end: number;
  midi: number;
  /** 0..1 share of the note sung in tune; null when the voice has no pitch (samulnori). */
  pitch: number | null;
  /** 0..1 onset accuracy. */
  timing: number;
  /** Sung minus written pitch, semitones (octave-folded); null when nothing was sung. */
  deviation: number | null;
  /** Sung minus written onset, seconds; null when no onset was found. */
  onsetError: number | null;
}

export interface TakeScore {
  recordingId: string;
  /** Signature of the take / notes the score was computed for. */
  key: string;
  /** Duration-weighted pitch accuracy, 0..100 (null for unpitched voices). */
  pitchPct: number | null;
  /** Onset accuracy, 0..100. */
  timingPct: number;
  /** Overall grade 0..100: 75 % pitch + 25 % timing, or timing alone without pitch. */
  totalPct: number;
  notes: ScoredNote[];
  /** Per written bar: overall 0..1, or absent when the bar had no scored notes. */
  measures: Record<number, number>;
  /** Rhythm parts: strokes where the score has none (they lower the timing grade). */
  extraStrokes?: number;
}

export type ScoreJob =
  | { status: 'running'; progress: number; key: string }
  | { status: 'done'; key: string; result: TakeScore }
  | { status: 'error'; key: string; error: string };

export type JobStatus = 'idle' | 'queued' | 'running' | 'done' | 'error';

export interface CorrectionJob {
  status: JobStatus;
  /** 0..1 */
  progress: number;
  /** Settings signature the job (or its result) belongs to. */
  key: string;
  stats?: CorrectionStats;
  error?: string;
}

/* ------------------------------------------------------------------ */
/* Melody extraction                                                   */
/* ------------------------------------------------------------------ */

export interface MelodyExtractOptions {
  startSec: number;
  endSec: number;
  /** null detects the tempo; a number tracks beats at that quarter-note tempo. */
  fixedBpm: number | null;
  /** Quantize grid in ticks (96 per quarter): 48 = eighth, 24 = sixteenth. */
  gridTicks: number;
  minMidi: number;
  maxMidi: number;
  /**
   * 'lead' (default) follows the predominant line with smooth steps. 'bass'
   * leans on the fundamental (so a voice or instrument an octave up does not
   * pull the line) and allows octave leaps, as bass lines have.
   */
  profile?: 'lead' | 'bass';
}

/** Where in a stereo mix to listen before pitch tracking. */
export type StereoPan = 'centre' | 'left' | 'right';

/** A note on the tick grid; tick 0 is the first downbeat the extractor chose. */
export interface GridNote {
  startTick: number;
  endTick: number;
  midi: number;
  lyric?: string;
}

export interface MelodyExtractResult {
  bpm: number;
  notes: GridNote[];
  /** Major key that best fits the pitch histogram (key-signature name). */
  keyGuess: string;
  /** Seconds into the file where tick 0 lies. */
  originSec: number;
  analyzedSec: number;
  voicedRatio: number;
}

/* ------------------------------------------------------------------ */
/* Harmony                                                             */
/* ------------------------------------------------------------------ */

export type HarmonyRhythm = 'block' | 'pulse' | 'follow';
export type ExistingPolicy = 'overwrite' | 'skip';

export interface HarmonyVoiceSpec {
  trackId: string;
  name: string;
  /** Sounding MIDI range the generator keeps the part inside. */
  low: number;
  high: number;
}

export interface HarmonyRequest {
  /** Tonic pitch class of the major key signature. */
  tonicPc: number;
  /** Prefer flats when spelling chord names. */
  preferFlats: boolean;
  measureTicks: number;
  beatTicks: number;
  fromMeasure: number;
  /** Exclusive. */
  toMeasure: number;
  /** Chord slots per measure (1 or 2). */
  slotsPerMeasure: number;
  /** Chord text per slot (index from fromMeasure); empty means suggest. */
  chords: string[];
  melody: { low: number; high: number; notes: GridNote[] };
  voices: HarmonyVoiceSpec[];
  rhythm: HarmonyRhythm;
  syllable: string;
  copyLyrics: boolean;
}

export interface HarmonyResult {
  /** Final chord label per slot (user chords kept, empty slots filled). */
  chords: string[];
  voices: { trackId: string; notes: GridNote[] }[];
  warnings: string[];
}
