import type {
  Alter,
  ClefType,
  DurationValue,
  KeySignature,
  Measure,
  NoteEvent,
  Pitch,
  Step,
  TimeSignature,
} from '../types/score';

export const STEPS: Step[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const STEP_SEMITONES: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/* ------------------------------------------------------------------ */
/* Pitch math                                                          */
/* ------------------------------------------------------------------ */

export function pitchToMidi(p: Pitch): number {
  return (p.octave + 1) * 12 + STEP_SEMITONES[p.step] + p.alter;
}

/** Diatonic index: C0 = 0, D0 = 1 ... used for staff-step movement. */
function diatonicIndex(p: Pitch): number {
  return p.octave * 7 + STEPS.indexOf(p.step);
}

export function shiftDiatonic(p: Pitch, steps: number, key: KeySignature): Pitch {
  const idx = diatonicIndex(p) + steps;
  const octave = Math.floor(idx / 7);
  const step = STEPS[((idx % 7) + 7) % 7];
  return { step, octave, alter: keyAlterFor(key, step) };
}

export function shiftOctave(p: Pitch, octaves: number): Pitch {
  return { ...p, octave: p.octave + octaves };
}

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${SHARP_NAMES[midi % 12]}${octave}`;
}

export function pitchToName(p: Pitch): string {
  const acc = p.alter === 1 ? '#' : p.alter === 2 ? '##' : p.alter === -1 ? 'b' : p.alter === -2 ? 'bb' : '';
  return `${p.step}${acc}${p.octave}`;
}

/* ------------------------------------------------------------------ */
/* Key signatures                                                      */
/* ------------------------------------------------------------------ */

const SHARP_ORDER: Step[] = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER: Step[] = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

export const KEY_FIFTHS: Record<KeySignature, number> = {
  Cb: -7, Gb: -6, Db: -5, Ab: -4, Eb: -3, Bb: -2, F: -1,
  C: 0,
  G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7,
};

export const KEY_OPTIONS = Object.keys(KEY_FIFTHS) as KeySignature[];

const keyCache = new Map<KeySignature, Record<Step, Alter>>();

export function keyAlterMap(key: KeySignature): Record<Step, Alter> {
  const cached = keyCache.get(key);
  if (cached) return cached;
  const map: Record<Step, Alter> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  const fifths = KEY_FIFTHS[key];
  if (fifths > 0) SHARP_ORDER.slice(0, fifths).forEach((s) => (map[s] = 1));
  if (fifths < 0) FLAT_ORDER.slice(0, -fifths).forEach((s) => (map[s] = -1));
  keyCache.set(key, map);
  return map;
}

export function keyAlterFor(key: KeySignature, step: Step): Alter {
  return keyAlterMap(key)[step];
}

/* ------------------------------------------------------------------ */
/* Durations                                                           */
/* ------------------------------------------------------------------ */

/** Ticks per quarter note. Chosen so that a double-dotted 32nd is integral. */
export const TICKS_PER_QUARTER = 96;

const BASE_TICKS: Record<DurationValue, number> = {
  w: 384,
  h: 192,
  q: 96,
  '8': 48,
  '16': 24,
  '32': 12,
};

export const DURATION_ORDER: DurationValue[] = ['w', 'h', 'q', '8', '16', '32'];

export const DURATION_LABEL: Record<DurationValue, string> = {
  w: '1/1',
  h: '1/2',
  q: '1/4',
  '8': '1/8',
  '16': '1/16',
  '32': '1/32',
};

/** NWC-style number keys: 1 whole ... 6 thirty-second. */
export const DURATION_KEYS: Record<string, DurationValue> = {
  '1': 'w',
  '2': 'h',
  '3': 'q',
  '4': '8',
  '5': '16',
  '6': '32',
};

export function eventTicks(e: Pick<NoteEvent, 'duration' | 'dots'>): number {
  const base = BASE_TICKS[e.duration];
  if (e.dots === 1) return base * 1.5;
  if (e.dots === 2) return base * 1.75;
  return base;
}

export function measureCapacity(ts: TimeSignature): number {
  return ts.beats * TICKS_PER_QUARTER * (4 / ts.beatValue);
}

export function measureTicks(m: Measure): number {
  let t = 0;
  for (const e of m.events) t += eventTicks(e);
  return t;
}

/* ------------------------------------------------------------------ */
/* Clefs                                                               */
/* ------------------------------------------------------------------ */

export const CLEF_OPTIONS: { value: ClefType; label: string }[] = [
  { value: 'treble', label: 'Treble clef' },
  { value: 'treble_8vb', label: 'Treble 8vb clef' },
  { value: 'alto', label: 'Alto clef' },
  { value: 'bass', label: 'Bass clef' },
  { value: 'bass_8vb', label: 'Bass 8vb clef' },
  { value: 'percussion', label: 'Percussion clef' },
];

/** Octaves added to sounding pitch to obtain written pitch. */
export function clefWrittenOctaveShift(clef: ClefType): number {
  return clef === 'treble_8vb' || clef === 'bass_8vb' ? 1 : 0;
}

export function defaultCursorPitch(clef: ClefType): Pitch {
  switch (clef) {
    case 'bass':
      return { step: 'D', octave: 3, alter: 0 };
    case 'treble_8vb':
      return { step: 'G', octave: 3, alter: 0 };
    case 'alto':
      return { step: 'C', octave: 4, alter: 0 };
    case 'bass_8vb':
      return { step: 'D', octave: 2, alter: 0 };
    case 'percussion':
      return { step: 'C', octave: 5, alter: 0 };
    default:
      return { step: 'G', octave: 4, alter: 0 };
  }
}

export function isOutOfRange(e: NoteEvent, range: { low: number; high: number } | null): boolean {
  if (!range || e.kind !== 'note' || !e.pitch) return false;
  const m = pitchToMidi(e.pitch);
  return m < range.low || m > range.high;
}
