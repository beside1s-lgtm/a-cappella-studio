import { create } from 'zustand';
import type {
  Alter,
  ClefType,
  DurationValue,
  DynamicLevel,
  Hairpin,
  KeySignature,
  Measure,
  MeasureDynamics,
  NoteStress,
  NoteEvent,
  PartCue,
  Pitch,
  ProjectMode,
  ScoreProject,
  TimeSignature,
  VocalRange,
  VoicePreset,
  VoiceTrack,
} from '../types/score';
import { trimRepeats } from '../lib/repeats';
import {
  createCustomTrack,
  createDefaultProject,
  createMeasure,
  createNote,
  createRest,
  createTrack,
  insertIndexFor,
  uid,
  VOICE_PRESETS,
} from '../lib/factory';
import {
  defaultCursorPitch,
  eventTicks,
  isOutOfRange,
  keyAlterFor,
  measureCapacity,
  measureTicks,
  midiToName,
  pitchToMidi,
  shiftDiatonic,
  shiftOctave,
} from '../lib/music';
import { loadAutosave, writeAutosave } from '../lib/persistence';
import { t as tr } from '../i18n';

export type StageView = 'editor' | 'part' | 'grid';

/**
 * NWC-style insertion cursor. `index` is an insertion point between events
 * (0..events.length). The event just before the cursor (index - 1) is the
 * "current" event that pitch, accidental, dot, tie and lyric commands act on.
 */
export interface Cursor {
  measureIndex: number;
  index: number;
}

/** Position of one event (not an insertion point). */
export interface EventPos {
  measureIndex: number;
  index: number;
}

/** Notes picked by dragging across the score of one voice (UI state, never saved). */
export interface NoteSelection {
  trackId: string;
  anchor: EventPos;
  focus: EventPos;
}

/** Selection endpoints in score order. */
export function orderedSelection(sel: NoteSelection): [EventPos, EventPos] {
  const a = sel.anchor;
  const b = sel.focus;
  const aFirst = a.measureIndex < b.measureIndex || (a.measureIndex === b.measureIndex && a.index <= b.index);
  return aFirst ? [a, b] : [b, a];
}

export interface LyricEdit {
  trackId: string;
  measureIndex: number;
  eventId: string;
}

/** What undo/redo restores: the score plus where the user was working. */
interface Snapshot {
  project: ScoreProject;
  activeTrackId: string;
  cursor: Cursor;
}

const HISTORY_LIMIT = 200;
const COALESCE_MS = 1000;

interface EditorState {
  past: Snapshot[];
  future: Snapshot[];
  /** Result of the last autosave; false means browser storage is unavailable or full. */
  autosaveOk: boolean;

  project: ScoreProject;
  activeTrackId: string;
  cursor: Cursor;
  cursorPitch: Pitch;
  inputDuration: DurationValue;
  restMode: boolean;
  view: StageView;
  lyricEdit: LyricEdit | null;
  selection: NoteSelection | null;
  status: string | null;
  /** warning: shown in red with an icon; info: neutral notice. */
  statusTone: 'warning' | 'info';

  // view / cursor
  setView: (v: StageView) => void;
  setActiveTrack: (trackId: string) => void;
  cycleActiveTrack: (delta: number) => void;
  setCursor: (trackId: string, measureIndex: number, index: number) => void;
  moveCursor: (delta: number) => void;
  moveMeasure: (delta: number) => void;
  cursorHome: () => void;
  cursorEnd: () => void;
  /** Selects the notes from anchor to focus (inclusive); equal ends clear it. */
  setSelection: (trackId: string, anchor: EventPos, focus: EventPos) => void;
  clearSelection: () => void;
  /** Copies the dragged notes and rests (Ctrl+C). */
  copySelection: () => void;
  /** Inserts the copied notes at the cursor, flowing on into the next bars (Ctrl+V). */
  pasteClipboard: () => void;

  // note entry
  setInputDuration: (d: DurationValue) => void;
  toggleRestMode: () => void;
  insertEvent: (duration?: DurationValue) => void;
  changeCurrentDuration: (d: DurationValue) => void;
  changePitch: (diatonicSteps: number) => void;
  changeOctave: (octaves: number) => void;
  setAccidental: (alter: Alter) => void;
  cycleDot: () => void;
  toggleTie: () => void;
  /** Adds a slur over the dragged selection, or removes the slur it exactly covers. */
  toggleSlur: () => void;
  deleteBackward: () => void;
  deleteForward: () => void;

  // dynamics (staff modes)
  /**
   * Bars the dynamics buttons act on: the bars of the drag selection, else the
   * cursor's bar. allParts: every part, else the selected / active part only.
   */
  /** Writes a level at the first target bar; the same level again removes it. */
  setDynamicLevel: (level: DynamicLevel, allParts: boolean) => void;
  /** Hairpin over every target bar; the same kind again removes it. */
  setHairpin: (kind: Hairpin, allParts: boolean) => void;
  /** Emphasis of the selected notes, else of the note just before the cursor; again removes it. */
  setNoteStress: (stress: NoteStress) => void;
  /** Removes levels, hairpins and note marks in the target bars. */
  clearDynamics: (allParts: boolean) => void;

  // ensemble directions (staff modes)
  /**
   * Fermata / caesura on the selected notes and rests, else on the event just
   * before the cursor; again removes it. allParts: also on the events of the
   * other parts at the same moment.
   */
  toggleFermata: (allParts: boolean) => void;
  toggleCaesura: (allParts: boolean) => void;
  /** Solo / Tutti at the first target bar (null removes it); the same cue again removes it. */
  setCue: (cue: PartCue | null, allParts: boolean) => void;
  /** Rehearsal mark at the first target bar; null or '' removes it. */
  setRehearsal: (text: string | null) => void;

  // lyrics
  beginLyric: () => void;
  commitLyric: (text: string, move: -1 | 0 | 1) => void;
  cancelLyric: () => void;

  // tracks
  addPresetTrack: (preset: Exclude<VoicePreset, 'custom'>) => void;
  addCustomTrack: (name: string) => void;
  removeTrack: (trackId: string) => void;
  moveTrack: (trackId: string, delta: number) => void;
  reorderTrack: (trackId: string, toIndex: number) => void;
  renameTrack: (trackId: string, name: string) => void;
  setTrackClef: (trackId: string, clef: ClefType) => void;
  setTrackRange: (trackId: string, range: VocalRange | null) => void;
  /** General MIDI program for the voice's guide sound; null returns it to automatic. */
  setTrackInstrument: (trackId: string, program: number | null) => void;
  /** Same sound for every pitched voice (null: all automatic). Percussion voices are left alone. */
  setAllInstruments: (program: number | null) => void;

  // project
  setTitle: (title: string) => void;
  setComposer: (composer: string) => void;
  setArranger: (arranger: string) => void;
  /** a cappella or instrumental ensemble; changes wording, part list and score layout only. */
  setMode: (mode: ProjectMode) => void;
  setTempo: (tempo: number) => void;
  setTimeSignature: (ts: TimeSignature) => void;
  setKeySignature: (key: KeySignature) => void;
  addMeasure: () => void;
  removeLastMeasure: () => void;
  setStatus: (msg: string | null, tone?: 'warning' | 'info') => void;

  // history / persistence
  undo: () => void;
  redo: () => void;
  /** Replace the whole project (open file, new project). Undoable. */
  loadProject: (project: ScoreProject, status?: string) => void;
}

/* ------------------------------------------------------------------ */
/* Immutable helpers: only the touched track / measure get new identity */
/* ------------------------------------------------------------------ */

function mapTrack(project: ScoreProject, trackId: string, fn: (t: VoiceTrack) => VoiceTrack): ScoreProject {
  return { ...project, tracks: project.tracks.map((t) => (t.id === trackId ? fn(t) : t)) };
}

function mapMeasure(
  project: ScoreProject,
  trackId: string,
  measureIndex: number,
  fn: (m: Measure) => Measure,
): ScoreProject {
  return mapTrack(project, trackId, (t) => {
    const measures = t.measures.slice();
    measures[measureIndex] = fn(measures[measureIndex]);
    return { ...t, measures };
  });
}

function mapEvent(
  project: ScoreProject,
  trackId: string,
  measureIndex: number,
  eventIndex: number,
  fn: (e: NoteEvent) => NoteEvent,
): ScoreProject {
  return mapMeasure(project, trackId, measureIndex, (m) => {
    const events = m.events.slice();
    events[eventIndex] = fn(events[eventIndex]);
    return { ...m, events };
  });
}

function appendMeasure(project: ScoreProject): ScoreProject {
  return {
    ...project,
    measureCount: project.measureCount + 1,
    tracks: project.tracks.map((t) => ({ ...t, measures: [...t.measures, createMeasure()] })),
  };
}

function findTrack(s: Pick<EditorState, 'project'>, id: string): VoiceTrack | undefined {
  return s.project.tracks.find((t) => t.id === id);
}

function rangeLabel(r: VocalRange): string {
  return `${midiToName(r.low)}-${midiToName(r.high)}`;
}

/** Cursor pitch follows the note just before the cursor, as in NWC. */
function pitchNear(track: VoiceTrack | undefined, cursor: Cursor, fallback: Pitch): Pitch {
  if (!track) return fallback;
  const prev = track.measures[cursor.measureIndex]?.events[cursor.index - 1];
  return prev?.kind === 'note' && prev.pitch ? prev.pitch : fallback;
}

function clampCursor(track: VoiceTrack, c: Cursor): Cursor {
  const mi = Math.max(0, Math.min(track.measures.length - 1, c.measureIndex));
  const len = track.measures[mi].events.length;
  return { measureIndex: mi, index: Math.max(0, Math.min(len, c.index)) };
}

/**
 * Typing a title or voice name produces one change per keystroke. Actions that
 * set this key within COALESCE_MS of the previous change with the same key are
 * merged into a single undo step.
 */
let coalesceKey: string | null = null;
let lastChange = { key: null as string | null, at: 0 };
/** True while undo/redo is writing state, so that write is not recorded again. */
let applyingHistory = false;

function snapshotOf(s: Pick<EditorState, 'project' | 'activeTrackId' | 'cursor'>): Snapshot {
  return { project: s.project, activeTrackId: s.activeTrackId, cursor: s.cursor };
}

/** Restore a snapshot, keeping the cursor valid for the restored project. */
function restore(snap: Snapshot): Partial<EditorState> {
  const track = snap.project.tracks.find((t) => t.id === snap.activeTrackId) ?? snap.project.tracks[0];
  const cursor = clampCursor(track, snap.cursor);
  return {
    project: snap.project,
    activeTrackId: track.id,
    cursor,
    cursorPitch: pitchNear(track, cursor, defaultCursorPitch(track.clef)),
    lyricEdit: null,
  };
}

/** Notes copied with Ctrl+C (in this tab only). */
let noteClipboard: NoteEvent[] | null = null;

const initialProject = loadAutosave() ?? createDefaultProject();
const initialTrack = initialProject.tracks[0];

export const useEditor = create<EditorState>()((set, get) => {
  /** Returns the current event (just before cursor) of the active track. */
  const current = () => {
    const s = get();
    const track = findTrack(s, s.activeTrackId);
    if (!track) return null;
    const idx = s.cursor.index - 1;
    const event = track.measures[s.cursor.measureIndex]?.events[idx];
    if (!event) return null;
    return { s, track, event, idx };
  };

  /**
   * Ties every neighbouring pair of same-pitch notes in the selection, or
   * unties them when they are all tied already. Pairs of different pitches
   * cannot be tied and are reported.
   */
  const tieSelection = (sel: NoteSelection) => {
    const s = get();
    const track = findTrack(s, sel.trackId);
    if (!track) return;
    const list = selectedEvents(sel, track);
    const pairs: typeof list = [];
    let mismatched = 0;
    for (let k = 0; k + 1 < list.length; k++) {
      const x = list[k].e;
      const y = list[k + 1].e;
      if (x.kind !== 'note' || y.kind !== 'note' || !x.pitch || !y.pitch) continue;
      if (pitchToMidi(x.pitch) === pitchToMidi(y.pitch)) pairs.push(list[k]);
      else mismatched++;
    }
    if (!pairs.length) {
      set({
        statusTone: 'warning',
        status: mismatched
          ? tr('Only notes of the same pitch can be tied. Make the pitches match first.')
          : tr('Drag across two or more notes to tie them'),
      });
      return;
    }
    const tie = !pairs.every((p) => p.e.tieToNext);
    let project = s.project;
    for (const p of pairs) project = mapEvent(project, track.id, p.mi, p.ei, (e) => ({ ...e, tieToNext: tie }));
    set({
      project,
      // A new object keeps the selection alive through this edit (see the subscriber below).
      selection: { ...sel },
      statusTone: mismatched ? 'warning' : 'info',
      status: mismatched
        ? tr('{count} pair(s) of different pitches were not tied', { count: mismatched })
        : tie
          ? tr('Tied {count} pair(s) of notes', { count: pairs.length })
          : tr('Removed {count} tie(s)', { count: pairs.length }),
    });
  };

  /** Events of the selection in score order. */
  const selectedEvents = (sel: NoteSelection, track: VoiceTrack) => {
    const [a, b] = orderedSelection(sel);
    const list: { mi: number; ei: number; e: NoteEvent }[] = [];
    for (let mi = a.measureIndex; mi <= b.measureIndex; mi++) {
      const events = track.measures[mi]?.events ?? [];
      const from = mi === a.measureIndex ? a.index : 0;
      const to = mi === b.measureIndex ? b.index : events.length - 1;
      for (let ei = from; ei <= to && ei < events.length; ei++) list.push({ mi, ei, e: events[ei] });
    }
    return list;
  };

  /** Bars and parts the dynamics buttons act on. */
  const dynamicsTarget = (allParts: boolean) => {
    const s = get();
    const sel = s.selection;
    let from = s.cursor.measureIndex;
    let to = from;
    if (sel) {
      const [a, b] = orderedSelection(sel);
      from = a.measureIndex;
      to = b.measureIndex;
    }
    const partId = sel?.trackId ?? s.activeTrackId;
    const tracks = allParts ? s.project.tracks : s.project.tracks.filter((t) => t.id === partId);
    return { s, from, to, trackIds: tracks.map((t) => t.id) };
  };

  /** Rewrites the dyn of bars from..to of the given parts. */
  const editDyn = (
    project: ScoreProject,
    trackIds: string[],
    from: number,
    to: number,
    fn: (d: MeasureDynamics, mi: number) => MeasureDynamics,
  ): ScoreProject => {
    let out = project;
    for (const id of trackIds) {
      for (let mi = from; mi <= to; mi++) {
        out = mapMeasure(out, id, mi, (m) => {
          const next = fn({ ...m.dyn }, mi);
          const { dyn: _old, ...rest } = m;
          return next.level || next.hairpin ? { ...rest, dyn: next } : rest;
        });
      }
    }
    return out;
  };

  /**
   * Events a fermata / caesura acts on. `main` = the clicked or selected ones;
   * with allParts the events of the other parts sounding at the same moment
   * (fermata: at the start of the event, caesura: at its end) are added.
   */
  const breathTargets = (allParts: boolean, at: 'start' | 'end') => {
    const s = get();
    let main: { trackId: string; mi: number; ei: number; e: NoteEvent }[] = [];
    if (s.selection) {
      const track = findTrack(s, s.selection.trackId);
      if (track) main = selectedEvents(s.selection, track).map((x) => ({ trackId: track.id, ...x }));
    } else {
      const c = current();
      if (c) main = [{ trackId: c.track.id, mi: s.cursor.measureIndex, ei: c.idx, e: c.event }];
    }
    const all = [...main];
    if (allParts && main.length) {
      const seen = new Set(main.map((x) => `${x.trackId}:${x.mi}:${x.ei}`));
      const mainTrack = findTrack(s, main[0].trackId)!;
      for (const x of main) {
        let tick = 0;
        mainTrack.measures[x.mi].events.slice(0, x.ei).forEach((e) => (tick += eventTicks(e)));
        const point = at === 'start' ? tick : tick + eventTicks(x.e);
        for (const t of s.project.tracks) {
          if (t.id === x.trackId) continue;
          let a = 0;
          t.measures[x.mi]?.events.forEach((e, ei) => {
            const b = a + eventTicks(e);
            const hit = at === 'start' ? a <= point && point < b : a < point && point <= b;
            a = b;
            const key = `${t.id}:${x.mi}:${ei}`;
            if (hit && !seen.has(key)) {
              seen.add(key);
              all.push({ trackId: t.id, mi: x.mi, ei, e });
            }
          });
        }
      }
    }
    return { s, main, all };
  };

  const toggleBreathMark = (flag: 'fermata' | 'caesura', allParts: boolean) => {
    const { s, main, all } = breathTargets(allParts, flag === 'fermata' ? 'start' : 'end');
    if (!main.length) {
      set({ statusTone: 'warning', status: tr('Click a note or rest (or drag across them) first') });
      return;
    }
    const remove = main.every((x) => x.e[flag]);
    let project = s.project;
    for (const x of all) {
      project = mapEvent(project, x.trackId, x.mi, x.ei, (e) => {
        const next = { ...e };
        if (remove) delete next[flag];
        else next[flag] = true;
        return next;
      });
    }
    const mark = flag === 'fermata' ? tr('Fermata') : tr('Caesura');
    set({
      project,
      selection: s.selection ? { ...s.selection } : null,
      statusTone: 'info',
      status: remove
        ? tr('Removed {mark} from {count} note(s)', { mark, count: all.length })
        : tr('{mark} on {count} note(s)', { mark, count: all.length }),
    });
  };

  const rangeStatus = (track: VoiceTrack, event: NoteEvent): string | null =>
    track.range && isOutOfRange(event, track.range)
      ? tr('Out of recommended range for {name} ({range})', { name: track.name, range: rangeLabel(track.range) })
      : null;

  return {
    past: [],
    future: [],
    autosaveOk: true,
    project: initialProject,
    activeTrackId: initialTrack.id,
    cursor: { measureIndex: 0, index: 0 },
    cursorPitch: defaultCursorPitch(initialTrack.clef),
    inputDuration: 'q',
    restMode: false,
    view: 'editor',
    lyricEdit: null,
    selection: null,
    status: null,
    statusTone: 'warning',

    /* view / cursor ------------------------------------------------- */

    setView: (view) => set({ view }),

    setActiveTrack: (trackId) => {
      const s = get();
      const track = findTrack(s, trackId);
      if (!track || trackId === s.activeTrackId) return;
      const cursor = clampCursor(track, s.cursor);
      set({
        activeTrackId: trackId,
        cursor,
        cursorPitch: pitchNear(track, cursor, defaultCursorPitch(track.clef)),
        lyricEdit: null,
      });
    },

    cycleActiveTrack: (delta) => {
      const s = get();
      const i = s.project.tracks.findIndex((t) => t.id === s.activeTrackId);
      const next = s.project.tracks[Math.max(0, Math.min(s.project.tracks.length - 1, i + delta))];
      if (next) get().setActiveTrack(next.id);
    },

    setCursor: (trackId, measureIndex, index) => {
      const s = get();
      const track = findTrack(s, trackId);
      if (!track) return;
      const cursor = clampCursor(track, { measureIndex, index });
      const switching = trackId !== s.activeTrackId;
      set({
        activeTrackId: trackId,
        cursor,
        cursorPitch: pitchNear(track, cursor, switching ? defaultCursorPitch(track.clef) : s.cursorPitch),
        lyricEdit: null,
      });
    },

    moveCursor: (delta) => {
      const s = get();
      const track = findTrack(s, s.activeTrackId);
      if (!track) return;
      let { measureIndex, index } = s.cursor;
      index += delta;
      if (index < 0) {
        if (measureIndex === 0) index = 0;
        else {
          measureIndex -= 1;
          index = track.measures[measureIndex].events.length;
        }
      } else if (index > track.measures[measureIndex].events.length) {
        if (measureIndex >= track.measures.length - 1) index = track.measures[measureIndex].events.length;
        else {
          measureIndex += 1;
          index = 0;
        }
      }
      const cursor = { measureIndex, index };
      set({ cursor, cursorPitch: pitchNear(track, cursor, s.cursorPitch) });
    },

    moveMeasure: (delta) => {
      const s = get();
      const track = findTrack(s, s.activeTrackId);
      if (!track) return;
      const cursor = clampCursor(track, { measureIndex: s.cursor.measureIndex + delta, index: 0 });
      set({ cursor });
    },

    cursorHome: () => set((s) => ({ cursor: { ...s.cursor, index: 0 } })),

    cursorEnd: () => {
      const s = get();
      const track = findTrack(s, s.activeTrackId);
      if (!track) return;
      const cursor = { ...s.cursor, index: track.measures[s.cursor.measureIndex].events.length };
      set({ cursor, cursorPitch: pitchNear(track, cursor, s.cursorPitch) });
    },

    setSelection: (trackId, anchor, focus) => {
      const s = get();
      const track = findTrack(s, trackId);
      if (!track) return;
      if (anchor.measureIndex === focus.measureIndex && anchor.index === focus.index) {
        if (s.selection) set({ selection: null });
        return;
      }
      const selection = { trackId, anchor, focus };
      const [, last] = orderedSelection(selection);
      // The cursor sits after the last selected note, so the toolbar reflects it.
      const cursor = clampCursor(track, { measureIndex: last.measureIndex, index: last.index + 1 });
      set({
        selection,
        activeTrackId: trackId,
        cursor,
        cursorPitch: pitchNear(track, cursor, s.cursorPitch),
        lyricEdit: null,
      });
    },

    clearSelection: () => set({ selection: null }),

    copySelection: () => {
      const s = get();
      const sel = s.selection;
      const track = sel && findTrack(s, sel.trackId);
      if (!sel || !track) {
        set({ statusTone: 'warning', status: tr('Drag across the notes to copy first') });
        return;
      }
      noteClipboard = selectedEvents(sel, track).map((x) => x.e);
      set({
        statusTone: 'info',
        status: tr('Copied {count} note(s). Click where they go and press Ctrl+V', { count: noteClipboard.length }),
      });
    },

    pasteClipboard: () => {
      const s = get();
      const track = findTrack(s, s.activeTrackId);
      if (!track) return;
      if (!noteClipboard?.length) {
        set({ statusTone: 'warning', status: tr('Nothing copied yet: drag across notes and press Ctrl+C') });
        return;
      }
      const capacity = measureCapacity(s.project.timeSignature);
      let project = s.project;
      let { measureIndex, index } = s.cursor;
      const measureOf = () => project.tracks.find((t) => t.id === track.id)!.measures[measureIndex];
      // A bar holding only rests is empty music: the pasted notes take its place.
      const clearRestBar = () => {
        const m = measureOf();
        if (m.events.length && m.events.every((e) => e.kind === 'rest'))
          project = mapMeasure(project, track.id, measureIndex, (x) => ({ ...x, events: [] }));
      };
      if (index === 0) clearRestBar();
      for (const src of noteClipboard) {
        const e: NoteEvent = { ...src, id: uid(src.kind === 'note' ? 'n' : 'r') };
        const m = measureOf();
        const used = measureTicks(m);
        // At the end of a bar the note goes on to the next bar when it would not fit.
        if (index === m.events.length && used > 0 && used + eventTicks(e) > capacity) {
          if (measureIndex === project.measureCount - 1) project = appendMeasure(project);
          measureIndex += 1;
          index = 0;
          clearRestBar();
        }
        project = mapMeasure(project, track.id, measureIndex, (x) => {
          const events = x.events.slice();
          events.splice(index, 0, e);
          return { ...x, events };
        });
        index += 1;
      }
      const cursor = { measureIndex, index };
      set({
        project,
        cursor,
        cursorPitch: pitchNear(findTrack({ project }, track.id), cursor, s.cursorPitch),
        lyricEdit: null,
        statusTone: 'info',
        status: tr('Pasted {count} note(s)', { count: noteClipboard.length }),
      });
    },

    /* note entry ---------------------------------------------------- */

    setInputDuration: (inputDuration) => set({ inputDuration }),
    toggleRestMode: () => set((s) => ({ restMode: !s.restMode })),

    insertEvent: (duration) => {
      const s = get();
      const track = findTrack(s, s.activeTrackId);
      if (!track) return;
      const d = duration ?? s.inputDuration;
      const event = s.restMode ? createRest(d) : createNote(s.cursorPitch, d);

      let project = s.project;
      let { measureIndex, index } = s.cursor;
      const measure = track.measures[measureIndex];
      const capacity = measureCapacity(project.timeSignature);
      // A full measure with the cursor at its end flows into the next bar.
      if (index === measure.events.length && measureTicks(measure) >= capacity) {
        if (measureIndex === project.measureCount - 1) project = appendMeasure(project);
        measureIndex += 1;
        index = 0;
      }
      project = mapMeasure(project, track.id, measureIndex, (m) => {
        const events = m.events.slice();
        events.splice(index, 0, event);
        return { ...m, events };
      });
      set({
        project,
        inputDuration: d,
        cursor: { measureIndex, index: index + 1 },
        statusTone: 'warning',
        status: rangeStatus(track, event),
      });
    },

    changeCurrentDuration: (d) => {
      const c = current();
      set({ inputDuration: d });
      if (!c) return;
      set({
        project: mapEvent(c.s.project, c.track.id, c.s.cursor.measureIndex, c.idx, (e) => ({ ...e, duration: d })),
      });
    },

    changePitch: (steps) => {
      const c = current();
      const s = get();
      if (c && c.event.kind === 'note' && c.event.pitch) {
        const pitch = shiftDiatonic(c.event.pitch, steps, s.project.keySignature);
        const updated = { ...c.event, pitch };
        set({
          project: mapEvent(s.project, c.track.id, s.cursor.measureIndex, c.idx, () => updated),
          cursorPitch: pitch,
          statusTone: 'warning',
        status: rangeStatus(c.track, updated),
        });
      } else {
        set({ cursorPitch: shiftDiatonic(s.cursorPitch, steps, s.project.keySignature) });
      }
    },

    changeOctave: (octaves) => {
      const c = current();
      const s = get();
      if (c && c.event.kind === 'note' && c.event.pitch) {
        const pitch = shiftOctave(c.event.pitch, octaves);
        const updated = { ...c.event, pitch };
        set({
          project: mapEvent(s.project, c.track.id, s.cursor.measureIndex, c.idx, () => updated),
          cursorPitch: pitch,
          statusTone: 'warning',
        status: rangeStatus(c.track, updated),
        });
      } else {
        set({ cursorPitch: shiftOctave(s.cursorPitch, octaves) });
      }
    },

    setAccidental: (alter) => {
      const c = current();
      const s = get();
      const resolve = (p: Pitch): Pitch => {
        const keyAlter = keyAlterFor(s.project.keySignature, p.step);
        // Pressing the same accidental again toggles back (to the key alteration, or natural).
        const back: Alter = keyAlter !== alter ? keyAlter : 0;
        const next: Alter = alter !== 0 && p.alter === alter ? back : alter;
        return { ...p, alter: next };
      };
      if (c && c.event.kind === 'note' && c.event.pitch) {
        const pitch = resolve(c.event.pitch);
        const updated = { ...c.event, pitch };
        set({
          project: mapEvent(s.project, c.track.id, s.cursor.measureIndex, c.idx, () => updated),
          cursorPitch: pitch,
          statusTone: 'warning',
        status: rangeStatus(c.track, updated),
        });
      } else {
        set({ cursorPitch: resolve(s.cursorPitch) });
      }
    },

    cycleDot: () => {
      const c = current();
      if (!c) return;
      set({
        project: mapEvent(c.s.project, c.track.id, c.s.cursor.measureIndex, c.idx, (e) => ({
          ...e,
          dots: ((e.dots + 1) % 3) as 0 | 1 | 2,
        })),
      });
    },

    toggleSlur: () => {
      const s = get();
      const sel = s.selection;
      if (!sel) {
        set({ statusTone: 'warning', status: tr('Drag across the notes to slur first') });
        return;
      }
      const track = findTrack(s, sel.trackId);
      if (!track) return;
      const notes = selectedEvents(sel, track).filter((x) => x.e.kind === 'note');
      if (notes.length < 2) {
        set({ statusTone: 'warning', status: tr('A slur needs two or more notes') });
        return;
      }
      const first = notes[0];
      const last = notes[notes.length - 1];
      const remove = !!first.e.slurStart && !!last.e.slurEnd;
      let project = s.project;
      notes.forEach((x, k) => {
        const isFirst = k === 0;
        const isLast = k === notes.length - 1;
        // Removing touches only the two ends; adding clears marks inside the range
        // so slurs never overlap.
        if (remove && !isFirst && !isLast) return;
        const e: NoteEvent = { ...x.e };
        if (!isLast || remove) delete e.slurStart;
        if (!isFirst || remove) delete e.slurEnd;
        if (isFirst && !isLast && !remove) e.slurStart = true;
        if (isLast && !isFirst && !remove) e.slurEnd = true;
        if (isFirst && remove) {
          delete e.slurStart;
          if (x.e.slurEnd) e.slurEnd = true;
        }
        if (isLast && remove) {
          delete e.slurEnd;
          if (x.e.slurStart) e.slurStart = true;
        }
        if (!!e.slurStart !== !!x.e.slurStart || !!e.slurEnd !== !!x.e.slurEnd)
          project = mapEvent(project, track.id, x.mi, x.ei, () => e);
      });
      set({
        project,
        selection: { ...sel },
        statusTone: 'info',
        status: remove ? tr('Removed the slur') : tr('Slurred {count} notes', { count: notes.length }),
      });
    },

    toggleTie: () => {
      const sel = get().selection;
      if (sel) {
        tieSelection(sel);
        return;
      }
      const c = current();
      if (!c || c.event.kind !== 'note') return;
      set({
        project: mapEvent(c.s.project, c.track.id, c.s.cursor.measureIndex, c.idx, (e) => ({
          ...e,
          tieToNext: !e.tieToNext,
        })),
      });
    },

    setDynamicLevel: (level, allParts) => {
      const { s, from, trackIds } = dynamicsTarget(allParts);
      const tracks = s.project.tracks.filter((t) => trackIds.includes(t.id));
      const remove = tracks.every((t) => t.measures[from]?.dyn?.level === level);
      set({
        project: editDyn(s.project, trackIds, from, from, (d) => {
          if (remove) delete d.level;
          else d.level = level;
          return d;
        }),
        selection: s.selection ? { ...s.selection } : null,
        statusTone: 'info',
        status: remove
          ? tr('Removed {mark} from bar {bar}', { mark: level, bar: from + 1 })
          : tr('{mark} from bar {bar}', { mark: level, bar: from + 1 }),
      });
    },

    setHairpin: (kind, allParts) => {
      const { s, from, to, trackIds } = dynamicsTarget(allParts);
      const tracks = s.project.tracks.filter((t) => trackIds.includes(t.id));
      let remove = true;
      for (const t of tracks) for (let mi = from; mi <= to; mi++) if (t.measures[mi]?.dyn?.hairpin !== kind) remove = false;
      const name = kind === 'cresc' ? tr('Crescendo') : tr('Decrescendo');
      const bars = from === to ? `${from + 1}` : `${from + 1}-${to + 1}`;
      set({
        project: editDyn(s.project, trackIds, from, to, (d) => {
          if (remove) delete d.hairpin;
          else d.hairpin = kind;
          return d;
        }),
        selection: s.selection ? { ...s.selection } : null,
        statusTone: 'info',
        status: remove
          ? tr('Removed {mark} from bar {bar}', { mark: name, bar: bars })
          : tr('{mark} over bar {bar}', { mark: name, bar: bars }),
      });
    },

    setNoteStress: (stress) => {
      const s = get();
      let targets: { trackId: string; mi: number; ei: number; e: NoteEvent }[] = [];
      if (s.selection) {
        const track = findTrack(s, s.selection.trackId);
        if (track) targets = selectedEvents(s.selection, track).map((x) => ({ trackId: track.id, ...x }));
      } else {
        const c = current();
        if (c) targets = [{ trackId: c.track.id, mi: s.cursor.measureIndex, ei: c.idx, e: c.event }];
      }
      targets = targets.filter((x) => x.e.kind === 'note');
      if (!targets.length) {
        set({ statusTone: 'warning', status: tr('Click a note (or drag across notes) first') });
        return;
      }
      const remove = targets.every((x) => x.e.stress === stress);
      let project = s.project;
      for (const x of targets) {
        project = mapEvent(project, x.trackId, x.mi, x.ei, (e) => {
          const { stress: _old, ...rest } = e;
          return remove ? rest : { ...rest, stress };
        });
      }
      const mark = stress === 'accent' ? tr('Accent') : stress;
      set({
        project,
        selection: s.selection ? { ...s.selection } : null,
        statusTone: 'info',
        status: remove
          ? tr('Removed {mark} from {count} note(s)', { mark, count: targets.length })
          : tr('{mark} on {count} note(s)', { mark, count: targets.length }),
      });
    },

    clearDynamics: (allParts) => {
      const { s, from, to, trackIds } = dynamicsTarget(allParts);
      let project = editDyn(s.project, trackIds, from, to, () => ({}));
      for (const id of trackIds) {
        for (let mi = from; mi <= to; mi++) {
          const m = findTrack({ project }, id)?.measures[mi];
          m?.events.forEach((e, ei) => {
            if (!e.stress) return;
            project = mapEvent(project, id, mi, ei, (x) => {
              const { stress: _old, ...rest } = x;
              return rest;
            });
          });
        }
      }
      const bars = from === to ? `${from + 1}` : `${from + 1}-${to + 1}`;
      set({
        project,
        selection: s.selection ? { ...s.selection } : null,
        statusTone: 'info',
        status: tr('Cleared dynamics in bar {bar}', { bar: bars }),
      });
    },

    toggleFermata: (allParts) => toggleBreathMark('fermata', allParts),
    toggleCaesura: (allParts) => toggleBreathMark('caesura', allParts),

    setCue: (cue, allParts) => {
      const { s, from, trackIds } = dynamicsTarget(allParts);
      const tracks = s.project.tracks.filter((t) => trackIds.includes(t.id));
      const remove = cue === null || tracks.every((t) => t.measures[from]?.cue === cue);
      let project = s.project;
      for (const id of trackIds) {
        project = mapMeasure(project, id, from, (m) => {
          const { cue: _old, ...rest } = m;
          return remove ? rest : { ...rest, cue: cue! };
        });
      }
      const name = cue === 'solo' ? 'Solo' : cue === 'tutti' ? 'Tutti' : 'Solo / Tutti';
      set({
        project,
        selection: s.selection ? { ...s.selection } : null,
        statusTone: 'info',
        status: remove
          ? tr('Removed {mark} from bar {bar}', { mark: name, bar: from + 1 })
          : tr('{mark} from bar {bar}', { mark: name, bar: from + 1 }),
      });
    },

    setRehearsal: (text) => {
      const { s, from } = dynamicsTarget(true);
      const clean = (text ?? '').trim().slice(0, 24);
      const marks = { ...(s.project.rehearsal ?? {}) };
      if (clean) marks[from] = clean;
      else delete marks[from];
      const { rehearsal: _old, ...rest } = s.project;
      set({
        project: Object.keys(marks).length ? { ...rest, rehearsal: marks } : rest,
        selection: s.selection ? { ...s.selection } : null,
        statusTone: 'info',
        status: clean
          ? tr('Rehearsal mark {mark} at bar {bar}', { mark: clean, bar: from + 1 })
          : tr('Removed the rehearsal mark from bar {bar}', { bar: from + 1 }),
      });
    },

    deleteBackward: () => {
      const s = get();
      const track = findTrack(s, s.activeTrackId);
      if (!track) return;
      const { measureIndex, index } = s.cursor;
      if (index === 0) {
        if (measureIndex > 0) get().moveCursor(-1);
        return;
      }
      const project = mapMeasure(s.project, track.id, measureIndex, (m) => ({
        ...m,
        events: m.events.filter((_, i) => i !== index - 1),
      }));
      const cursor = { measureIndex, index: index - 1 };
      set({ project, cursor, cursorPitch: pitchNear(findTrack({ project }, track.id), cursor, s.cursorPitch) });
    },

    deleteForward: () => {
      const s = get();
      const track = findTrack(s, s.activeTrackId);
      if (!track) return;
      const { measureIndex, index } = s.cursor;
      if (index >= track.measures[measureIndex].events.length) return;
      set({
        project: mapMeasure(s.project, track.id, measureIndex, (m) => ({
          ...m,
          events: m.events.filter((_, i) => i !== index),
        })),
      });
    },

    /* lyrics -------------------------------------------------------- */

    beginLyric: () => {
      const s = get();
      const track = findTrack(s, s.activeTrackId);
      if (!track) return;
      const events = track.measures[s.cursor.measureIndex].events;
      let target = events[s.cursor.index - 1];
      if (!target || target.kind !== 'note') target = events.slice(s.cursor.index).find((e) => e.kind === 'note')!;
      if (!target) {
        set({ statusTone: 'warning', status: tr('Place the cursor after a note to add a lyric') });
        return;
      }
      set({ lyricEdit: { trackId: track.id, measureIndex: s.cursor.measureIndex, eventId: target.id } });
    },

    commitLyric: (text, move) => {
      const s = get();
      const le = s.lyricEdit;
      if (!le) return;
      const track = findTrack(s, le.trackId);
      if (!track) return;
      const ei = track.measures[le.measureIndex].events.findIndex((e) => e.id === le.eventId);
      if (ei < 0) {
        set({ lyricEdit: null });
        return;
      }
      const lyric = text.trim() || undefined;
      const project = mapEvent(s.project, track.id, le.measureIndex, ei, (e) => ({ ...e, lyric }));

      // Walk to the next / previous note of the same track, across bars.
      let next: { mi: number; ei: number; id: string } | null = null;
      if (move !== 0) {
        let mi = le.measureIndex;
        let i = ei + move;
        while (mi >= 0 && mi < track.measures.length) {
          const evs = track.measures[mi].events;
          while (i >= 0 && i < evs.length) {
            if (evs[i].kind === 'note') {
              next = { mi, ei: i, id: evs[i].id };
              break;
            }
            i += move;
          }
          if (next) break;
          mi += move;
          if (mi >= 0 && mi < track.measures.length) i = move > 0 ? 0 : track.measures[mi].events.length - 1;
        }
      }
      if (next) {
        set({
          project,
          lyricEdit: { trackId: track.id, measureIndex: next.mi, eventId: next.id },
          cursor: { measureIndex: next.mi, index: next.ei + 1 },
        });
      } else {
        set({ project, lyricEdit: null, cursor: { measureIndex: le.measureIndex, index: ei + 1 } });
      }
    },

    cancelLyric: () => set({ lyricEdit: null }),

    /* tracks -------------------------------------------------------- */

    addPresetTrack: (preset) => {
      const s = get();
      const def = VOICE_PRESETS[preset];
      const base = tr(def.name);
      const sameName = s.project.tracks.filter((t) => t.name === base || t.name.startsWith(`${base} (`)).length;
      const track = createTrack(def, s.project.measureCount, sameName ? `${base} (${sameName + 1})` : base);
      // Instruments join their family in orchestral score order.
      const tracks = [...s.project.tracks];
      tracks.splice(insertIndexFor(tracks, preset), 0, track);
      set({ project: { ...s.project, tracks } });
    },

    addCustomTrack: (name) => {
      const s = get();
      const track = createCustomTrack(name.trim() || tr('Custom Voice'), s.project.measureCount);
      set({ project: { ...s.project, tracks: [...s.project.tracks, track] } });
    },

    removeTrack: (trackId) => {
      const s = get();
      if (s.project.tracks.length <= 1) {
        set({ statusTone: 'warning', status: tr('A project needs at least one voice') });
        return;
      }
      const idx = s.project.tracks.findIndex((t) => t.id === trackId);
      const tracks = s.project.tracks.filter((t) => t.id !== trackId);
      const project = { ...s.project, tracks };
      if (trackId === s.activeTrackId) {
        const next = tracks[Math.min(idx, tracks.length - 1)];
        const cursor = clampCursor(next, s.cursor);
        set({
          project,
          activeTrackId: next.id,
          cursor,
          cursorPitch: pitchNear(next, cursor, defaultCursorPitch(next.clef)),
          lyricEdit: null,
        });
      } else {
        set({ project });
      }
    },

    moveTrack: (trackId, delta) => {
      const idx = get().project.tracks.findIndex((t) => t.id === trackId);
      get().reorderTrack(trackId, idx + delta);
    },

    reorderTrack: (trackId, toIndex) => {
      const s = get();
      const tracks = s.project.tracks.slice();
      const from = tracks.findIndex((t) => t.id === trackId);
      const to = Math.max(0, Math.min(tracks.length - 1, toIndex));
      if (from < 0 || from === to) return;
      const [t] = tracks.splice(from, 1);
      tracks.splice(to, 0, t);
      set({ project: { ...s.project, tracks } });
    },

    renameTrack: (trackId, name) => {
      coalesceKey = `rename:${trackId}`;
      set((s) => ({ project: mapTrack(s.project, trackId, (t) => ({ ...t, name })) }));
    },

    setTrackClef: (trackId, clef) => {
      const s = get();
      const project = mapTrack(s.project, trackId, (t) => ({ ...t, clef }));
      const patch: Partial<EditorState> = { project };
      if (trackId === s.activeTrackId) {
        patch.cursorPitch = pitchNear(findTrack({ project }, trackId), s.cursor, defaultCursorPitch(clef));
      }
      set(patch);
    },

    setTrackRange: (trackId, range) =>
      set((s) => ({ project: mapTrack(s.project, trackId, (t) => ({ ...t, range })) })),
    setTrackInstrument: (trackId, program) =>
      set((s) => ({
        project: mapTrack(s.project, trackId, (t) => {
          const { instrument: _old, ...rest } = t;
          return program === null ? rest : { ...rest, instrument: Math.max(0, Math.min(127, Math.round(program))) };
        }),
      })),
    setAllInstruments: (program) =>
      set((s) => ({
        project: {
          ...s.project,
          tracks: s.project.tracks.map((t) => {
            if (t.clef === 'percussion') return t;
            const { instrument: _old, ...rest } = t;
            return program === null ? rest : { ...rest, instrument: Math.max(0, Math.min(127, Math.round(program))) };
          }),
        },
      })),

    /* project ------------------------------------------------------- */

    setTitle: (title) => {
      coalesceKey = 'title';
      set((s) => ({ project: { ...s.project, title } }));
    },
    setComposer: (composer) => {
      coalesceKey = 'composer';
      set((s) => ({ project: { ...s.project, composer } }));
    },
    setArranger: (arranger) => {
      coalesceKey = 'arranger';
      set((s) => {
        const { arranger: _old, ...rest } = s.project;
        return { project: arranger ? { ...rest, arranger } : rest };
      });
    },
    setMode: (mode) =>
      set((s) => {
        // Samulnori stores strokes, not pitches: it is chosen for a new project only.
        if (mode === 'samulnori' || s.project.mode === 'samulnori') return {};
        const { mode: _old, ...rest } = s.project;
        return { project: mode === 'orchestra' ? { ...rest, mode } : rest };
      }),
    setTempo: (tempo) => set((s) => ({ project: { ...s.project, tempo: Math.max(20, Math.min(300, tempo)) } })),
    setTimeSignature: (timeSignature) => set((s) => ({ project: { ...s.project, timeSignature } })),
    setKeySignature: (keySignature) => set((s) => ({ project: { ...s.project, keySignature } })),
    addMeasure: () => set((s) => ({ project: appendMeasure(s.project) })),

    removeLastMeasure: () => {
      const s = get();
      if (s.project.measureCount <= 1) return;
      const last = s.project.measureCount - 1;
      const project: ScoreProject = {
        ...s.project,
        measureCount: last,
        tracks: s.project.tracks.map((t) => ({ ...t, measures: t.measures.slice(0, last) })),
      };
      if (project.sections) {
        const kept = project.sections.filter((x) => x.measure < last);
        if (kept.length) project.sections = kept;
        else delete project.sections;
      }
      if (project.repeats) {
        const kept = trimRepeats(project);
        if (kept.repeats) project.repeats = kept.repeats;
        else delete project.repeats;
      }
      if (project.rehearsal) {
        const kept = Object.fromEntries(Object.entries(project.rehearsal).filter(([k]) => Number(k) < last));
        if (Object.keys(kept).length) project.rehearsal = kept;
        else delete project.rehearsal;
      }
      const track = findTrack({ project }, s.activeTrackId)!;
      set({ project, cursor: clampCursor(track, s.cursor), lyricEdit: null });
    },

    setStatus: (status, statusTone = 'warning') => set({ status, statusTone }),

    /* history / persistence ----------------------------------------- */

    undo: () => {
      const s = get();
      const prev = s.past[s.past.length - 1];
      if (!prev) return;
      applyingHistory = true;
      set({
        ...restore(prev),
        past: s.past.slice(0, -1),
        future: [snapshotOf(s), ...s.future],
        status: null,
      });
      applyingHistory = false;
      lastChange = { key: null, at: 0 };
    },

    redo: () => {
      const s = get();
      const next = s.future[0];
      if (!next) return;
      applyingHistory = true;
      set({
        ...restore(next),
        past: [...s.past, snapshotOf(s)],
        future: s.future.slice(1),
        status: null,
      });
      applyingHistory = false;
      lastChange = { key: null, at: 0 };
    },

    loadProject: (project, status) => {
      const track = project.tracks[0];
      set({
        project,
        activeTrackId: track.id,
        cursor: { measureIndex: 0, index: 0 },
        cursorPitch: pitchNear(track, { measureIndex: 0, index: 0 }, defaultCursorPitch(track.clef)),
        lyricEdit: null,
        // Samulnori has one view: a leftover choir-grid tab would keep the keys off.
        ...(project.mode === 'samulnori' ? { view: 'editor' as const } : {}),
        status: status ?? null,
        statusTone: 'info',
      });
    },
  };
});

/* ------------------------------------------------------------------ */
/* Derived selectors                                                   */
/* ------------------------------------------------------------------ */

const rangeCache = new WeakMap<VoiceTrack, number>();

/** Number of notes outside the track's recommended range (cached per track identity). */
export function countOutOfRange(track: VoiceTrack): number {
  const hit = rangeCache.get(track);
  if (hit !== undefined) return hit;
  let n = 0;
  if (track.range) {
    for (const m of track.measures) for (const e of m.events) if (isOutOfRange(e, track.range)) n++;
  }
  rangeCache.set(track, n);
  return n;
}

export { rangeLabel };

/* ------------------------------------------------------------------ */
/* History recording and autosave                                      */
/* ------------------------------------------------------------------ */

let autosaveTimer: ReturnType<typeof setTimeout> | undefined;

/** Any other edit, cursor move or voice switch drops the note selection. */
useEditor.subscribe((s, prev) => {
  if (
    s.selection &&
    s.selection === prev.selection &&
    (s.project !== prev.project || s.cursor !== prev.cursor || s.activeTrackId !== prev.activeTrackId)
  )
    useEditor.setState({ selection: null });
});

/**
 * Every action that produces a new project object becomes an undo step, so
 * individual actions do not need to know about history.
 */
useEditor.subscribe((state, prev) => {
  if (state.project === prev.project) return;

  if (!applyingHistory) {
    const key = coalesceKey;
    coalesceKey = null;
    const now = Date.now();
    const merge = key !== null && key === lastChange.key && now - lastChange.at < COALESCE_MS;
    lastChange = { key, at: now };
    if (!merge) {
      const past = [...prev.past, snapshotOf(prev)];
      if (past.length > HISTORY_LIMIT) past.shift();
      useEditor.setState({ past, future: [] });
    } else if (state.future.length) {
      useEditor.setState({ future: [] });
    }
  }

  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    const ok = writeAutosave(useEditor.getState().project);
    if (ok !== useEditor.getState().autosaveOk) useEditor.setState({ autosaveOk: ok });
  }, 500);
});

// Flush the pending autosave when the tab is closed or hidden.
window.addEventListener('pagehide', () => {
  clearTimeout(autosaveTimer);
  writeAutosave(useEditor.getState().project);
});

if (import.meta.env.DEV) {
  (window as unknown as { __editor: typeof useEditor }).__editor = useEditor;
}
