import { Barline, Beam, Formatter, Renderer, type RenderContext, Stave, StaveConnector, StaveNote, StaveTie, Voice } from 'vexflow';
import type { Alter, ClefType, NoteEvent, ScoreProject, VoicePreset, VoiceTrack } from '../types/score';
import { eventTicks, keyAlterMap, measureCapacity, measureTicks } from '../lib/music';
import { t as tr } from '../i18n';
import {
  beamGroupsFor,
  buildNote,
  drawSlurPiece,
  ghostFill,
  LYRIC_FONT,
  restKey,
  VF_CLEF,
} from '../components/score/renderColumn';
import { slurPiecesFor, staffSteps, tieInFor, tieOutFor } from '../components/score/scoreGeometry';

/**
 * Printed score layout: A4 pages with 15 mm margins, systems of every part
 * broken to fill the line width, pages filled top to bottom. Drawing units are
 * VexFlow units (10 per staff space), scaled to CSS pixels by `scale`.
 *
 * Collision rules: bar widths come from VexFlow's own minimum width per bar
 * (which reserves room for lyric syllables), and the gap under each staff is
 * sized from the lowest note, stem, slur and lyric line of that staff in that
 * system, so notes and lyrics of neighbouring staves never overlap.
 */

const MM = 96 / 25.4;
export const PAGE_W_MM = 210;
export const PAGE_H_MM = 297;
export const MARGIN_MM = 15;
/** Content box in CSS px. */
export const CONTENT_W = (PAGE_W_MM - 2 * MARGIN_MM) * MM;
export const CONTENT_H = (PAGE_H_MM - 2 * MARGIN_MM) * MM;

/** First-page header (title, credits) and later-page header (page number), in px. */
export const TITLE_BLOCK_H = 74;
export const PAGE_NO_H = 22;

const STAFF_H = 40;
const LYRIC_SIZE = 10.5;
const NAME_SIZE = 11;
const NAME_FONT = 'Malgun Gothic, Apple SD Gothic Neo, Noto Sans KR, Segoe UI, sans-serif';
const BRACKET_W = 16; // room left of the staves for brackets
const MIN_GAP = 26; // staff bottom to next staff top
const SYS_GAP = 34; // between systems
const TOP_PAD = 26; // above the first staff: measure number, tempo

type Family = 'woodwind' | 'brass' | 'percussion' | 'strings' | 'voice';

const FAMILY: Partial<Record<VoicePreset, Family>> = {
  flute: 'woodwind',
  oboe: 'woodwind',
  clarinet: 'woodwind',
  bassoon: 'woodwind',
  horn: 'brass',
  trumpet: 'brass',
  trombone: 'brass',
  tuba: 'brass',
  timpani: 'percussion',
  vocal_percussion: 'percussion',
  violin1: 'strings',
  violin2: 'strings',
  viola: 'strings',
  cello: 'strings',
  contrabass: 'strings',
};

const ABBR: Partial<Record<VoicePreset, string>> = {
  flute: 'Fl.',
  oboe: 'Ob.',
  clarinet: 'Cl.',
  bassoon: 'Bsn.',
  horn: 'Hn.',
  trumpet: 'Tpt.',
  trombone: 'Tbn.',
  tuba: 'Tba.',
  timpani: 'Timp.',
  violin1: 'Vln. I',
  violin2: 'Vln. II',
  viola: 'Vla.',
  cello: 'Vc.',
  contrabass: 'Cb.',
};

/** Short part name for systems after the first (ensemble scores). */
function shortName(track: VoiceTrack): string {
  const abbr = ABBR[track.preset];
  if (!abbr) return track.name;
  const num = /\s(\d+)$/.exec(track.name)?.[1];
  return num ? `${abbr} ${num}` : abbr;
}

let measureCanvas: CanvasRenderingContext2D | null = null;
function textWidth(text: string, size: number, font: string, weight = 'normal'): number {
  measureCanvas ??= document.createElement('canvas').getContext('2d');
  if (!measureCanvas) return text.length * size * 0.6;
  // VexFlow's setFont treats numeric sizes as points, so measure in points too.
  measureCanvas.font = `${weight} ${size}pt ${font}`;
  return measureCanvas.measureText(text).width;
}

/** Width taken by clef, key and (optionally) time signature at a system start. */
const headerCache = new Map<string, number>();
function headerWidth(clefs: ClefType[], project: ScoreProject, withTime: boolean): number {
  const key = `${[...new Set(clefs)].join(',')}|${project.keySignature}|${withTime}`;
  const hit = headerCache.get(key);
  if (hit !== undefined) return hit;
  let w = 0;
  for (const c of new Set(clefs)) {
    const s = new Stave(0, 0, 400);
    addStartModifiers(s, c, project, withTime);
    w = Math.max(w, s.getNoteStartX());
  }
  headerCache.set(key, w);
  return w;
}

function addStartModifiers(s: Stave, clef: ClefType, project: ScoreProject, withTime: boolean) {
  if (clef === 'treble_8vb') s.addClef('treble', 'default', '8vb');
  else if (clef === 'bass_8vb') s.addClef('bass', 'default', '8vb');
  else s.addClef(VF_CLEF[clef]);
  if (clef !== 'percussion') s.addKeySignature(project.keySignature);
  if (withTime) s.addTimeSignature(`${project.timeSignature.beats}/${project.timeSignature.beatValue}`);
}

/* ------------------------------------------------------------------ */
/* Horizontal: bars per system                                         */
/* ------------------------------------------------------------------ */

interface SystemPlan {
  first: number; // first measure index
  widths: number[]; // stave width per bar (units), first includes the header
  indent: number; // names column (units)
  header: number;
}

/** Notes for printing: lyrics are drawn separately, so no width reservation (VexFlow overrates Hangul widths). */
function printNotes(events: NoteEvent[], clef: ClefType, keyMap: Record<string, Alter>): StaveNote[] {
  const carry = new Map<string, Alter>();
  return events.map((e) => buildNote(e.lyric ? { ...e, lyric: undefined } : e, clef, keyMap, carry));
}

/** Less proportional spacing than VexFlow's default (10), closer to engraved scores. */
const FORMAT_OPTS = { softmaxFactor: 4 };
const LYRIC_PAD = 5; // minimum space between neighbouring syllables

/**
 * Stave width a bar needs: VexFlow's minimum for the notes, widened until no
 * two lyric syllables of one staff touch (checked on the formatted positions).
 */
function barNeed(project: ScoreProject, mi: number): number {
  const ms = project.tracks.map((t) => t.measures[mi]);
  const keyMap = keyAlterMap(project.keySignature);
  const capacity = measureCapacity(project.timeSignature);
  const maxTicks = Math.max(capacity, ...ms.map((m) => measureTicks(m)));
  const build = () =>
    project.tracks.map((t) => {
      const events = t.measures[mi]?.events ?? [];
      const notes = printNotes(events, t.clef, keyMap);
      let used = 0;
      for (const e of events) used += eventTicks(e);
      const voice = new Voice({ num_beats: project.timeSignature.beats, beat_value: project.timeSignature.beatValue }).setMode(Voice.Mode.SOFT);
      voice.addTickables([...notes, ...ghostFill(maxTicks - used)]);
      if (notes.length > 1) Beam.generateBeams(notes, { groups: beamGroupsFor(project.timeSignature), beam_rests: false });
      return { events, notes, voice };
    });
  let per = build();
  let f = new Formatter(FORMAT_OPTS);
  per.forEach((p) => f.joinVoices([p.voice]));
  let fw = Math.max(40, f.preCalculateMinTotalWidth(per.map((p) => p.voice)) * 1.12 + 14);
  for (let iter = 0; iter < 12; iter++) {
    if (iter > 0) {
      per = build();
      f = new Formatter(FORMAT_OPTS);
      per.forEach((p) => f.joinVoices([p.voice]));
    }
    f.format(
      per.map((p) => p.voice),
      fw,
    );
    let worst = 1;
    for (const p of per) {
      // Spacing grows roughly in proportion to the format width, so the
      // tightest pair of syllables says how much wider the bar must be.
      let prev: { cx: number; w: number } | null = null;
      p.events.forEach((e, ei) => {
        if (!e.lyric) return;
        const n = p.notes[ei];
        const cx = n.getTickContext().getX() + 5;
        const w = textWidth(e.lyric, LYRIC_SIZE, LYRIC_FONT);
        if (prev) {
          const required = (prev.w + w) / 2 + LYRIC_PAD;
          worst = Math.max(worst, required / Math.max(1, cx - prev.cx));
        }
        prev = { cx, w };
      });
      const last = prev as { cx: number; w: number } | null;
      if (last && last.cx + last.w / 2 > fw + 12) worst = Math.max(worst, (last.cx + last.w / 2) / (fw + 12));
    }
    if (worst <= 1) break;
    fw *= Math.min(1.8, Math.max(1.04, worst * 1.02));
  }
  // Format width + the stave's own padding (see drawSystem), with a floor for empty bars.
  return Math.max(70, fw + 34);
}

function planSystems(project: ScoreProject, lineW: number, names: { full: number; short: number }): SystemPlan[] {
  const needs = Array.from({ length: project.measureCount }, (_, mi) => barNeed(project, mi));
  const clefs = project.tracks.map((t) => t.clef);
  const systems: SystemPlan[] = [];
  let mi = 0;
  while (mi < project.measureCount) {
    const firstSystem = systems.length === 0;
    const indent = firstSystem ? names.full : names.short;
    const header = headerWidth(clefs, project, firstSystem);
    const avail = lineW - indent - BRACKET_W;
    const bars: number[] = [];
    let used = header;
    while (mi + bars.length < project.measureCount) {
      const need = needs[mi + bars.length];
      if (bars.length > 0 && used + need > avail) break;
      bars.push(need);
      used += need;
    }
    // Stretch to the full line; the last system only when it is mostly full.
    const last = mi + bars.length >= project.measureCount;
    const room = Math.max(0, avail - used);
    const natural = bars.reduce((a, b) => a + b, 0);
    const fill = used / avail;
    const stretch = last && fill < 0.7 ? Math.min(room, natural * 0.15) : room;
    const widths = bars.map((b, i) => b + (stretch * b) / natural + (i === 0 ? header : 0));
    systems.push({ first: mi, widths, indent, header });
    mi += bars.length;
  }
  return systems;
}

/* ------------------------------------------------------------------ */
/* Vertical: staff spacing per system                                  */
/* ------------------------------------------------------------------ */

interface StaffExtent {
  above: number; // units above the top line
  below: number; // units below the bottom line (notes, stems, slurs)
  lyrics: boolean;
}

function staffExtent(track: VoiceTrack, from: number, to: number): StaffExtent {
  let top = 8;
  let bottom = 0;
  let lyrics = false;
  for (let mi = from; mi < to; mi++) {
    for (const e of track.measures[mi]?.events ?? []) {
      if (e.lyric) lyrics = true;
      if (e.kind !== 'note' || !e.pitch) continue;
      const st = staffSteps(e.pitch, track.clef);
      const up = st < 4;
      top = Math.max(top, st + (up ? 7 : 1));
      bottom = Math.min(bottom, st - (up ? 1 : 7));
    }
    for (const sp of slurPiecesFor(track, mi)) {
      if (sp.above) top = Math.max(top, sp.apex + 1);
      else bottom = Math.min(bottom, sp.apex - 1);
    }
  }
  return { above: (top - 8) * 5, below: -bottom * 5, lyrics };
}

const LYRIC_GAP = 17; // lowest notation to lyric baseline
const LYRIC_DESCENT = 6;

interface SystemVertical {
  staffTop: number[]; // top line y of each staff, relative to system top
  /** Room kept above the first staff (clef tops, high notes). */
  firstAbove: number;
  lyricY: (number | null)[];
  height: number;
}

function systemVertical(project: ScoreProject, from: number, to: number): SystemVertical {
  const ext = project.tracks.map((t) => staffExtent(t, from, to));
  const staffTop: number[] = [];
  const lyricY: (number | null)[] = [];
  const firstAbove = Math.max(18, ext[0]?.above ?? 0);
  let y = TOP_PAD + firstAbove;
  ext.forEach((e, i) => {
    staffTop.push(y);
    const bottom = y + STAFF_H;
    const ly = e.lyrics ? bottom + Math.max(e.below, 10) + LYRIC_GAP : null;
    lyricY.push(ly);
    const used = ly !== null ? ly + LYRIC_DESCENT - bottom : e.below;
    const next = ext[i + 1];
    if (next) y = bottom + Math.max(MIN_GAP, used + next.above + 12);
    else y = bottom + used;
  });
  return { staffTop, firstAbove, lyricY, height: y };
}

/* ------------------------------------------------------------------ */
/* Pages                                                               */
/* ------------------------------------------------------------------ */

export interface PrintedSystem {
  plan: SystemPlan;
  vertical: SystemVertical;
  /** Top of the system on its page, in px from the top of the content box. */
  y: number;
}

export interface PrintedPage {
  number: number;
  systems: PrintedSystem[];
}

export interface PrintLayout {
  scale: number;
  pages: PrintedPage[];
  names: { full: string[]; short: string[] };
}

const SCALES = [0.75, 0.68, 0.6, 0.53, 0.47, 0.42];

export function layoutScore(project: ScoreProject): PrintLayout {
  const orchestra = project.mode === 'orchestra';
  const full = project.tracks.map((t) => t.name);
  const short = project.tracks.map((t) => (orchestra ? shortName(t) : ''));
  const nameW = (list: string[]) => {
    const w = Math.max(0, ...list.map((n) => (n ? textWidth(n, NAME_SIZE, NAME_FONT) : 0)));
    return w > 0 ? w + 10 : 0;
  };
  let chosen: PrintLayout | null = null;
  for (const scale of SCALES) {
    const lineW = CONTENT_W / scale;
    const plans = planSystems(project, lineW, { full: nameW(full), short: nameW(short) });
    const systems = plans.map((plan) => ({ plan, vertical: systemVertical(project, plan.first, plan.first + plan.widths.length) }));
    const tallest = Math.max(...systems.map((s) => s.vertical.height)) * scale;
    chosen = { scale, pages: paginate(systems, scale), names: { full, short } };
    if (tallest <= CONTENT_H - TITLE_BLOCK_H) break;
  }
  return chosen!;
}

function paginate(systems: { plan: SystemPlan; vertical: SystemVertical }[], scale: number): PrintedPage[] {
  const pages: PrintedPage[] = [];
  let page: PrintedPage = { number: 1, systems: [] };
  let y = TITLE_BLOCK_H;
  for (const s of systems) {
    const h = s.vertical.height * scale;
    if (page.systems.length > 0 && y + h > CONTENT_H) {
      pages.push(page);
      page = { number: pages.length + 1, systems: [] };
      y = PAGE_NO_H;
    }
    page.systems.push({ ...s, y });
    y += h + SYS_GAP * scale;
  }
  pages.push(page);

  // Spread systems over each full page, as engraved scores do.
  pages.forEach((p, pi) => {
    const n = p.systems.length;
    if (n < 2) return;
    const last = p.systems[n - 1];
    const bottom = last.y + last.vertical.height * scale;
    const spare = CONTENT_H - bottom;
    const isLast = pi === pages.length - 1;
    if (isLast && bottom < CONTENT_H * 0.7) return;
    const extra = Math.min(spare / (n - 1), 48);
    p.systems.forEach((s, i) => (s.y += extra * i));
  });
  return pages;
}

/* ------------------------------------------------------------------ */
/* Drawing                                                             */
/* ------------------------------------------------------------------ */

const INK = '#111111';

function familyOf(t: VoiceTrack): Family {
  return FAMILY[t.preset] ?? 'voice';
}

/** Consecutive runs of one family get one bracket and joined barlines (ensemble scores). */
function groupsOf(project: ScoreProject): [number, number][] {
  const tracks = project.tracks;
  if (project.mode !== 'orchestra') return [[0, tracks.length - 1]];
  const out: [number, number][] = [];
  tracks.forEach((t, i) => {
    const prev = out[out.length - 1];
    if (prev && familyOf(tracks[prev[1]]) === familyOf(t)) prev[1] = i;
    else out.push([i, i]);
  });
  return out;
}

export function drawPage(el: HTMLElement, project: ScoreProject, layout: PrintLayout, page: PrintedPage): void {
  const { scale } = layout;
  const renderer = new Renderer(el as HTMLDivElement, Renderer.Backends.SVG);
  renderer.resize(Math.floor(CONTENT_W), Math.floor(CONTENT_H));
  const ctx = renderer.getContext();
  ctx.scale(scale, scale);
  ctx.setFillStyle(INK);
  ctx.setStrokeStyle(INK);
  for (const sys of page.systems) drawSystem(ctx, project, layout, sys, page.number === 1 && sys === page.systems[0]);
}

function drawSystem(ctx: RenderContext, project: ScoreProject, layout: PrintLayout, sys: PrintedSystem, firstOfScore: boolean) {
  const { plan, vertical } = sys;
  const top = sys.y / layout.scale;
  const tracks = project.tracks;
  const orchestra = project.mode === 'orchestra';
  const isFirstSystem = plan.first === 0;
  const keyMap = keyAlterMap(project.keySignature);
  const capacity = measureCapacity(project.timeSignature);
  const beamGroups = beamGroupsFor(project.timeSignature);
  const groups = groupsOf(project);
  const lastBar = project.measureCount - 1;
  const x0 = plan.indent + BRACKET_W;

  // notes[track][bar in system]
  const allNotes: StaveNote[][][] = tracks.map(() => []);
  const allStaves: Stave[][] = tracks.map(() => []);

  let x = x0;
  plan.widths.forEach((w, bi) => {
    const mi = plan.first + bi;
    const rowStart = bi === 0;
    const staves = tracks.map((t, ti) => {
      const s = new Stave(x, top + vertical.staffTop[ti] - 40, w);
      s.setStyle({ strokeStyle: INK, fillStyle: INK });
      if (rowStart) addStartModifiers(s, t.clef, project, isFirstSystem);
      else s.setBegBarType(Barline.type.NONE);
      if (mi === lastBar) s.setEndBarType(Barline.type.END);
      if (rowStart && ti === 0 && firstOfScore) s.setTempo({ duration: 'q', bpm: project.tempo }, -6);
      return s;
    });
    const noteStart = Math.max(...staves.map((s) => s.getNoteStartX()));
    staves.forEach((s) => s.setNoteStartX(noteStart));
    staves.forEach((s) => s.setContext(ctx).draw());

    // Barlines run through each bracket group in ensemble scores; choirs keep
    // them per staff so lyrics stay clear.
    if (orchestra) {
      for (const [a, b] of groups) {
        if (a === b) continue;
        new StaveConnector(staves[a], staves[b]).setType(mi === lastBar ? 'boldDoubleRight' : 'singleRight').setContext(ctx).draw();
      }
    }

    const maxTicks = Math.max(capacity, ...tracks.map((t) => measureTicks(t.measures[mi])));
    const per = tracks.map((t) => {
      const events = t.measures[mi]?.events ?? [];
      const notes = printNotes(events, t.clef, keyMap);
      let used = 0;
      for (const e of events) used += eventTicks(e);
      const voice = new Voice({ num_beats: project.timeSignature.beats, beat_value: project.timeSignature.beatValue });
      voice.setMode(Voice.Mode.SOFT);
      voice.addTickables([...notes, ...ghostFill(maxTicks - used)]);
      const beams = notes.length > 1 ? Beam.generateBeams(notes, { groups: beamGroups, beam_rests: false }) : [];
      return { notes, voice, beams };
    });
    const formatWidth = Math.max(40, staves[0].getNoteEndX() - noteStart - 14);
    const formatter = new Formatter(FORMAT_OPTS);
    per.forEach((p) => formatter.joinVoices([p.voice]));
    formatter.format(
      per.map((p) => p.voice),
      formatWidth,
    );
    per.forEach((p, ti) => {
      p.voice.draw(ctx, staves[ti]);
      p.beams.forEach((b) => b.setContext(ctx).draw());
      if (p.notes.length === 0) {
        const t = tracks[ti];
        const rest = new StaveNote({ keys: [restKey(t.clef)], duration: 'wr', clef: VF_CLEF[t.clef], align_center: true });
        const v = new Voice({ num_beats: project.timeSignature.beats, beat_value: project.timeSignature.beatValue }).setMode(Voice.Mode.SOFT);
        v.addTickables([rest]);
        new Formatter().joinVoices([v]).format([v], formatWidth);
        v.draw(ctx, staves[ti]);
      }
      allNotes[ti].push(p.notes);
      allStaves[ti].push(staves[ti]);
    });
    x += w;
  });

  // System start: line through all staves, brackets, part names, bar number.
  const firstStaves = allStaves.map((s) => s[0]);
  if (firstStaves.length > 1) {
    new StaveConnector(firstStaves[0], firstStaves[firstStaves.length - 1]).setType('singleLeft').setContext(ctx).draw();
  } else if (firstStaves.length === 1) {
    new StaveConnector(firstStaves[0], firstStaves[0]).setType('singleLeft').setContext(ctx).draw();
  }
  for (const [a, b] of groups) {
    if (b > a) new StaveConnector(firstStaves[a], firstStaves[b]).setType('bracket').setContext(ctx).draw();
  }

  const names = isFirstSystem ? layout.names.full : layout.names.short;
  ctx.setFont(NAME_FONT, NAME_SIZE, 'normal');
  tracks.forEach((_, ti) => {
    const name = names[ti];
    if (!name) return;
    const w = textWidth(name, NAME_SIZE, NAME_FONT);
    const yMid = top + vertical.staffTop[ti] + STAFF_H / 2 + NAME_SIZE * 0.45;
    ctx.fillText(name, plan.indent - 6 - w, yMid);
  });

  if (!isFirstSystem) {
    const label = String(plan.first + 1);
    const size = 11;
    ctx.setFont('Segoe UI, sans-serif', size, 'normal');
    const w = textWidth(label, size, 'Segoe UI, sans-serif');
    const bx = x0 + 2;
    const boxH = size * 1.33 + 6; // font sizes are points
    const by = top + vertical.staffTop[0] - vertical.firstAbove - boxH - 2;
    ctx.save();
    ctx.setLineWidth(0.9);
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + w + 8, by);
    ctx.lineTo(bx + w + 8, by + boxH);
    ctx.lineTo(bx, by + boxH);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
    ctx.setFillStyle(INK);
    ctx.fillText(label, bx + 4, by + boxH - 4.5);
  }

  // Ties, slurs and lyrics per staff.
  tracks.forEach((t, ti) => {
    const bars = allNotes[ti];
    ctx.setFillStyle(INK);
    bars.forEach((notes, bi) => {
      const mi = plan.first + bi;
      const events = t.measures[mi]?.events ?? [];
      events.forEach((e, ei) => {
        if (e.kind !== 'note' || !e.tieToNext) return;
        const next = events[ei + 1];
        if (next) {
          if (next.kind === 'note')
            new StaveTie({ first_note: notes[ei], last_note: notes[ei + 1], first_indices: [0], last_indices: [0] }).setContext(ctx).draw();
          return;
        }
        if (!tieOutFor(t, mi)) return;
        const nextBar = bars[bi + 1];
        new StaveTie({ first_note: notes[ei], last_note: nextBar ? nextBar[0] : null, first_indices: [0], last_indices: [0] })
          .setContext(ctx)
          .draw();
      });
      if (bi === 0 && tieInFor(t, mi) && events[0]?.kind === 'note') {
        new StaveTie({ first_note: null, last_note: notes[0], first_indices: [0], last_indices: [0] }).setContext(ctx).draw();
      }
      const stave = allStaves[ti][bi];
      const leftEdge = bi === 0 ? stave.getNoteStartX() - 6 : stave.getX();
      slurPiecesFor(t, mi).forEach((sp) => drawSlurPiece(ctx, stave, notes, sp, leftEdge));
    });

    const ly = vertical.lyricY[ti];
    if (ly === null) return;
    ctx.setFont(LYRIC_FONT, LYRIC_SIZE, 'normal');
    bars.forEach((notes, bi) => {
      const events = t.measures[plan.first + bi]?.events ?? [];
      events.forEach((e, ei) => {
        if (!e.lyric) return;
        const n = notes[ei];
        const cx = (n.getNoteHeadBeginX() + n.getNoteHeadEndX()) / 2;
        const w = textWidth(e.lyric, LYRIC_SIZE, LYRIC_FONT);
        ctx.fillText(e.lyric, cx - w / 2, top + ly);
      });
    });
  });
}

/** Text for the page header, translated. */
export function creditLines(project: ScoreProject): { composer: string; arranger: string } {
  return {
    composer: project.composer.trim(),
    arranger: project.arranger?.trim() ? tr('Arr. {name}', { name: project.arranger.trim() }) : '',
  };
}
