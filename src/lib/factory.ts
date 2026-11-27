import {
  SCHEMA_VERSION,
  type ClefType,
  type DurationValue,
  type Measure,
  type NoteEvent,
  type Pitch,
  type ScoreProject,
  type Step,
  type VocalRange,
  type VoicePreset,
  type VoiceTrack,
} from '../types/score';
import { t as tr } from '../i18n';

let counter = 0;
export function uid(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export interface PresetDefinition {
  preset: VoicePreset;
  name: string;
  clef: ClefType;
  range: VocalRange | null;
}

/** Recommended ranges are sounding MIDI numbers (C4 = 60). */
export const VOICE_PRESETS: Record<Exclude<VoicePreset, 'custom'>, PresetDefinition> = {
  soprano: { preset: 'soprano', name: 'Soprano', clef: 'treble', range: { low: 60, high: 81 } },
  soprano2: { preset: 'soprano2', name: 'Soprano 2', clef: 'treble', range: { low: 57, high: 77 } },
  alto: { preset: 'alto', name: 'Alto', clef: 'treble', range: { low: 55, high: 74 } },
  lead: { preset: 'lead', name: 'Lead', clef: 'treble', range: { low: 55, high: 79 } },
  tenor: { preset: 'tenor', name: 'Tenor', clef: 'treble_8vb', range: { low: 48, high: 69 } },
  baritone: { preset: 'baritone', name: 'Baritone', clef: 'bass', range: { low: 43, high: 65 } },
  baritone2: { preset: 'baritone2', name: 'Baritone 2', clef: 'bass', range: { low: 41, high: 62 } },
  bass: { preset: 'bass', name: 'Bass', clef: 'bass', range: { low: 40, high: 62 } },
  vocal_percussion: { preset: 'vocal_percussion', name: 'Vocal Percussion', clef: 'percussion', range: null },
  // Instruments: practical sounding ranges, concert-pitch notation.
  flute: { preset: 'flute', name: 'Flute', clef: 'treble', range: { low: 60, high: 96 } },
  oboe: { preset: 'oboe', name: 'Oboe', clef: 'treble', range: { low: 58, high: 91 } },
  clarinet: { preset: 'clarinet', name: 'Clarinet', clef: 'treble', range: { low: 50, high: 89 } },
  bassoon: { preset: 'bassoon', name: 'Bassoon', clef: 'bass', range: { low: 34, high: 75 } },
  horn: { preset: 'horn', name: 'Horn', clef: 'treble', range: { low: 41, high: 77 } },
  trumpet: { preset: 'trumpet', name: 'Trumpet', clef: 'treble', range: { low: 54, high: 82 } },
  trombone: { preset: 'trombone', name: 'Trombone', clef: 'bass', range: { low: 40, high: 72 } },
  tuba: { preset: 'tuba', name: 'Tuba', clef: 'bass', range: { low: 28, high: 65 } },
  timpani: { preset: 'timpani', name: 'Timpani', clef: 'bass', range: { low: 38, high: 57 } },
  violin1: { preset: 'violin1', name: 'Violin I', clef: 'treble', range: { low: 55, high: 100 } },
  violin2: { preset: 'violin2', name: 'Violin II', clef: 'treble', range: { low: 55, high: 93 } },
  viola: { preset: 'viola', name: 'Viola', clef: 'alto', range: { low: 48, high: 88 } },
  cello: { preset: 'cello', name: 'Cello', clef: 'bass', range: { low: 36, high: 76 } },
  // Double bass sounds an octave below the written notes, as in any concert score.
  contrabass: { preset: 'contrabass', name: 'Contrabass', clef: 'bass_8vb', range: { low: 28, high: 67 } },
  // Samulnori: grid notation, strokes stored as codes (samulnori/strokes.ts).
  kkwaenggwari: { preset: 'kkwaenggwari', name: 'Kkwaenggwari', clef: 'percussion', range: null },
  jing: { preset: 'jing', name: 'Jing', clef: 'percussion', range: null },
  janggu: { preset: 'janggu', name: 'Janggu', clef: 'percussion', range: null },
  buk: { preset: 'buk', name: 'Buk', clef: 'percussion', range: null },
};

type Preset = Exclude<VoicePreset, 'custom'>;

/** Standard orchestral score order: woodwinds, brass, percussion, strings. */
export const ORCHESTRA_ORDER: Preset[] = [
  'flute', 'oboe', 'clarinet', 'bassoon', 'horn', 'trumpet', 'trombone', 'tuba', 'timpani',
  'violin1', 'violin2', 'viola', 'cello', 'contrabass',
];

export const INSTRUMENT_PRESETS = new Set<VoicePreset>(ORCHESTRA_ORDER);

export function isInstrumentPreset(p: VoicePreset): boolean {
  return INSTRUMENT_PRESETS.has(p);
}

/** Starting line-ups for a new ensemble project. Names are i18n keys. */
export const ENSEMBLE_TEMPLATES: { id: string; name: string; parts: Preset[] }[] = [
  { id: 'strings', name: 'String orchestra', parts: ['violin1', 'violin2', 'viola', 'cello', 'contrabass'] },
  { id: 'quartet', name: 'String quartet', parts: ['violin1', 'violin2', 'viola', 'cello'] },
  { id: 'winds', name: 'Wind quintet', parts: ['flute', 'oboe', 'clarinet', 'horn', 'bassoon'] },
  { id: 'brass', name: 'Brass quintet', parts: ['trumpet', 'trumpet', 'horn', 'trombone', 'tuba'] },
  {
    id: 'chamber',
    name: 'Chamber orchestra',
    parts: ['flute', 'oboe', 'clarinet', 'bassoon', 'horn', 'trumpet', 'timpani', 'violin1', 'violin2', 'viola', 'cello', 'contrabass'],
  },
  {
    id: 'full',
    name: 'Full orchestra',
    parts: [
      'flute', 'flute', 'oboe', 'oboe', 'clarinet', 'clarinet', 'bassoon', 'bassoon',
      'horn', 'horn', 'trumpet', 'trumpet', 'trombone', 'tuba', 'timpani',
      'violin1', 'violin2', 'viola', 'cello', 'contrabass',
    ],
  },
];

/**
 * Where a new part goes: an instrument joins its family in score order
 * (after the last part of the same or an earlier instrument); voices go last.
 */
export function insertIndexFor(tracks: VoiceTrack[], preset: VoicePreset): number {
  // Samulnori parts keep kkwaenggwari, jing, janggu, buk order; instruments keep score order.
  const order = SAMUL_PARTS.includes(preset as Preset) ? SAMUL_PARTS : ORCHESTRA_ORDER;
  const rank = order.indexOf(preset as Preset);
  if (rank < 0) return tracks.length;
  for (let i = tracks.length - 1; i >= 0; i--) {
    const r = order.indexOf(tracks[i].preset as Preset);
    if (r >= 0 && r <= rank) return i + 1;
  }
  const firstLater = tracks.findIndex((t) => order.indexOf(t.preset as Preset) > rank);
  return firstLater >= 0 ? firstLater : tracks.length;
}

/** Part names for a line-up: repeated instruments are numbered (Flute 1, Flute 2). */
export function numberedNames(parts: Preset[], name: (p: Preset) => string): string[] {
  const total = new Map<Preset, number>();
  for (const p of parts) total.set(p, (total.get(p) ?? 0) + 1);
  const seen = new Map<Preset, number>();
  return parts.map((p) => {
    const n = (seen.get(p) ?? 0) + 1;
    seen.set(p, n);
    return total.get(p)! > 1 ? `${name(p)} ${n}` : name(p);
  });
}

export const DEFAULT_PRESETS: Exclude<VoicePreset, 'custom'>[] = ['soprano', 'alto', 'tenor', 'baritone', 'bass'];

export const ADDABLE_PRESETS: Exclude<VoicePreset, 'custom'>[] = [
  'lead',
  'soprano2',
  'baritone2',
  'vocal_percussion',
  'soprano',
  'alto',
  'tenor',
  'baritone',
  'bass',
];

export function createMeasure(events: NoteEvent[] = []): Measure {
  return { id: uid('m'), events };
}

export function createTrack(def: PresetDefinition, measureCount: number, nameOverride?: string): VoiceTrack {
  return {
    id: uid('trk'),
    name: nameOverride ?? def.name,
    preset: def.preset,
    clef: def.clef,
    range: def.range ? { ...def.range } : null,
    measures: Array.from({ length: measureCount }, () => createMeasure()),
  };
}

export function createCustomTrack(name: string, measureCount: number): VoiceTrack {
  return createTrack({ preset: 'custom', name, clef: 'treble', range: { low: 55, high: 77 } }, measureCount, name);
}

export function createNote(pitch: Pitch, duration: DurationValue, extra: Partial<NoteEvent> = {}): NoteEvent {
  return { id: uid('n'), kind: 'note', pitch: { ...pitch }, duration, dots: 0, ...extra };
}

export function createRest(duration: DurationValue): NoteEvent {
  return { id: uid('r'), kind: 'rest', duration, dots: 0 };
}

/* ------------------------------------------------------------------ */
/* Demo content                                                        */
/* ------------------------------------------------------------------ */

function p(name: string): Pitch {
  const step = name[0] as Step;
  const octave = Number(name.slice(-1));
  const accidental = name.slice(1, -1);
  const alter = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0;
  return { step, octave, alter };
}

function line(spec: string, lyrics: string[] = []): NoteEvent[] {
  let li = 0;
  return spec
    .trim()
    .split(/\s+/)
    .map((token) => {
      const [pitchPart, durPart] = token.split(':');
      const dotted = durPart.endsWith('.');
      const duration = durPart.replace('.', '') as DurationValue;
      if (pitchPart === 'r') return { ...createRest(duration), dots: dotted ? 1 : 0 } as NoteEvent;
      const lyric = lyrics[li++];
      return createNote(p(pitchPart), duration, { dots: dotted ? 1 : 0, lyric: lyric || undefined });
    });
}

/** Two short bars per voice so the initial screen shows real notation. */
const DEMO: Record<string, [string, string[]][]> = {
  soprano: [
    ['E5:q D5:q C5:h', ['Sing', 'a', 'song']],
    ['D5:q. E5:8 D5:h', ['of', 'the', 'night']],
  ],
  alto: [
    ['C5:q B4:q G4:h', ['Sing', 'a', 'song']],
    ['B4:q. C5:8 B4:h', ['of', 'the', 'night']],
  ],
  tenor: [
    ['G4:q G4:q E4:h', ['Sing', 'a', 'song']],
    ['G4:q. G4:8 G4:h', ['of', 'the', 'night']],
  ],
  baritone: [
    ['E4:q D4:q C4:h', ['doo', 'doo', 'wah']],
    ['D4:h F4:h', ['doo', 'wah']],
  ],
  bass: [
    ['C3:h C3:h', ['dm', 'dm']],
    ['G2:h G2:h', ['dm', 'dm']],
  ],
};

/** A new, empty instrumental ensemble project from a template line-up. */
export function createEnsembleProject(templateId: string, measureCount = 8): ScoreProject {
  const tpl = ENSEMBLE_TEMPLATES.find((t) => t.id === templateId) ?? ENSEMBLE_TEMPLATES[0];
  const names = numberedNames(tpl.parts, (p) => tr(VOICE_PRESETS[p].name));
  return {
    schemaVersion: SCHEMA_VERSION,
    id: uid('prj'),
    mode: 'orchestra',
    title: tr('Untitled Score'),
    composer: '',
    tempo: 96,
    timeSignature: { beats: 4, beatValue: 4 },
    keySignature: 'C',
    measureCount,
    tracks: tpl.parts.map((p, i) => createTrack(VOICE_PRESETS[p], measureCount, names[i])),
  };
}

/**
 * Samulnori row frames (jangdan length). A cell is an eighth note: three-cell
 * beats use x/8, two-cell beats x/4. Names are i18n keys.
 */
export const SAMUL_FRAMES: { id: string; name: string; ts: { beats: number; beatValue: 4 | 8 } }[] = [
  { id: '3x4', name: '3-cell beats x 4 (12 cells)', ts: { beats: 12, beatValue: 8 } },
  { id: '3x2', name: '3-cell beats x 2 (6 cells)', ts: { beats: 6, beatValue: 8 } },
  { id: '3x3', name: '3-cell beats x 3 (9 cells)', ts: { beats: 9, beatValue: 8 } },
  { id: '3x6', name: '3-cell beats x 6 (18 cells)', ts: { beats: 18, beatValue: 8 } },
  { id: '2x4', name: '2-cell beats x 4 (8 cells)', ts: { beats: 4, beatValue: 4 } },
  { id: '2x6', name: '2-cell beats x 6 (12 cells)', ts: { beats: 6, beatValue: 4 } },
  { id: '2x8', name: '2-cell beats x 8 (16 cells)', ts: { beats: 8, beatValue: 4 } },
];

export const SAMUL_PARTS: Preset[] = ['kkwaenggwari', 'jing', 'janggu', 'buk'];

/** A new, empty samulnori project: four instruments, empty rows of the chosen frame. */
export function createSamulProject(frameId: string, measureCount = 8): ScoreProject {
  const frame = SAMUL_FRAMES.find((f) => f.id === frameId) ?? SAMUL_FRAMES[0];
  // Tempo is stored in quarter notes; about 90 beats a minute for either beat size.
  const tempo = frame.ts.beatValue === 8 ? 135 : 90;
  return {
    schemaVersion: SCHEMA_VERSION,
    id: uid('prj'),
    mode: 'samulnori',
    title: tr('Untitled Score'),
    composer: '',
    tempo,
    timeSignature: { ...frame.ts },
    keySignature: 'C',
    measureCount,
    tracks: SAMUL_PARTS.map((p) => createTrack(VOICE_PRESETS[p], measureCount, tr(VOICE_PRESETS[p].name))),
  };
}

export function createDefaultProject(measureCount = 8, withDemo = true): ScoreProject {
  const tracks = DEFAULT_PRESETS.map((key) => {
    const track = createTrack(VOICE_PRESETS[key], measureCount, tr(VOICE_PRESETS[key].name));
    const demo = withDemo ? DEMO[key] : undefined;
    if (demo) {
      demo.forEach(([spec, lyrics], i) => {
        // Tenor is written in sounding pitch; demo specs above are written pitch for readability.
        const events = line(spec, lyrics).map((e) =>
          key === 'tenor' && e.pitch ? { ...e, pitch: { ...e.pitch, octave: e.pitch.octave - 1 } } : e,
        );
        track.measures[i] = createMeasure(events);
      });
    }
    return track;
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    id: uid('prj'),
    title: tr('Untitled Arrangement'),
    composer: '',
    tempo: 84,
    timeSignature: { beats: 4, beatValue: 4 },
    keySignature: 'C',
    measureCount,
    tracks,
  };
}
