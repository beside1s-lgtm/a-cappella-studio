/**
 * Core score data model for School Score Studio.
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
  /** Single lyric syllable attached to this note (samulnori: chant word under a cell, also an empty one). */
  lyric?: string;
  /**
   * Samulnori mode only (all optional, schema 1). grace: a small ornament
   * stroke written just before this stroke (stroke code like pitch, takes no
   * time). shade: grey cell (gungchae part); rests may be shaded too.
   * accent: mark above the cell, 'up' = filled up triangle, 'down' = down triangle.
   */
  grace?: Pitch;
  shade?: boolean;
  accent?: 'up' | 'down';
  /**
   * Staff modes (a cappella, ensemble): emphasis of this one note. accent = '>',
   * sf / sfz = suddenly strong, fp = strong then at once soft. Optional, schema 1.
   */
  stress?: NoteStress;
  /**
   * Staff modes, notes and rests: fermata (held longer, everyone together) and
   * caesura // after the event (everyone stops briefly, then goes on). Optional, schema 1.
   */
  fermata?: boolean;
  caesura?: boolean;
}

/** Note emphasis marks of the staff modes. */
export type NoteStress = 'accent' | 'sf' | 'sfz' | 'fp';

/** Dynamic levels, soft to loud. */
export type DynamicLevel = 'ppp' | 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff' | 'fff';

/** Gradual change over a whole bar; neighbouring bars with the same kind form one wedge. */
export type Hairpin = 'cresc' | 'dim';

/**
 * Staff modes: dynamics of one bar of one part. `level` is written at the start
 * of the bar and holds until the next level. `hairpin` covers the whole bar.
 */
export interface MeasureDynamics {
  level?: DynamicLevel;
  hairpin?: Hairpin;
}

/** Samulnori dynamics badge: dae (strong), jung (medium), so (soft). */
export type SamulDynamic = 'dae' | 'jung' | 'so';

/** Samulnori marks of one row (measure) of one instrument. */
export interface MeasureMarks {
  /** Badges written above the row; tick = position inside the measure. */
  dynamics?: { tick: number; level: SamulDynamic }[];
  /** Repeat count written after the row (x2, x4). Display only. */
  repeat?: number;
  /** Short note written after the row. */
  note?: string;
}

export interface Measure {
  id: string;
  events: NoteEvent[];
  /** Samulnori mode only. */
  marks?: MeasureMarks;
  /** Staff modes only: dynamics of this bar (optional, schema 1). */
  dyn?: MeasureDynamics;
  /** Staff modes only: Solo / Tutti written above this part at the start of the bar. */
  cue?: PartCue;
}

/** Solo: this part plays alone; Tutti: everyone plays again. */
export type PartCue = 'solo' | 'tutti';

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
  // Samulnori
  | 'kkwaenggwari'
  | 'jing'
  | 'janggu'
  | 'buk'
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

/** a cappella choir (default), instrumental ensemble / orchestra, or samulnori grid score. */
export type ProjectMode = 'acappella' | 'orchestra' | 'samulnori';

/**
 * Samulnori: a named passage (garak) starting at a measure. Display only;
 * playback uses the project tempo and time signature.
 */
export interface SamulSection {
  /** First measure (row) of the passage. */
  measure: number;
  /** Jangdan name written at the head of the passage, e.g. "휘모리", "자진모리". Optional. */
  jangdan?: string;
  title: string;
  /** Tempo text after the tempo box, e.g. "100" or "45 ~ 80". Empty: from the project tempo. */
  tempoText?: string;
  /** Marks under the title, e.g. "x ban <|". */
  marks?: string;
  /** Cells per beat for every beat of a row; must add up to the row length. Absent: from the time signature. */
  groups?: number[];
}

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
  /** Samulnori mode only: passages (garak), sorted by measure. */
  sections?: SamulSection[];
  /**
   * Staff modes only: repeat and jump marks, keyed by bar index (0-based).
   * They apply to every part of that bar. Optional, schema 1.
   */
  repeats?: Record<number, BarRepeat>;
  /**
   * Staff modes only: rehearsal marks ("A", "B", "Verse") in a box above the
   * score at the start of a bar, keyed by bar index. Optional, schema 1.
   */
  rehearsal?: Record<number, string>;
}

/** Jump written at the end of a bar: back to the start (D.C.) or to the segno (D.S.). */
export type RepeatJump = 'dc' | 'ds';

/**
 * Repeat and jump marks of one bar (all parts). Playback follows them
 * (lib/repeats.ts); after a D.C. / D.S. jump the plain repeats are ignored and
 * the last ending is taken.
 */
export interface BarRepeat {
  /** Start repeat |: at the start of the bar. */
  start?: boolean;
  /** End repeat :| at the end of the bar: back to the last |: (or the start). */
  end?: boolean;
  /** How often the repeated passage is played in all (2 when absent). */
  times?: number;
  /** Ending bracket number (1., 2., 3.). Neighbouring bars with the same number share one bracket. */
  ending?: number;
  /** Segno sign at the start of the bar (target of D.S.). */
  segno?: boolean;
  /** Coda sign at the start of the bar (where To Coda jumps to). */
  coda?: boolean;
  /** Fine at the end of the bar: the piece ends here after a D.C. / D.S. */
  fine?: boolean;
  /** To Coda at the end of the bar: after a D.C. / D.S. jump to the coda sign. */
  toCoda?: boolean;
  /** D.C. or D.S. at the end of the bar. */
  jump?: RepeatJump;
}
