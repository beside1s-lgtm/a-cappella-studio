import {
  SCHEMA_VERSION,
  type Alter,
  type BarRepeat,
  type ClefType,
  type DurationValue,
  type KeySignature,
  type DynamicLevel,
  type Measure,
  type MeasureDynamics,
  type MeasureMarks,
  type NoteStress,
  type NoteEvent,
  type Pitch,
  type SamulDynamic,
  type SamulSection,
  type ScoreProject,
  type Step,
  type VoicePreset,
  type VoiceTrack,
} from '../types/score';
import { createMeasure, uid } from './factory';
import { KEY_FIFTHS } from './music';
import { cleanBarRepeat } from './repeats';
import { t as tr } from '../i18n';

/** File envelope so other JSON files are rejected with a clear message. */
const FILE_FORMAT = 'acappella-studio-project';
export const FILE_EXTENSION = '.acs.json';
const AUTOSAVE_KEY = 'acs.autosave.v1';

export class ProjectFileError extends Error {}

/* ------------------------------------------------------------------ */
/* Serialize                                                           */
/* ------------------------------------------------------------------ */

export function serializeProject(project: ScoreProject): string {
  return JSON.stringify({ format: FILE_FORMAT, savedAt: new Date().toISOString(), project }, null, 2);
}

/* ------------------------------------------------------------------ */
/* Parse + validate                                                    */
/* ------------------------------------------------------------------ */

const STEPS: Step[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const DURATIONS: DurationValue[] = ['w', 'h', 'q', '8', '16', '32'];
const CLEFS: ClefType[] = ['treble', 'treble_8vb', 'alto', 'bass', 'bass_8vb', 'percussion'];
const PRESETS: VoicePreset[] = [
  'soprano', 'soprano2', 'alto', 'tenor', 'lead', 'baritone', 'baritone2', 'bass', 'vocal_percussion', 'custom',
  'flute', 'oboe', 'clarinet', 'bassoon', 'horn', 'trumpet', 'trombone', 'tuba', 'timpani',
  'violin1', 'violin2', 'viola', 'cello', 'contrabass',
  'kkwaenggwari', 'jing', 'janggu', 'buk',
];
const DYNAMICS: SamulDynamic[] = ['dae', 'jung', 'so'];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
const int = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback;

function fail(path: string, msg: string): never {
  throw new ProjectFileError(`${path}: ${msg}`);
}

const LEVELS: DynamicLevel[] = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'];
const STRESSES: NoteStress[] = ['accent', 'sf', 'sfz', 'fp'];

function parsePitch(v: unknown, path: string): Pitch {
  if (!isObj(v)) fail(path, tr('pitch missing'));
  if (!STEPS.includes(v.step as Step)) fail(path, tr('invalid pitch step'));
  return {
    step: v.step as Step,
    octave: int(v.octave, 4, 0, 9),
    alter: int(v.alter, 0, -2, 2) as Alter,
  };
}

function parseEvent(v: unknown, path: string): NoteEvent {
  if (!isObj(v)) fail(path, tr('event is not an object'));
  const kind = v.kind === 'rest' ? 'rest' : v.kind === 'note' ? 'note' : fail(path, tr('invalid event kind'));
  if (!DURATIONS.includes(v.duration as DurationValue)) fail(path, tr('invalid duration'));
  const e: NoteEvent = {
    id: str(v.id, uid(kind === 'note' ? 'n' : 'r')),
    kind,
    duration: v.duration as DurationValue,
    dots: int(v.dots, 0, 0, 2) as 0 | 1 | 2,
  };
  if (kind === 'note') {
    e.pitch = parsePitch(v.pitch, path);
    if (v.tieToNext === true) e.tieToNext = true;
    if (v.slurStart === true) e.slurStart = true;
    if (v.slurEnd === true) e.slurEnd = true;
    if (isObj(v.grace) && STEPS.includes(v.grace.step as Step)) e.grace = parsePitch(v.grace, path);
    if (v.accent === 'up' || v.accent === 'down') e.accent = v.accent;
    if (STRESSES.includes(v.stress as NoteStress)) e.stress = v.stress as NoteStress;
  }
  // Lyrics are kept on rests as well: samulnori chant words may sit under an empty cell.
  if (typeof v.lyric === 'string' && v.lyric.trim()) e.lyric = v.lyric;
  if (v.shade === true) e.shade = true;
  if (v.fermata === true) e.fermata = true;
  if (v.caesura === true) e.caesura = true;
  return e;
}

function parseMeasure(v: unknown, path: string): Measure {
  if (!isObj(v) || !Array.isArray(v.events)) fail(path, tr('measure has no events list'));
  const m: Measure = {
    id: str(v.id, uid('m')),
    events: v.events.map((e, i) => parseEvent(e, `${path}.events[${i}]`)),
  };
  if (isObj(v.marks)) {
    const marks: MeasureMarks = {};
    if (Array.isArray(v.marks.dynamics)) {
      const list = v.marks.dynamics
        .filter((d): d is Obj => isObj(d) && DYNAMICS.includes(d.level as SamulDynamic))
        .map((d) => ({ tick: int(d.tick, 0, 0, 100_000), level: d.level as SamulDynamic }));
      if (list.length) marks.dynamics = list;
    }
    const repeat = int(v.marks.repeat, 0, 0, 999);
    if (repeat > 1) marks.repeat = repeat;
    if (typeof v.marks.note === 'string' && v.marks.note.trim()) marks.note = v.marks.note;
    if (Object.keys(marks).length) m.marks = marks;
  }
  if (isObj(v.dyn)) {
    const dyn: MeasureDynamics = {};
    if (LEVELS.includes(v.dyn.level as DynamicLevel)) dyn.level = v.dyn.level as DynamicLevel;
    if (v.dyn.hairpin === 'cresc' || v.dyn.hairpin === 'dim') dyn.hairpin = v.dyn.hairpin;
    if (dyn.level || dyn.hairpin) m.dyn = dyn;
  }
  if (v.cue === 'solo' || v.cue === 'tutti') m.cue = v.cue;
  return m;
}

function parseSections(v: unknown, measureCount: number): SamulSection[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<number>();
  const list: SamulSection[] = [];
  for (const x of v) {
    if (!isObj(x)) continue;
    const measure = int(x.measure, -1, -1, measureCount - 1);
    if (measure < 0 || seen.has(measure)) continue;
    seen.add(measure);
    const s: SamulSection = { measure, title: str(x.title, '') };
    if (typeof x.jangdan === 'string' && x.jangdan.trim()) s.jangdan = x.jangdan.slice(0, 40);
    if (typeof x.tempoText === 'string' && x.tempoText.trim()) s.tempoText = x.tempoText;
    if (typeof x.marks === 'string' && x.marks.trim()) s.marks = x.marks;
    if (Array.isArray(x.groups) && x.groups.length && x.groups.every((n) => typeof n === 'number' && n >= 1 && n <= 12)) {
      s.groups = x.groups.map((n) => Math.round(n as number));
    }
    list.push(s);
  }
  list.sort((a, b) => a.measure - b.measure);
  return list.length ? list : undefined;
}

function parseTrack(v: unknown, path: string, measureCount: number): VoiceTrack {
  if (!isObj(v) || !Array.isArray(v.measures)) fail(path, tr('voice has no measures list'));
  const measures = v.measures.slice(0, measureCount).map((m, i) => parseMeasure(m, `${path}.measures[${i}]`));
  while (measures.length < measureCount) measures.push(createMeasure());
  let range: VoiceTrack['range'] = null;
  if (isObj(v.range)) {
    const low = int(v.range.low, 55, 0, 127);
    const high = int(v.range.high, 77, 0, 127);
    range = { low: Math.min(low, high), high: Math.max(low, high) };
  }
  return {
    id: str(v.id, uid('trk')),
    name: str(v.name, 'Voice'),
    preset: PRESETS.includes(v.preset as VoicePreset) ? (v.preset as VoicePreset) : 'custom',
    clef: CLEFS.includes(v.clef as ClefType) ? (v.clef as ClefType) : 'treble',
    range,
    ...(typeof v.instrument === 'number' && Number.isFinite(v.instrument)
      ? { instrument: int(v.instrument, 52, 0, 127) }
      : {}),
    measures,
  };
}

/**
 * Validates untrusted JSON and returns a well-formed project.
 * Missing optional fields get defaults; structurally broken data throws ProjectFileError.
 */
export function parseProject(text: string): ScoreProject {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectFileError(tr('File is not valid JSON'));
  }
  if (!isObj(raw) || raw.format !== FILE_FORMAT || !isObj(raw.project)) {
    throw new ProjectFileError(tr('Not an School Score Studio project file'));
  }
  const p = raw.project;
  const version = int(p.schemaVersion, 1, 0, 1_000_000);
  if (version > SCHEMA_VERSION) {
    throw new ProjectFileError(tr('File was saved by a newer version (schema {version})', { version: String(version) }));
  }
  // Future migrations: if (version < 2) p = migrateV1toV2(p); ...
  if (!Array.isArray(p.tracks) || p.tracks.length === 0) fail('project', tr('no voices'));

  const measureCount = int(
    p.measureCount,
    Math.max(1, ...p.tracks.map((t) => (isObj(t) && Array.isArray(t.measures) ? t.measures.length : 1))),
    1,
    2000,
  );
  const ts = isObj(p.timeSignature) ? p.timeSignature : {};
  const beatValue = [2, 4, 8].includes(ts.beatValue as number) ? (ts.beatValue as 2 | 4 | 8) : 4;
  const key = (p.keySignature as string) in KEY_FIFTHS ? (p.keySignature as KeySignature) : 'C';

  const tracks = p.tracks.map((t, i) => parseTrack(t, `tracks[${i}]`, measureCount));
  // Guard against duplicate ids (e.g. a hand-edited file), which would break selection.
  const seen = new Set<string>();
  for (const t of tracks) {
    if (seen.has(t.id)) t.id = uid('trk');
    seen.add(t.id);
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: str(p.id, uid('prj')),
    ...(p.mode === 'orchestra' || p.mode === 'samulnori' ? { mode: p.mode } : {}),
    title: str(p.title, 'Untitled Arrangement'),
    composer: str(p.composer, ''),
    ...(typeof p.arranger === 'string' && p.arranger ? { arranger: p.arranger } : {}),
    tempo: int(p.tempo, 84, 20, 300),
    timeSignature: { beats: int(ts.beats, 4, 1, 32), beatValue },
    keySignature: key,
    measureCount,
    tracks,
    ...(p.mode === 'samulnori' && parseSections(p.sections, measureCount)
      ? { sections: parseSections(p.sections, measureCount) }
      : {}),
    ...(p.mode !== 'samulnori' && parseRepeats(p.repeats, measureCount)
      ? { repeats: parseRepeats(p.repeats, measureCount) }
      : {}),
    ...(p.mode !== 'samulnori' && parseRehearsal(p.rehearsal, measureCount)
      ? { rehearsal: parseRehearsal(p.rehearsal, measureCount) }
      : {}),
  };
}

/** Rehearsal marks keyed by bar index; empty texts and bars past the end are dropped. */
function parseRehearsal(v: unknown, measureCount: number): Record<number, string> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<number, string> = {};
  for (const [k, raw] of Object.entries(v)) {
    const mi = Number(k);
    if (!Number.isInteger(mi) || mi < 0 || mi >= measureCount || typeof raw !== 'string') continue;
    const text = raw.trim().slice(0, 24);
    if (text) out[mi] = text;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Repeat marks keyed by bar index; unknown fields and bars past the end are dropped. */
function parseRepeats(v: unknown, measureCount: number): Record<number, BarRepeat> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<number, BarRepeat> = {};
  for (const [k, raw] of Object.entries(v)) {
    const mi = Number(k);
    if (!Number.isInteger(mi) || mi < 0 || mi >= measureCount || !isObj(raw)) continue;
    const clean = cleanBarRepeat({
      start: raw.start === true,
      end: raw.end === true,
      times: typeof raw.times === 'number' ? raw.times : undefined,
      ending: typeof raw.ending === 'number' ? raw.ending : undefined,
      segno: raw.segno === true,
      coda: raw.coda === true,
      fine: raw.fine === true,
      toCoda: raw.toCoda === true,
      jump: raw.jump === 'dc' || raw.jump === 'ds' ? raw.jump : undefined,
    });
    if (clean) out[mi] = clean;
  }
  return Object.keys(out).length ? out : undefined;
}

/* ------------------------------------------------------------------ */
/* Browser autosave                                                    */
/* ------------------------------------------------------------------ */

export function loadAutosave(): ScoreProject | null {
  try {
    const text = window.localStorage.getItem(AUTOSAVE_KEY);
    return text ? parseProject(text) : null;
  } catch (err) {
    console.warn('Ignoring unreadable autosave', err);
    return null;
  }
}

/** Returns false when storage is unavailable or full. */
export function writeAutosave(project: ScoreProject): boolean {
  try {
    window.localStorage.setItem(AUTOSAVE_KEY, serializeProject(project));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Files                                                               */
/* ------------------------------------------------------------------ */

export function fileNameFor(project: ScoreProject): string {
  const base = project.title.trim().replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_') || 'arrangement';
  return `${base}${FILE_EXTENSION}`;
}

export function downloadProject(project: ScoreProject): void {
  const blob = new Blob([serializeProject(project)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileNameFor(project);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Opens the OS file picker and resolves with the chosen file's text, or null if cancelled. */
export function pickProjectFile(): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      resolve(file ? { name: file.name, text: await file.text() } : null);
    });
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}
