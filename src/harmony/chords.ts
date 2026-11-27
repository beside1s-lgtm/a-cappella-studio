/**
 * Chord symbols: parsing, naming and the diatonic candidates used for
 * suggestions. Pitch classes are 0..11 with C = 0.
 */

export type ChordQuality =
  | 'maj'
  | 'min'
  | 'dim'
  | 'aug'
  | '7'
  | 'maj7'
  | 'm7'
  | 'm7b5'
  | 'dim7'
  | 'sus2'
  | 'sus4'
  | '6'
  | 'm6'
  | 'add9';

export interface Chord {
  root: number;
  quality: ChordQuality;
  /** Slash bass, when different from the root. */
  bass?: number;
}

const INTERVALS: Record<ChordQuality, number[]> = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '6': [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  add9: [0, 4, 7, 2],
};

const SUFFIX: Record<ChordQuality, string> = {
  maj: '',
  min: 'm',
  dim: 'dim',
  aug: 'aug',
  '7': '7',
  maj7: 'maj7',
  m7: 'm7',
  m7b5: 'm7b5',
  dim7: 'dim7',
  sus2: 'sus2',
  sus4: 'sus4',
  '6': '6',
  m6: 'm6',
  add9: 'add9',
};

const QUALITY_ALIASES: [RegExp, ChordQuality][] = [
  [/^(maj7|M7|ma7)$/, 'maj7'],
  [/^(m7b5|min7b5)$/, 'm7b5'],
  [/^(m7|min7|-7)$/, 'm7'],
  [/^(dim7|o7)$/, 'dim7'],
  [/^(dim|o)$/, 'dim'],
  [/^(aug|\+)$/, 'aug'],
  [/^(m6|min6)$/, 'm6'],
  [/^(m|min|-)$/, 'min'],
  [/^(sus2)$/, 'sus2'],
  [/^(sus4|sus)$/, 'sus4'],
  [/^(add9|add2)$/, 'add9'],
  [/^7$/, '7'],
  [/^6$/, '6'],
  [/^(maj|M)?$/, 'maj'],
];

const NOTE_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

function parseNote(s: string): number | null {
  const m = /^([A-Ga-g])([#b]?)$/.exec(s);
  if (!m) return null;
  const base = NOTE_PC[m[1].toUpperCase()];
  return (base + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
}

/** Parses "C", "Am", "G7", "F#m7b5", "Bb/D", "Csus4" ... Returns null when not a chord. */
export function parseChord(text: string): Chord | null {
  const t = text.trim();
  if (!t) return null;
  const m = /^([A-Ga-g][#b]?)([^/]*)(?:\/([A-Ga-g][#b]?))?$/.exec(t);
  if (!m) return null;
  const root = parseNote(m[1]);
  if (root === null) return null;
  const q = QUALITY_ALIASES.find(([re]) => re.test(m[2]))?.[1];
  if (!q) return null;
  const chord: Chord = { root, quality: q };
  if (m[3]) {
    const bass = parseNote(m[3]);
    if (bass === null) return null;
    if (bass !== root) chord.bass = bass;
  }
  return chord;
}

export function chordPcs(c: Chord): number[] {
  return INTERVALS[c.quality].map((i) => (c.root + i) % 12);
}

export function chordName(c: Chord, preferFlats: boolean): string {
  const names = preferFlats ? FLAT : SHARP;
  return `${names[c.root]}${SUFFIX[c.quality]}${c.bass !== undefined ? `/${names[c.bass]}` : ''}`;
}

/** Chord tone roles relative to the root, used by the voicing rules. */
export function chordThird(c: Chord): number | null {
  const iv = INTERVALS[c.quality];
  const third = iv.find((i) => i === 3 || i === 4);
  return third === undefined ? null : (c.root + third) % 12;
}

export function chordSeventh(c: Chord): number | null {
  const iv = INTERVALS[c.quality];
  const sev = iv.find((i) => i === 9 || i === 10 || i === 11);
  return sev === undefined || c.quality === '6' || c.quality === 'm6' ? null : (c.root + sev) % 12;
}

export interface DiatonicCandidate {
  chord: Chord;
  degree: number;
  /** Prior preference (bigger is more common). */
  prior: number;
}

/** Diatonic triads of the major key plus V7. */
export function diatonicCandidates(tonicPc: number): DiatonicCandidate[] {
  const scale = [0, 2, 4, 5, 7, 9, 11];
  const qualities: ChordQuality[] = ['maj', 'min', 'min', 'maj', 'maj', 'min', 'dim'];
  const priors = [0.3, 0.1, -0.15, 0.2, 0.2, 0.1, -0.5];
  const out: DiatonicCandidate[] = scale.map((s, i) => ({
    chord: { root: (tonicPc + s) % 12, quality: qualities[i] },
    degree: i + 1,
    prior: priors[i],
  }));
  out.push({ chord: { root: (tonicPc + 7) % 12, quality: '7' }, degree: 5, prior: 0 });
  return out;
}
