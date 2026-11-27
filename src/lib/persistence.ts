import {
  SCHEMA_VERSION,
  type Alter,
  type ClefType,
  type DurationValue,
  type KeySignature,
  type Measure,
  type NoteEvent,
  type Pitch,
  type ScoreProject,
  type Step,
  type VoicePreset,
  type VoiceTrack,
} from '../types/score';
import { createMeasure, uid } from './factory';
import { KEY_FIFTHS } from './music';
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
];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
const int = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback;

function fail(path: string, msg: string): never {
  throw new ProjectFileError(`${path}: ${msg}`);
}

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
    if (typeof v.lyric === 'string' && v.lyric.trim()) e.lyric = v.lyric;
  }
  return e;
}

function parseMeasure(v: unknown, path: string): Measure {
  if (!isObj(v) || !Array.isArray(v.events)) fail(path, tr('measure has no events list'));
  return {
    id: str(v.id, uid('m')),
    events: v.events.map((e, i) => parseEvent(e, `${path}.events[${i}]`)),
  };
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
    throw new ProjectFileError(tr('Not an A Cappella Studio project file'));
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
    ...(p.mode === 'orchestra' ? { mode: 'orchestra' as const } : {}),
    title: str(p.title, 'Untitled Arrangement'),
    composer: str(p.composer, ''),
    ...(typeof p.arranger === 'string' && p.arranger ? { arranger: p.arranger } : {}),
    tempo: int(p.tempo, 84, 20, 300),
    timeSignature: { beats: int(ts.beats, 4, 1, 32), beatValue },
    keySignature: key,
    measureCount,
    tracks,
  };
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
