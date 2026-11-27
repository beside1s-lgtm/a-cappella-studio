import {
  SCHEMA_VERSION,
  type ClefType,
  type KeySignature,
  type NoteEvent,
  type Pitch,
  type ScoreProject,
  type TimeSignature,
  type VoicePreset,
  type VoiceTrack,
} from '../types/score';
import { createMeasure, isInstrumentPreset, uid, VOICE_PRESETS } from '../lib/factory';
import { buildTimeline } from '../audio/timeline';
import { eventTicks, KEY_FIFTHS, measureCapacity, pitchToMidi } from '../lib/music';
import { midiToPitch, splitSpan } from '../arrange/scoreIO';
import { parseProject, serializeProject } from '../lib/persistence';
import { t as tr } from '../i18n';

/**
 * Shared by the MIDI and MusicXML importers/exporters: a neutral
 * "imported score" shape on the 96-ticks-per-quarter grid, conversion to a
 * validated ScoreProject, and reading a project back as timed notes.
 */

export interface ImportedNote {
  startTick: number;
  endTick: number;
  midi: number;
  /** Original spelling when the source has one (MusicXML). */
  pitch?: Pitch;
  lyric?: string;
  /** Simultaneous notes keep the highest priority first (drums); otherwise the top note. */
  priority?: number;
  /** Slur marks (MusicXML); a split note carries them on its first / last piece. */
  slurStart?: boolean;
  slurEnd?: boolean;
}

export interface ImportedVoice {
  name: string;
  clef?: ClefType;
  /** General MIDI program from the file (MIDI program change, MusicXML midi-program); absent = automatic. */
  instrument?: number;
  notes: ImportedNote[];
}

export interface ImportedScore {
  title: string;
  composer: string;
  tempo: number;
  timeSignature: TimeSignature;
  keySignature: KeySignature;
  voices: ImportedVoice[];
  warnings: string[];
}

const FIFTHS_TO_KEY = new Map<number, KeySignature>(
  (Object.entries(KEY_FIFTHS) as [KeySignature, number][]).map(([k, f]) => [f, k]),
);

export function keyFromFifths(fifths: number): KeySignature {
  return FIFTHS_TO_KEY.get(Math.max(-7, Math.min(7, Math.round(fifths)))) ?? 'C';
}

export function normaliseTimeSignature(beats: number, beatType: number): { ts: TimeSignature; changed: boolean } {
  const ok = [2, 4, 8].includes(beatType) && beats >= 1 && beats <= 32;
  return ok ? { ts: { beats, beatValue: beatType as 2 | 4 | 8 }, changed: false } : { ts: { beats: 4, beatValue: 4 }, changed: true };
}

// English, Korean and one / two letter part names (S, Mz, A, T, Bar, B).
const NAME_PRESETS: [RegExp, Exclude<VoicePreset, 'custom'>][] = [
  // Instruments first, so "Contrabass" or "Bassoon" is not read as a bass voice.
  [/piccolo|flute|fl\.|\ud53c\ucf5c\ub85c|\ud50c\ub8e8\ud2b8/i, 'flute'],
  [/oboe|ob\.|\uc624\ubcf4\uc5d0/i, 'oboe'],
  [/clarinet|cl\.|\ud074\ub77c\ub9ac\ub137/i, 'clarinet'],
  [/bassoon|fagott|bsn|fg\.|\ubc14\uc21c|\ud30c\uacf3/i, 'bassoon'],
  [/horn|hn\.|cor\.|\ud638\ub978/i, 'horn'],
  [/trumpet|tpt|trp|\ud2b8\ub7fc\ud3ab/i, 'trumpet'],
  [/trombone|tbn|trb|\ud2b8\ub86c\ubcf8/i, 'trombone'],
  [/tuba|\ud29c\ubc14/i, 'tuba'],
  [/timp|\ud300\ud30c\ub2c8/i, 'timpani'],
  [/viol(in|ino)\s*(2|ii)\b|vln?\.?\s*(2|ii)\b|\ubc14\uc774\uc62c\ub9b0\s*(2|ii)|\uc81c\s*2\s*\ubc14\uc774\uc62c\ub9b0/i, 'violin2'],
  [/violin|violino|vln?\.|\ubc14\uc774\uc62c\ub9b0/i, 'violin1'],
  [/viola|vla|va\.|\ube44\uc62c\ub77c/i, 'viola'],
  [/cello|vc\.|vlc|\uccbc\ub85c/i, 'cello'],
  [/contrabass|double\s*bass|kontrabass|cb\.|d\.b\.|\ucf58\ud2b8\ub77c\ubca0\uc774\uc2a4|\ub354\ube14\s*\ubca0\uc774\uc2a4/i, 'contrabass'],
  [/perc|beat|drum|vp\b|\ud37c\ucee4\uc158|\ube44\ud2b8\ubc15\uc2a4|\ud0c0\uc545\uae30|\ub4dc\ub7fc/i, 'vocal_percussion'],
  [/sop.*2|soprano ii|^s\s*2$|mezzo|^mz?\d*$|\uba54\uc870|\uc18c\ud504\ub77c\ub178\s*2/i, 'soprano2'],
  [/sop|^s\d*$|\uc18c\ud504\ub77c\ub178/i, 'soprano'],
  [/alt|^a\d*$|\uc54c\ud1a0/i, 'alto'],
  [/ten|^t\d*$|\ud14c\ub108/i, 'tenor'],
  [/bari.*2|baritone ii|\ubc14\ub9ac\ud1a4\s*2/i, 'baritone2'],
  [/bari|^bar\d*$|\ubc14\ub9ac\ud1a4/i, 'baritone'],
  [/bass|^b\d*$|\ubca0\uc774\uc2a4/i, 'bass'],
  [/lead|melod|solo|\ub9ac\ub4dc|\uba5c\ub85c\ub514|\uc194\ub85c/i, 'lead'],
];

function clefFromNotes(notes: ImportedNote[]): ClefType {
  const m = notes.map((n) => n.midi).sort((a, b) => a - b);
  const med = m[m.length >> 1] ?? 64;
  if (med < 53) return 'bass';
  if (med < 62) return 'treble_8vb';
  return 'treble';
}

/** Monophonic reduction: simultaneous starts keep the highest note; overlaps are cut. */
export function monophonic(notes: ImportedNote[]): { notes: ImportedNote[]; reduced: boolean } {
  const sorted = [...notes].sort(
    (a, b) => a.startTick - b.startTick || (b.priority ?? 0) - (a.priority ?? 0) || b.midi - a.midi,
  );
  const out: ImportedNote[] = [];
  let reduced = false;
  for (const n of sorted) {
    const prev = out[out.length - 1];
    if (prev && n.startTick === prev.startTick) {
      reduced = true;
      continue;
    }
    if (prev && n.startTick < prev.endTick) {
      prev.endTick = n.startTick;
      reduced = true;
    }
    if (n.endTick > n.startTick) out.push({ ...n });
  }
  return { notes: out.filter((n) => n.endTick - n.startTick >= 12), reduced };
}

function buildEvents(notes: ImportedNote[], measureCount: number, cap: number, beatTicks: number, key: KeySignature): NoteEvent[][] {
  const out: NoteEvent[][] = Array.from({ length: measureCount }, () => []);
  let cursor = 0;
  const emit = (start: number, end: number, note: ImportedNote | null) => {
    let t = start;
    let first = true;
    while (t < end) {
      const mi = Math.floor(t / cap);
      const segEnd = Math.min(end, (mi + 1) * cap);
      const pieces = splitSpan(t - mi * cap, segEnd - t, beatTicks);
      pieces.forEach((p, pi) => {
        const last = segEnd === end && pi === pieces.length - 1;
        out[mi]?.push(
          note
            ? {
                id: uid('n'),
                kind: 'note',
                pitch: note.pitch ?? midiToPitch(note.midi, key),
                duration: p.duration,
                dots: p.dots,
                ...(last ? {} : { tieToNext: true }),
                ...(first && note.lyric ? { lyric: note.lyric } : {}),
                ...(first && note.slurStart ? { slurStart: true } : {}),
                ...(last && note.slurEnd ? { slurEnd: true } : {}),
              }
            : { id: uid('r'), kind: 'rest', duration: p.duration, dots: p.dots },
        );
        first = false;
      });
      t = segEnd;
    }
  };
  for (const n of notes) {
    if (n.startTick > cursor) emit(cursor, n.startTick, null);
    emit(Math.max(n.startTick, cursor), n.endTick, n);
    cursor = Math.max(cursor, n.endTick);
  }
  if (cursor % cap !== 0) emit(cursor, (Math.floor(cursor / cap) + 1) * cap, null);
  return out;
}

/** Imported score -> validated project (same validation as opening a project file). */
export function importedToProject(src: ImportedScore): ScoreProject {
  const cap = measureCapacity(src.timeSignature);
  const beatTicks = 96 * (4 / src.timeSignature.beatValue);
  const voices = src.voices.filter((v) => v.notes.length);
  if (!voices.length) throw new Error(tr('The file contains no notes'));
  const grid = (t: number) => Math.max(0, Math.round(t / 12) * 12);
  const prepared = voices.map((v) => {
    const quantised = v.notes.map((n) => ({ ...n, startTick: grid(n.startTick), endTick: Math.max(grid(n.startTick) + 12, grid(n.endTick)) }));
    const mono = monophonic(quantised);
    if (mono.reduced)
      src.warnings.push(
        v.clef === 'percussion'
          ? tr('{name}: simultaneous drum hits were reduced to one (snare, kick, toms, then cymbals)', { name: v.name })
          : tr('{name}: chords or overlapping notes were reduced to the top line', { name: v.name }),
      );
    return { ...v, notes: mono.notes };
  });
  const lastTick = Math.max(...prepared.flatMap((v) => v.notes.map((n) => n.endTick)));
  const measureCount = Math.min(2000, Math.max(1, Math.ceil(lastTick / cap)));
  const tracks: VoiceTrack[] = prepared.map((v) => {
    const presetKey = NAME_PRESETS.find(([re]) => re.test(v.name))?.[1];
    const preset = presetKey ? VOICE_PRESETS[presetKey] : null;
    const clef = v.clef ?? preset?.clef ?? clefFromNotes(v.notes);
    const events = buildEvents(v.notes, measureCount, cap, beatTicks, src.keySignature);
    return {
      id: uid('trk'),
      name: v.name || preset?.name || 'Voice',
      preset: preset?.preset ?? 'custom',
      clef,
      range: clef === 'percussion' ? null : preset?.range ? { ...preset.range } : defaultRange(clef),
      ...(clef !== 'percussion' && v.instrument !== undefined ? { instrument: v.instrument } : {}),
      measures: events.map((e) => createMeasure(e)),
    };
  });
  // Mostly instrument parts: open as an instrumental ensemble score.
  const instrumental = tracks.filter((t) => isInstrumentPreset(t.preset)).length * 2 > tracks.length;
  const project: ScoreProject = {
    schemaVersion: SCHEMA_VERSION,
    id: uid('prj'),
    ...(instrumental ? { mode: 'orchestra' as const } : {}),
    title: src.title || 'Imported score',
    composer: src.composer,
    tempo: Math.max(20, Math.min(300, Math.round(src.tempo))),
    timeSignature: src.timeSignature,
    keySignature: src.keySignature,
    measureCount,
    tracks,
  };
  return parseProject(serializeProject(project));
}

function defaultRange(clef: ClefType) {
  if (clef === 'bass') return { low: 40, high: 64 };
  if (clef === 'bass_8vb') return { low: 28, high: 55 };
  if (clef === 'alto') return { low: 48, high: 76 };
  if (clef === 'treble_8vb') return { low: 48, high: 69 };
  return { low: 55, high: 81 };
}

/* ------------------------------------------------------------------ */
/* Project -> timed notes (for exporters)                              */
/* ------------------------------------------------------------------ */

export interface ExportNote {
  startTick: number;
  endTick: number;
  midi: number;
  lyric?: string;
}

/** Notes per track with ties merged; measure starts honour overfull bars like playback does. */
export function projectNotes(project: ScoreProject): { measureStarts: number[]; tracks: { track: VoiceTrack; notes: ExportNote[] }[] } {
  const tl = buildTimeline(project);
  const measureStarts: number[] = [0];
  for (const len of tl.measureLengths) measureStarts.push(measureStarts[measureStarts.length - 1] + len);
  const tracks = project.tracks.map((track) => {
    const notes: ExportNote[] = [];
    let tie: ExportNote | null = null;
    track.measures.forEach((m, mi) => {
      let tick = measureStarts[mi];
      for (const e of m.events) {
        const len = eventTicks(e);
        if (e.kind === 'note' && e.pitch) {
          const midi = pitchToMidi(e.pitch);
          if (tie && tie.midi === midi && tie.endTick === tick) tie.endTick = tick + len;
          else {
            tie = { startTick: tick, endTick: tick + len, midi, lyric: e.lyric };
            notes.push(tie);
          }
          if (!e.tieToNext) tie = null;
        } else tie = null;
        tick += len;
      }
    });
    return { track, notes };
  });
  return { measureStarts, tracks };
}
