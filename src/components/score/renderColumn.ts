import {
  Accidental,
  Annotation,
  Articulation,
  Barline,
  Beam,
  Dot,
  Formatter,
  GhostNote,
  Modifier,
  Renderer,
  type RenderContext,
  Stave,
  StaveConnector,
  StaveNote,
  StaveTie,
  Voice,
} from 'vexflow';
import type {
  Alter,
  ClefType,
  KeySignature,
  Measure,
  NoteEvent,
  Pitch,
  TimeSignature,
  VocalRange,
} from '../../types/score';
import {
  clefWrittenOctaveShift,
  eventTicks,
  isOutOfRange,
  keyAlterMap,
  measureCapacity,
  pitchToMidi,
  measureTicks,
} from '../../lib/music';
import { isCrossNotehead } from '../../lib/drums';
import type { HairpinPiece } from '../../lib/dynamics';
import { drawDynamics } from './drawDynamics';
import { drawCaesuras, drawCue } from './drawDirections';
import { drawRepeatMarks, setRepeatBarlines, type BarRepeatView } from './drawRepeats';
import { COLORS, COLUMN_TOP_PAD, LYRIC_OFFSET, ROW_START_PAD, STAVE_OFFSET, TRACK_HEIGHT } from './layout';

export interface TrackRenderInput {
  trackId: string;
  clef: ClefType;
  range: VocalRange | null;
  measure: Measure;
  /** Previous measure's last event ties into this measure's first note. */
  tieIn: boolean;
  /** This measure's last note ties into the next measure's first note. */
  tieOut: boolean;
  /** Selected event range (inclusive event indices) in this measure. */
  selected: { from: number; to: number } | null;
  /** Parts of slurs that pass through this measure. */
  slurs: SlurPiece[];
  /** This bar's piece of a crescendo / decrescendo wedge. */
  hairpin: HairpinPiece | null;
  /** Units the dynamics band moves away from the staff to clear high / low notes. */
  dynShift: number;
  /** Same, for the band above the staff (Solo / Tutti of ensemble parts). */
  aboveShift: number;
}

/**
 * The part of one slur inside one bar. `from` / `to` are event indices, or
 * null when the slur enters from the previous bar / continues into the next.
 * `apex` is the slur's outer height in diatonic steps above the bottom staff
 * line, shared by every piece of the slur so that the pieces meet.
 */
export interface SlurPiece {
  from: number | null;
  to: number | null;
  above: boolean;
  apex: number;
}

export interface ColumnCursor {
  trackIndex: number;
  index: number;
  /** Ghost pitch shown at an insertion point; null in rest mode. */
  pitch: Pitch | null;
}

export interface ColumnRenderOptions {
  tracks: TrackRenderInput[];
  measureIndex: number;
  width: number;
  isRowStart: boolean;
  /** Last column of its row: ties leaving it are drawn as open (partial) ties. */
  isRowEnd: boolean;
  showTimeSig: boolean;
  keySignature: KeySignature;
  timeSignature: TimeSignature;
  scale: number;
  cursor: ColumnCursor | null;
  /** Dynamics under the staff (ensemble); a cappella writes them above, clear of the lyrics. */
  dynamicsBelow: boolean;
  /** Repeat barlines and marks of this bar (all parts), or null. */
  repeat: BarRepeatView | null;
}

export interface HitTrack {
  top: number;
  bottom: number;
  centers: number[];
}

export interface ColumnHitMap {
  tracks: HitTrack[];
  anchors: Map<string, { x: number; y: number }>;
  noteBoxes: Map<string, { x: number; y: number; w: number; h: number }>;
  /** Tick -> x (unscaled) for every event onset plus bar start/end; used by the playhead. */
  marks: { tick: number; x: number }[];
}

export const VF_CLEF: Record<ClefType, string> = {
  treble: 'treble',
  treble_8vb: 'treble',
  alto: 'alto',
  bass: 'bass',
  bass_8vb: 'bass',
  percussion: 'percussion',
};

const ACC: Record<Alter, string> = { [-2]: 'bb', [-1]: 'b', 0: 'n', 1: '#', 2: '##' } as Record<Alter, string>;

/** Our ticks -> VexFlow ghost note durations for padding short voices. */
const GHOST_STEPS: [number, string][] = [
  [384, 'w'],
  [192, 'h'],
  [96, 'q'],
  [48, '8'],
  [24, '16'],
  [12, '32'],
  [6, '64'],
  [3, '128'],
];

export function ghostFill(ticks: number): GhostNote[] {
  const out: GhostNote[] = [];
  let rest = ticks;
  for (const [t, d] of GHOST_STEPS) {
    while (rest >= t) {
      out.push(new GhostNote({ duration: d }));
      rest -= t;
    }
  }
  return out;
}

function writtenKey(p: Pitch, clef: ClefType): string {
  const base = `${p.step.toLowerCase()}/${p.octave + clefWrittenOctaveShift(clef)}`;
  // Drum notation: cymbals and hi-hat use x noteheads.
  return clef === 'percussion' && isCrossNotehead(pitchToMidi(p)) ? `${base}/x2` : base;
}

export function restKey(clef: ClefType): string {
  if (clef === 'bass' || clef === 'bass_8vb') return 'd/3';
  return clef === 'alto' ? 'c/4' : 'b/4';
}

export function buildNote(
  e: NoteEvent,
  clef: ClefType,
  keyMap: Record<string, Alter>,
  carry: Map<string, Alter>,
): StaveNote {
  const vfClef = VF_CLEF[clef];
  if (e.kind === 'rest' || !e.pitch) {
    const n = new StaveNote({ keys: [restKey(clef)], duration: `${e.duration}r`, dots: e.dots, clef: vfClef });
    for (let i = 0; i < e.dots; i++) Dot.buildAndAttach([n], { all: true });
    if (e.fermata) addFermata(n);
    return n;
  }
  const key = writtenKey(e.pitch, clef);
  const n = new StaveNote({ keys: [key], duration: e.duration, dots: e.dots, clef: vfClef, auto_stem: true });
  if (e.fermata) addFermata(n);
  // Accidentals are shown relative to key signature and to earlier notes in the bar.
  // Percussion staff positions carry no key signature or accidentals.
  if (clef === 'percussion') {
    for (let i = 0; i < e.dots; i++) Dot.buildAndAttach([n], { all: true });
    if (e.lyric) reserveLyricSpace(n, e.lyric);
    return n;
  }
  const carryKey = key;
  const active = carry.has(carryKey) ? carry.get(carryKey)! : keyMap[e.pitch.step];
  if (e.pitch.alter !== active) {
    n.addModifier(new Accidental(ACC[e.pitch.alter]), 0);
    carry.set(carryKey, e.pitch.alter);
  }
  for (let i = 0; i < e.dots; i++) Dot.buildAndAttach([n], { all: true });
  if (e.lyric) reserveLyricSpace(n, e.lyric);
  return n;
}

/** Fermata above the note or rest, clear of the staff and the note. */
function addFermata(n: StaveNote) {
  n.addModifier(new Articulation('a@a').setPosition(Modifier.Position.ABOVE), 0);
}

/**
 * Lyrics are painted manually on a shared baseline, but the formatter must still
 * leave room for them. An invisible annotation reserves the horizontal space.
 */
function reserveLyricSpace(n: StaveNote, lyric: string) {
  const pad = String.fromCharCode(0xa0);
  const a = new Annotation(`${pad}${lyric}${pad}`);
  a.setFont(LYRIC_FONT, LYRIC_SIZE);
  a.setStyle({ fillStyle: 'rgba(0,0,0,0)', strokeStyle: 'rgba(0,0,0,0)' });
  n.addModifier(a, 0);
}

export const LYRIC_FONT = 'Inter, Segoe UI, sans-serif';
const LYRIC_SIZE = 12;

const minWidthCache = new WeakMap<Measure, Map<string, number>>();

/**
 * Minimum formatted width of one voice's bar as measured by VexFlow itself.
 * Cached per measure identity, so only edited bars are re-measured.
 */
export function measureMinWidth(m: Measure, clef: ClefType, key: KeySignature): number {
  let per = minWidthCache.get(m);
  if (!per) {
    per = new Map();
    minWidthCache.set(m, per);
  }
  const cacheKey = `${clef}|${key}`;
  const hit = per.get(cacheKey);
  if (hit !== undefined) return hit;
  let w = 0;
  if (m.events.length) {
    try {
      const carry = new Map<string, Alter>();
      const keyMap = keyAlterMap(key);
      const notes = m.events.map((e) => buildNote(e, clef, keyMap, carry));
      const v = new Voice({ num_beats: 4, beat_value: 4 }).setMode(Voice.Mode.SOFT);
      v.addTickables(notes);
      w = new Formatter().joinVoices([v]).preCalculateMinTotalWidth([v]);
    } catch {
      w = m.events.length * 36;
    }
  }
  per.set(cacheKey, w);
  return w;
}

const beamGroupCache = new Map<string, ReturnType<typeof Beam.getDefaultBeamGroups>>();

/**
 * Beat groups for automatic beaming, e.g. quarters in 4/4 and dotted quarters in 6/8.
 * Modern vocal practice: beam by beat, independent of lyric syllables.
 */
export function beamGroupsFor(ts: TimeSignature) {
  const key = `${ts.beats}/${ts.beatValue}`;
  let groups = beamGroupCache.get(key);
  if (!groups) {
    groups = Beam.getDefaultBeamGroups(key);
    beamGroupCache.set(key, groups);
  }
  return groups;
}

/**
 * One half of a tie that crosses a barline: from the notehead at `noteX` to
 * the barline at `edgeX`, where it is flat at its full height. Both halves use
 * the same height and direction, so they meet as one curve.
 */
export function drawTieHalf(ctx: RenderContext, n: StaveNote, noteX: number, edgeX: number) {
  const line = n.getKeyProps()[0]?.line ?? 0;
  // Stems go down from the middle line up, and ties curve away from the stem.
  const dir = line >= 3 ? -1 : 1;
  const y = n.getYs()[0] + 7 * dir;
  const len = Math.abs(edgeX - noteX);
  const s = Math.sign(edgeX - noteX) || 1;
  const near = (h: number): [number, number] => [noteX + s * len * 0.3, y + dir * h * 0.7];
  const far = (h: number): [number, number] => [edgeX - s * len * 0.35, y + dir * h];
  const OUTER = 6.5;
  const INNER = 4.5;
  ctx.beginPath();
  ctx.moveTo(noteX, y);
  ctx.bezierCurveTo(...near(OUTER), ...far(OUTER), edgeX, y + dir * OUTER);
  ctx.lineTo(edgeX, y + dir * INNER);
  ctx.bezierCurveTo(...far(INNER), ...near(INNER), noteX, y);
  ctx.closePath();
  ctx.fill();
}

type Pt = [number, number];

/**
 * Filled curve with ends `p0` / `p1`, drawn `T` thick in the middle and
 * `t0` / `t1` thick at the ends (0 at noteheads, T where pieces join).
 */
function fillCurve(ctx: RenderContext, p0: Pt, c1: Pt, c2: Pt, p1: Pt, inward: number, t0: number, t1: number) {
  const T = 2;
  ctx.beginPath();
  ctx.moveTo(...p0);
  ctx.bezierCurveTo(...c1, ...c2, ...p1);
  ctx.lineTo(p1[0], p1[1] + inward * t1);
  ctx.bezierCurveTo(c2[0], c2[1] + inward * T, c1[0], c1[1] + inward * T, p0[0], p0[1] + inward * t0);
  ctx.closePath();
  ctx.fill();
}

/** Draws one slur piece. Pieces end at the barline flat at the apex height, so neighbours join. */
export function drawSlurPiece(ctx: RenderContext, stave: Stave, notes: StaveNote[], sp: SlurPiece, leftEdge: number) {
  const space = stave.getSpacingBetweenLines();
  const d = sp.above ? -1 : 1; // screen direction away from the notes
  const apexY = stave.getYForLine(4) - (sp.apex * space) / 2;
  const at = (i: number | null): Pt | null => {
    const n = i === null ? undefined : notes[i];
    if (!n) return null;
    return [(n.getNoteHeadBeginX() + n.getNoteHeadEndX()) / 2, n.getYs()[0] + d * space];
  };
  const a = at(sp.from);
  const b = at(sp.to);
  const rightEdge = stave.getX() + stave.getWidth();
  const inward = -d;
  if (a && b) {
    const len = Math.max(1, b[0] - a[0]);
    const ends = (a[1] + b[1]) / 2;
    const reach = Math.max(4, Math.min(14, len * 0.12));
    const outer = sp.above ? Math.min(apexY, Math.min(a[1], b[1]) - reach) : Math.max(apexY, Math.max(a[1], b[1]) + reach);
    const cy = ends + (outer - ends) / 0.75;
    fillCurve(ctx, a, [a[0] + len * 0.25, cy], [b[0] - len * 0.25, cy], b, inward, 0, 0);
  } else if (a) {
    const len = Math.max(1, rightEdge - a[0]);
    fillCurve(ctx, a, [a[0] + len * 0.3, a[1] + (apexY - a[1]) * 0.85], [rightEdge - len * 0.35, apexY], [rightEdge, apexY], inward, 0, 2);
  } else if (b) {
    const len = Math.max(1, b[0] - leftEdge);
    fillCurve(ctx, [leftEdge, apexY], [leftEdge + len * 0.35, apexY], [b[0] - len * 0.3, b[1] + (apexY - b[1]) * 0.85], b, inward, 2, 0);
  } else {
    fillCurve(ctx, [leftEdge, apexY], [leftEdge + 10, apexY], [rightEdge - 10, apexY], [rightEdge, apexY], inward, 2, 2);
  }
}

function paint(n: StaveNote, color: string) {
  n.setStyle({ fillStyle: color, strokeStyle: color });
}

/**
 * Renders one measure column (the same bar for every visible voice) into `el`.
 * Called only when that column's inputs change, which keeps edits local.
 */
export function renderColumn(el: HTMLDivElement, opts: ColumnRenderOptions): ColumnHitMap {
  const { tracks, width, scale, isRowStart, keySignature, timeSignature } = opts;
  el.innerHTML = '';
  const height = COLUMN_TOP_PAD + tracks.length * TRACK_HEIGHT;
  const renderer = new Renderer(el, Renderer.Backends.SVG);
  renderer.resize(Math.ceil((width + 1) * scale), Math.ceil(height * scale));
  const ctx = renderer.getContext();
  ctx.scale(scale, scale);
  ctx.setFillStyle(COLORS.ink);
  ctx.setStrokeStyle(COLORS.ink);

  const staveX = isRowStart ? ROW_START_PAD : 0;
  const staveW = width - staveX;
  const keyMap = keyAlterMap(keySignature);
  const capacity = measureCapacity(timeSignature);

  const staves = tracks.map((t, i) => {
    const y = COLUMN_TOP_PAD + i * TRACK_HEIGHT + STAVE_OFFSET - 40; // Stave adds ~4 spaces of headroom
    const stave = new Stave(staveX, y, staveW);
    stave.setStyle({ strokeStyle: COLORS.ink, fillStyle: COLORS.ink });
    if (!isRowStart) stave.setBegBarType(Barline.type.NONE);
    if (isRowStart) {
      if (t.clef === 'treble_8vb') stave.addClef('treble', 'default', '8vb');
      else if (t.clef === 'bass_8vb') stave.addClef('bass', 'default', '8vb');
      else stave.addClef(VF_CLEF[t.clef]);
      if (t.clef !== 'percussion') stave.addKeySignature(keySignature);
    }
    // Every bar is numbered: the editor shows the score as one long line.
    if (i === 0) stave.setMeasure(opts.measureIndex + 1);
    if (opts.showTimeSig) stave.addTimeSignature(`${timeSignature.beats}/${timeSignature.beatValue}`);
    return stave;
  });

  setRepeatBarlines(staves, opts.repeat, opts.isRowEnd, false);
  if (opts.repeat?.r?.start && staves.length > 1) Stave.formatBegModifiers(staves);

  // Align note start across voices so beats line up vertically.
  const noteStart = Math.max(...staves.map((s) => s.getNoteStartX()));
  staves.forEach((s) => s.setNoteStartX(noteStart));
  staves.forEach((s) => s.setContext(ctx).draw());

  if (isRowStart && staves.length > 1) {
    new StaveConnector(staves[0], staves[staves.length - 1]).setType('bracket').setContext(ctx).draw();
    new StaveConnector(staves[0], staves[staves.length - 1]).setType('singleLeft').setContext(ctx).draw();
  } else if (isRowStart && staves.length === 1) {
    new StaveConnector(staves[0], staves[0]).setType('singleLeft').setContext(ctx).draw();
  }

  // Build voices.
  const beamGroups = beamGroupsFor(timeSignature);
  const maxTicks = Math.max(capacity, ...tracks.map((t) => measureTicks(t.measure)));
  const perTrack = tracks.map((t, ti) => {
    const carry = new Map<string, Alter>();
    const notes = t.measure.events.map((e, ei) => {
      const n = buildNote(e, t.clef, keyMap, carry);
      const inRange = !!t.selected && ei >= t.selected.from && ei <= t.selected.to;
      const selected = inRange || (opts.cursor && opts.cursor.trackIndex === ti && opts.cursor.index - 1 === ei);
      if (selected) paint(n, COLORS.selected);
      else if (isOutOfRange(e, t.range)) paint(n, COLORS.warning);
      return n;
    });
    let used = 0;
    for (const e of t.measure.events) used += eventTicks(e);
    const voice = new Voice({ num_beats: timeSignature.beats, beat_value: timeSignature.beatValue });
    voice.setMode(Voice.Mode.SOFT);
    voice.addTickables([...notes, ...ghostFill(maxTicks - used)]);
    // Beams must exist before formatting: they hide flags and set stem directions.
    const beams = notes.length > 1 ? Beam.generateBeams(notes, { groups: beamGroups, beam_rests: false }) : [];
    return { notes, voice, beams };
  });

  const formatWidth = Math.max(40, staves[0].getNoteEndX() - noteStart - 14);
  const formatter = new Formatter();
  perTrack.forEach((p) => formatter.joinVoices([p.voice]));
  formatter.format(
    perTrack.map((p) => p.voice),
    formatWidth,
  );
  // Drag selection: a tinted band behind the selected notes.
  tracks.forEach((t, ti) => {
    if (!t.selected || !t.measure.events.length) return;
    const notes = perTrack[ti].notes;
    // Absolute positions need the stave, which voice.draw() would only set later.
    notes.forEach((n) => n.setStave(staves[ti]));
    const first =notes[Math.max(0, t.selected.from)];
    const last = notes[Math.min(notes.length - 1, t.selected.to)];
    if (!first || !last) return;
    const top = staves[ti].getYForLine(0) - 14;
    const bottom = staves[ti].getYForLine(4) + 14;
    const x0 = first.getAbsoluteX() - 6;
    const x1 = last.getNoteHeadEndX() + 6;
    ctx.save();
    ctx.setFillStyle(COLORS.selection);
    ctx.fillRect(x0, top, x1 - x0, bottom - top);
    ctx.restore();
  });

  perTrack.forEach((p, i) => {
    p.voice.draw(ctx, staves[i]);
    p.beams.forEach((b) => b.setContext(ctx).draw());
  });

  const hit: ColumnHitMap = { tracks: [], anchors: new Map(), noteBoxes: new Map(), marks: [] };

  // Onset positions are vertically aligned across voices, so one tick map serves all.
  const tickX = new Map<number, number>([[0, noteStart]]);
  tracks.forEach((t, ti) => {
    let tick = 0;
    t.measure.events.forEach((e, ei) => {
      const x = perTrack[ti].notes[ei].getAbsoluteX();
      tickX.set(tick, Math.min(tickX.get(tick) ?? Infinity, x));
      tick += eventTicks(e);
    });
  });
  tickX.set(maxTicks, staves[0].getNoteEndX());
  hit.marks = [...tickX.entries()].sort((a, b) => a[0] - b[0]).map(([tick, x]) => ({ tick, x }));

  tracks.forEach((t, ti) => {
    const stave = staves[ti];
    const { notes } = perTrack[ti];
    const events = t.measure.events;
    const trackTop = COLUMN_TOP_PAD + ti * TRACK_HEIGHT;

    // Whole-bar rest placeholder for empty bars.
    if (events.length === 0) {
      const rest = new StaveNote({ keys: [restKey(t.clef)], duration: 'wr', clef: VF_CLEF[t.clef], align_center: true });
      paint(rest, COLORS.muted);
      const v = new Voice({ num_beats: timeSignature.beats, beat_value: timeSignature.beatValue }).setMode(Voice.Mode.SOFT);
      v.addTickables([rest]);
      new Formatter().joinVoices([v]).format([v], formatWidth);
      v.draw(ctx, stave);
    }

    // Ties. Across a barline in the same row, each column draws its half of
    // one continuous curve that meets the other half at the barline. Across a
    // line break the usual open ties are drawn on both rows.
    ctx.setFillStyle(COLORS.ink);
    events.forEach((e, ei) => {
      if (e.kind !== 'note' || !e.tieToNext) return;
      const next = events[ei + 1];
      if (next) {
        if (next.kind === 'note') {
          new StaveTie({ first_note: notes[ei], last_note: notes[ei + 1], first_indices: [0], last_indices: [0] })
            .setContext(ctx)
            .draw();
        }
      } else if (t.tieOut) {
        if (opts.isRowEnd) {
          new StaveTie({ first_note: notes[ei], last_note: null, first_indices: [0], last_indices: [0] })
            .setContext(ctx)
            .draw();
        } else {
          drawTieHalf(ctx, notes[ei], notes[ei].getTieRightX(), stave.getX() + stave.getWidth());
        }
      }
    });
    if (t.tieIn && events[0]?.kind === 'note') {
      if (isRowStart) {
        new StaveTie({ first_note: null, last_note: notes[0], first_indices: [0], last_indices: [0] })
          .setContext(ctx)
          .draw();
      } else {
        drawTieHalf(ctx, notes[0], notes[0].getTieLeftX(), stave.getX());
      }
    }

    // Slurs (pieces that leave or enter the bar meet their neighbours at the barline).
    const leftEdge = isRowStart ? noteStart - 6 : stave.getX();
    t.slurs.forEach((sp) => drawSlurPiece(ctx, stave, notes, sp, leftEdge));
    drawCaesuras(ctx, events, notes, stave.getX() + stave.getWidth(), trackTop + STAVE_OFFSET, COLORS.ink);
    // Ensemble parts write dynamics below the staff, so Solo / Tutti gets the band above.
    if (opts.dynamicsBelow && t.measure.cue) {
      drawCue(ctx, t.measure.cue, (events.length ? notes[0].getAbsoluteX() + 4 : noteStart + 4) - 6, trackTop + 19 - t.aboveShift, 14, COLORS.ink);
    }

    // Dynamics band.
    drawDynamics(ctx, {
      y: trackTop + (opts.dynamicsBelow ? 91 + t.dynShift : 19 - t.dynShift),
      left: events.length ? notes[0].getAbsoluteX() + 4 : noteStart + 4,
      right: stave.getX() + stave.getWidth(),
      barLeft: isRowStart ? noteStart - 6 : stave.getX(),
      dyn: t.measure.dyn,
      hairpin: t.hairpin,
      notes: events.map((e, ei) => ({
        x: (notes[ei].getNoteHeadBeginX() + notes[ei].getNoteHeadEndX()) / 2,
        stress: e.kind === 'note' ? e.stress : undefined,
      })),
      size: 14,
      color: COLORS.ink,
      cue: opts.dynamicsBelow ? undefined : t.measure.cue,
    });

    // Lyrics on a shared baseline, range markers, hit targets.
    const centers: number[] = [];
    const lyricY = trackTop + LYRIC_OFFSET;
    ctx.setFont(LYRIC_FONT, LYRIC_SIZE, 'normal');
    events.forEach((e, ei) => {
      const n = notes[ei];
      const svgEl = n.getSVGElement?.();
      if (svgEl) svgEl.setAttribute('data-note-id', e.id);
      const cx = (n.getNoteHeadBeginX() + n.getNoteHeadEndX()) / 2;
      const bb = n.getBoundingBox?.();
      const ny = n.getYs?.()?.[0] ?? (trackTop + STAVE_OFFSET + 20);
      hit.noteBoxes.set(e.id, {
        x: cx,
        y: ny,
        w: bb ? bb.getW() : 12,
        h: bb ? bb.getH() : 12,
      });
      centers.push(cx);
      hit.anchors.set(e.id, { x: cx, y: lyricY });
      if (e.lyric) {
        const w = ctx.measureText(e.lyric).width;
        ctx.setFillStyle(COLORS.ink);
        ctx.fillText(e.lyric, cx - w / 2, lyricY);
      }
      if (isOutOfRange(e, t.range)) {
        ctx.setFillStyle(COLORS.warning);
        ctx.beginPath();
        ctx.moveTo(cx - 4, trackTop + 4);
        ctx.lineTo(cx + 4, trackTop + 4);
        ctx.lineTo(cx, trackTop + 10);
        ctx.closePath();
        ctx.fill();
      }
    });
    hit.tracks.push({ top: trackTop, bottom: trackTop + TRACK_HEIGHT, centers });

    // Overfull bar indicator.
    if (measureTicks(t.measure) > capacity) {
      ctx.setFillStyle(COLORS.warning);
      ctx.fillRect(staveX + 2, stave.getYForLine(0) - 7, staveW - 4, 2);
    }

    // Insertion cursor.
    if (opts.cursor && opts.cursor.trackIndex === ti) {
      const idx = opts.cursor.index;
      let x: number;
      if (events.length === 0) x = noteStart + 4;
      else if (idx < events.length) x = notes[idx].getAbsoluteX() - 8;
      else x = notes[events.length - 1].getNoteHeadEndX() + 10;
      const top = stave.getYForLine(0);
      ctx.setFillStyle(COLORS.cursor);
      ctx.fillRect(x - 1, top - 12, 2, stave.getYForLine(4) - top + 24);
      if (opts.cursor.pitch && (idx === events.length || events.length === 0)) {
        const probe = new StaveNote({
          keys: [writtenKey(opts.cursor.pitch, t.clef)],
          duration: 'q',
          clef: VF_CLEF[t.clef],
        });
        const gy = stave.getYForNote(probe.getKeyProps()[0].line);
        ctx.save();
        ctx.setFillStyle('rgba(37, 99, 235, 0.45)');
        ctx.beginPath();
        ctx.arc(x + 9, gy, 4.5, 0, Math.PI * 2, false);
        ctx.fill();
        ctx.restore();
      }
    }
  });

  // Ending brackets, segno / coda and jump texts above the first staff.
  if (opts.repeat && staves.length) {
    const first = perTrack[0].notes[0];
    drawRepeatMarks(ctx, {
      y: COLUMN_TOP_PAD - 4,
      barLeft: isRowStart ? noteStart - 6 : staves[0].getX(),
      barRight: staves[0].getX() + staves[0].getWidth(),
      startX: first ? first.getAbsoluteX() : noteStart + 4,
      view: opts.repeat,
      size: 13,
      color: COLORS.ink,
    });
  }

  ctx.setFillStyle(COLORS.ink);
  return hit;
}
