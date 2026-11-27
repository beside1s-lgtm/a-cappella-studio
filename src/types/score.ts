/**
 * Core score data model for A Cappella Studio.
 *
 * ARCHITECTURE NOTE: VoiceTrack, Measure and NoteEvent are the contract shared by
 * the renderer, the input engine and future stage 2-4 modules (audio, DSP, export).
 * Changing their shape requires an impact review and approval first
 * (see SESSION_HANDOVER.md).
 *
 * Conventions:
 * - All pitches are stored as SOUNDING pitch. Display transposition (e.g. the
 *   octave shift of a treble_8vb clef) is applied only at render time.
 * - Every track holds exactly `ScoreProject.measureCount` measures; measure N of
 *   every track describes the same bar of music.
 * - State is updated immutably so that unchanged measures keep object identity,
 *   which lets the renderer skip them.
 */

export const SCHEMA_VERSION = 1;

export type Step = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';

/** Chromatic alteration: -2 double flat ... +2 double sharp. */
export type Alter = -2 | -1 | 0 | 1 | 2;

export interface Pitch {
  step: Step;
  /** Scientific pitch notation octave (C4 = middle C). */
  octave: number;
  alter: Alter;
}

/** Duration values, NWC-style keys 1..6 map to w..32. */
export type DurationValue = 'w' | 'h' | 'q' | '8' | '16' | '32';

/**
 * treble_8vb and bass_8vb sound an octave below the written notes (tenor voice,
 * double bass). alto is the C clef on the middle line (viola).
 */
export type ClefType = 'treble' | 'treble_8vb' | 'alto' | 'bass' | 'bass_8vb' | 'percussion';

export type NoteEventKind = 'note' | 'rest';

export interface NoteEvent {
  id: string;
  kind: NoteEventKind;
  /** Present when kind === 'note'. */
  pitch?: Pitch;
  duration: DurationValue;
  dots: 0 | 1 | 2;
  /** Tie from this note to the next note event of the same track. */
  tieToNext?: boolean;
  /**
   * Slur marks: a slur runs from a note with slurStart to the next note with
   * slurEnd in the same track (across bars allowed). One note may end one
   * slur and start the next. Unpaired marks are ignored.
   */
  slurStart?: boolean;
  slurEnd?: boolean;
  /** Single lyric syllable attached to this note. */
  lyric?: string;
}

export interface Measure {
  id: string;
  events: NoteEvent[];
}

export type VoicePreset =
  | 'soprano'
  | 'soprano2'
  | 'alto'
  | 'tenor'
  | 'lead'
  | 'baritone'
  | 'baritone2'
  | 'bass'
  | 'vocal_percussion'
  // Instrumental ensemble (orchestra mode)
  | 'flute'
  | 'oboe'
  | 'clarinet'
  | 'bassoon'
  | 'horn'
  | 'trumpet'
  | 'trombone'
  | 'tuba'
  | 'timpani'
  | 'violin1'
  | 'violin2'
  | 'viola'
  | 'cello'
  | 'contrabass'
  | 'custom';

/** Recommended singing range in MIDI note numbers (sounding). */
export interface VocalRange {
  low: number;
  high: number;
}

export interface VoiceTrack {
  id: string;
  name: string;
  preset: VoicePreset;
  clef: ClefType;
  /** null disables range checking (e.g. vocal percussion). */
  range: VocalRange | null;
  /**
   * Guide sound as a General MIDI program (0-127, e.g. 52 Choir Aahs, 73 Flute).
   * Absent means automatic: chosen from the voice preset (lib/instruments.ts).
   * Optional, so files from before this field load unchanged (schema 1).
   */
  instrument?: number;
  measures: Measure[];
}

export interface TimeSignature {
  beats: number;
  beatValue: 2 | 4 | 8;
}

/** Major key name as understood by VexFlow (C, G, D, F, Bb, ...). */
export type KeySignature =
  | 'Cb' | 'Gb' | 'Db' | 'Ab' | 'Eb' | 'Bb' | 'F'
  | 'C'
  | 'G' | 'D' | 'A' | 'E' | 'B' | 'F#' | 'C#';

/** a cappella choir (default) or instrumental ensemble / orchestra. */
export type ProjectMode = 'acappella' | 'orchestra';

export interface ScoreProject {
  schemaVersion: number;
  id: string;
  /** Absent means 'acappella' (files from before this field, schema 1). */
  mode?: ProjectMode;
  title: string;
  composer: string;
  /** Arranger credit, printed at the top right of the score. Optional. */
  arranger?: string;
  tempo: number;
  timeSignature: TimeSignature;
  keySignature: KeySignature;
  measureCount: number;
  tracks: VoiceTrack[];
}
