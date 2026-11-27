import type { Measure, NoteEvent, SamulSection, ScoreProject, VoiceTrack } from '../types/score';
import { pitchToMidi } from '../lib/music';
import { beatTempo, CELL, cellsPerRow, cellLyric, groupsFor, readRow, rowHasLyric, type Cell } from './grid';
import { DYNAMIC_SYL, strokeByCode, strokeText, type SamulNotation } from './strokes';
import { t as tr } from '../i18n';

/**
 * Samulnori grid score drawing, shared by the editor and the printed score.
 * Output is SVG markup (strings), one block per header / instrument name / row,
 * stacked vertically. Layout follows the usual practice-book notation:
 *
 *   <Passage title>                            [|||] = 100
 *   marks (x ban, <|, ...)
 *   Instrument name
 *   [badge]      ^
 *   |gaeng: ke : ke |gaeng:    :    | ... |  |  x2
 *     |  continuation rows step to the right  |
 *
 * A beat is a box with solid sides; its cells are split by dotted lines.
 */

export type SamulOrder = 'instrument' | 'jangdan';

export const SAMUL_FONT = "'Batang','BatangChe','Nanum Myeongjo','Noto Serif KR',serif";
const UI_FONT = "'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR',sans-serif";

export interface Geo {
  width: number;
  cells: number;
  cellW: number;
  rowH: number;
  /** Space left of the row for a grace stroke written before the first cell. */
  lead: number;
  /** Instrument name column (row-by-row order only). */
  nameW: number;
  indentStep: number;
  capW: number;
  font: number;
  small: number;
  /** Syllables or symbols in the cells. */
  notation: SamulNotation;
}

export type Block =
  | { kind: 'section'; h: number; section: SamulSection | null; mi: number }
  | { kind: 'name'; h: number; track: VoiceTrack }
  | {
      kind: 'row';
      h: number;
      track: VoiceTrack;
      mi: number;
      indent: number;
      named: boolean;
      first: boolean;
      /** Fixed strip height above the cells (editor line, so bars of one instrument align). */
      above?: number;
      /** Editor line: bars follow each other with no end cap or gap; repeat count and note go above the bar end. */
      line?: boolean;
      /** Fixed lyric strip height under the cells (editor line); otherwise from the row's own lyrics. */
      lyricH?: number;
    }
  | { kind: 'gap'; h: number };

const ROW_GAP = 7;
const MAX_INDENT = 2;

/**
 * Drawing sizes. Print fits the cells to the page width; the editor passes a
 * fixed `cellW` (one long line per instrument, scrolled sideways) with no
 * name column or indents.
 */
export function makeGeo(
  project: ScoreProject,
  width: number,
  order: SamulOrder,
  fixedCellW?: number,
  notation: SamulNotation = 'syllable',
): Geo {
  const cells = cellsPerRow(project.timeSignature);
  const lead = 14;
  const line = fixedCellW !== undefined;
  const nameW = !line && order === 'jangdan' ? 58 : 0;
  const indentStep = !line && order === 'instrument' ? 18 : 0;
  const right = 64; // repeat count and note after the row
  const avail = width - lead - nameW - indentStep * MAX_INDENT - right;
  const cellW = fixedCellW ?? Math.max(16, Math.min(46, Math.floor(avail / (cells + 0.5))));
  const rowH = Math.max(20, Math.min(28, Math.round(cellW * 0.7)));
  const font = Math.max(10, Math.min(16, Math.round(cellW * 0.42)));
  return { width, cells, cellW, rowH, lead, nameW, indentStep, capW: Math.round(cellW * 0.5), font, small: Math.max(8, Math.round(font * 0.66)), notation };
}

/** Height of the strip above a row: room for accents and badges when the row has any. */
export function aboveH(m: Measure | undefined): number {
  if (!m) return 4;
  if (m.marks?.dynamics?.length) return 16;
  return m.events.some((e) => e.accent) ? 12 : 4;
}

/** Height of the lyric (chant) strip under a row: only when the row has lyrics. */
export const LYRIC_H = 18;
export function lyricH(m: Measure | undefined): number {
  return rowHasLyric(m) ? LYRIC_H : 0;
}

export function rowOriginX(geo: Geo, indent: number): number {
  return geo.lead + geo.nameW + indent * geo.indentStep;
}

/** Passages as measure ranges; rows before the first passage form an untitled one. */
export function passageRanges(project: ScoreProject): { section: SamulSection | null; from: number; to: number }[] {
  const secs = (project.sections ?? []).filter((s) => s.measure < project.measureCount);
  const out: { section: SamulSection | null; from: number; to: number }[] = [];
  if (!secs.length || secs[0].measure > 0) out.push({ section: null, from: 0, to: secs[0]?.measure ?? project.measureCount });
  secs.forEach((s, i) => out.push({ section: s, from: s.measure, to: secs[i + 1]?.measure ?? project.measureCount }));
  return out.filter((r) => r.to > r.from);
}

export function sectionH(section: SamulSection | null): number {
  if (!section) return 0;
  return 30 + (section.marks?.trim() ? 18 : 0);
}

const NAME_H = 22;

export function layoutBlocks(project: ScoreProject, geo: Geo, order: SamulOrder): Block[] {
  const blocks: Block[] = [];
  for (const r of passageRanges(project)) {
    if (r.section) blocks.push({ kind: 'section', h: sectionH(r.section), section: r.section, mi: r.from });
    if (order === 'instrument') {
      for (const t of project.tracks) {
        blocks.push({ kind: 'name', h: NAME_H, track: t });
        for (let mi = r.from; mi < r.to; mi++) {
          const k = mi - r.from;
          blocks.push({
            kind: 'row',
            h: aboveH(t.measures[mi]) + geo.rowH + ROW_GAP + lyricH(t.measures[mi]),
            track: t,
            mi,
            indent: k % (MAX_INDENT + 1),
            named: false,
            first: k === 0,
          });
        }
        blocks.push({ kind: 'gap', h: 8 });
      }
    } else {
      for (let mi = r.from; mi < r.to; mi++) {
        project.tracks.forEach((t, i) => {
          blocks.push({
            kind: 'row',
            h: aboveH(t.measures[mi]) + geo.rowH + 3 + lyricH(t.measures[mi]),
            track: t,
            mi,
            indent: 0,
            named: true,
            first: i === 0,
          });
        });
        blocks.push({ kind: 'gap', h: 12 });
      }
    }
    blocks.push({ kind: 'gap', h: 10 });
  }
  return blocks;
}

/* ------------------------------------------------------------------ */
/* SVG markup                                                           */
/* ------------------------------------------------------------------ */

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Rough text width: Hangul, CJK and full-width signs one em, others about half. */
function textW(s: string, size: number): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    const wide = (c >= 0x1100 && c <= 0x11ff) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xff00 && c <= 0xffef);
    w += wide ? size : size * 0.55;
  }
  return w;
}

function svg(w: number, h: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${r1(w)}" height="${r1(h)}" viewBox="0 0 ${r1(w)} ${r1(h)}">${body}</svg>`;
}

export function sectionSvg(project: ScoreProject, geo: Geo, section: SamulSection, mi: number): string {
  const groups = groupsFor(project, mi);
  const per = groups[0] ?? 3;
  const tempo = section.tempoText?.trim() || String(beatTempo(project, mi));
  const title = section.title.trim() ? `<${section.title.trim()}>` : '';
  const jangdan = section.jangdan?.trim() ?? '';
  const boxW = 10;
  const boxH = 14;
  const tempoLabel = `≒ ${tempo}`; // ≒
  const labelW = tempoLabel.length * 8 + 6;
  let body = '';
  let x = 0;
  // Jangdan name first, in a frame, so a change of jangdan stands out at the passage head.
  if (jangdan) {
    const w = textW(jangdan, 15) + 14;
    body += `<rect x="0.75" y="2.5" width="${r1(w)}" height="21" rx="3" fill="none" stroke="#111" stroke-width="1.5"/>`;
    body += `<text x="${r1(0.75 + w / 2)}" y="18.5" text-anchor="middle" font-family="${SAMUL_FONT}" font-size="15" font-weight="700" fill="#111">${esc(jangdan)}</text>`;
    x = w + 10;
  }
  if (title) body += `<text x="${r1(x)}" y="18" font-family="${SAMUL_FONT}" font-size="15" font-weight="700" fill="#111">${esc(title)}</text>`;
  const textEnd = x + (title ? textW(title, 15) : 0);
  const bx = Math.min(geo.width - labelW - per * boxW - 4, Math.max(260, geo.width * 0.62, textEnd + 18));
  body += `<rect x="${bx}" y="5" width="${per * boxW}" height="${boxH}" fill="none" stroke="#111" stroke-width="1.2"/>`;
  for (let i = 1; i < per; i++) {
    body += `<line x1="${bx + i * boxW}" y1="5" x2="${bx + i * boxW}" y2="${5 + boxH}" stroke="#111" stroke-width="0.8" stroke-dasharray="1.5 1.5"/>`;
  }
  body += `<text x="${bx + per * boxW + 6}" y="17" font-family="${SAMUL_FONT}" font-size="14" fill="#111">${esc(tempoLabel)}</text>`;
  if (section.marks?.trim()) {
    body += `<text x="2" y="42" font-family="${SAMUL_FONT}" font-size="14" fill="#111">${esc(section.marks.trim())}</text>`;
  }
  return svg(geo.width, sectionH(section), body);
}

export function nameSvg(geo: Geo, track: VoiceTrack): string {
  return svg(geo.width, NAME_H, `<text x="0" y="16" font-family="${UI_FONT}" font-size="13.5" fill="#111">${esc(track.name)}</text>`);
}

interface Slot {
  x: number;
  w: number;
  e: NoteEvent;
}

function slotsOf(row: Cell[], ox: number, cw: number): Slot[] {
  const out: Slot[] = [];
  row.forEach((c, i) => {
    const x = ox + i * cw;
    if (c.kind === 'full') out.push({ x, w: cw, e: c.e });
    else {
      out.push({ x, w: cw / 2, e: c.a });
      out.push({ x: x + cw / 2, w: cw / 2, e: c.b });
    }
  });
  return out;
}

/** One row of one instrument. Returns the SVG and its height (the block height without the gap). */
export function rowSvg(project: ScoreProject, geo: Geo, block: Extract<Block, { kind: 'row' }>): string {
  const m = block.track.measures[block.mi];
  const above = block.above ?? aboveH(m);
  const lyr = block.lyricH ?? lyricH(m);
  const h = above + geo.rowH + 2 + lyr;
  const ox = rowOriginX(geo, block.indent);
  const cw = geo.cellW;
  const y0 = above;
  const y1 = above + geo.rowH;
  const endX = ox + geo.cells * cw;
  const capX = endX + geo.capW;
  const row = m ? readRow(m, geo.cells) : [];
  const slots = slotsOf(row, ox, cw);
  let body = '';

  if (block.named) {
    body += `<text x="0" y="${r1(y0 + geo.rowH * 0.68)}" font-family="${UI_FONT}" font-size="11.5" fill="#111">${esc(block.track.name)}</text>`;
  }

  // Shading under everything else.
  for (const s of slots) {
    if (s.e.shade) body += `<rect x="${r1(s.x)}" y="${y0}" width="${r1(s.w)}" height="${geo.rowH}" fill="#c9c9c9"/>`;
  }

  // Frame: thick top/bottom and outer sides, solid beat lines, dotted cell lines.
  body += `<line x1="${ox}" y1="${y0}" x2="${r1(capX)}" y2="${y0}" stroke="#111" stroke-width="1.4"/>`;
  body += `<line x1="${ox}" y1="${y1}" x2="${r1(capX)}" y2="${y1}" stroke="#111" stroke-width="1.4"/>`;
  body += `<line x1="${ox}" y1="${y0}" x2="${ox}" y2="${y1}" stroke="#111" stroke-width="1.6"/>`;
  body += `<line x1="${r1(capX)}" y1="${y0}" x2="${r1(capX)}" y2="${y1}" stroke="#111" stroke-width="1.6"/>`;
  const groups = groupsFor(project, block.mi);
  let c = 0;
  for (const g of groups) {
    for (let k = 1; k < g; k++) {
      const x = r1(ox + (c + k) * cw);
      body += `<line x1="${x}" y1="${y0}" x2="${x}" y2="${y1}" stroke="#333" stroke-width="0.8" stroke-dasharray="1.6 1.8"/>`;
    }
    c += g;
    const x = r1(ox + c * cw);
    body += `<line x1="${x}" y1="${y0}" x2="${x}" y2="${y1}" stroke="#111" stroke-width="1"/>`;
  }

  // Strokes, grace strokes and accents.
  const base = r1(y0 + geo.rowH * 0.72);
  slots.forEach((s, i) => {
    const e = s.e;
    if (e.kind !== 'note' || !e.pitch) return;
    const { text, small } = strokeText(strokeByCode(pitchToMidi(e.pitch)), geo.notation);
    const fs = small ? geo.small : s.w < cw ? Math.min(geo.font, Math.round(cw * 0.36)) : geo.font;
    // Syllables start at the cell's left edge (book style); symbols sit in the middle of their slot.
    const sym = geo.notation === 'symbol';
    const tx = sym ? s.x + s.w / 2 : s.x + 2.5;
    const anchor = sym ? ' text-anchor="middle"' : '';
    body += `<text x="${r1(tx)}" y="${base}"${anchor} font-family="${SAMUL_FONT}" font-size="${fs}" fill="#111">${esc(text)}</text>`;
    if (e.grace) {
      const g = strokeText(strokeByCode(pitchToMidi(e.grace)), geo.notation);
      const gx = i === 0 ? ox - 2 : s.x - 1.5;
      body += `<text x="${r1(gx)}" y="${base}" text-anchor="end" font-family="${SAMUL_FONT}" font-size="${geo.small}" fill="#111">${esc(g.text)}</text>`;
    }
    if (e.accent) {
      const cx = sym ? tx : tx + fs * 0.5;
      const ty = above - 3;
      body +=
        e.accent === 'up'
          ? `<path d="M${r1(cx - 4.5)} ${ty} L${r1(cx + 4.5)} ${ty} L${r1(cx)} ${ty - 8} Z" fill="#111"/>`
          : `<path d="M${r1(cx - 4.5)} ${ty - 8} L${r1(cx + 4.5)} ${ty - 8} L${r1(cx)} ${ty} Z" fill="#111"/>`;
    }
  });

  // Lyrics (chant words) under the cells.
  if (lyr) {
    row.forEach((c, i) => {
      const text = cellLyric(c);
      if (!text) return;
      body += `<text x="${r1(ox + i * cw + 2.5)}" y="${r1(y1 + 14)}" font-family="${SAMUL_FONT}" font-size="12.5" fill="#111">${esc(text)}</text>`;
    });
  }

  // Dynamics badges above the row.
  for (const d of m?.marks?.dynamics ?? []) {
    const x = r1(ox + (d.tick / CELL) * cw + 1);
    body += `<rect x="${x}" y="1" width="13" height="13" rx="1.5" fill="#e8eefc" stroke="#222" stroke-width="0.9"/>`;
    body += `<text x="${r1(x + 6.5)}" y="11.4" text-anchor="middle" font-family="${UI_FONT}" font-size="9.5" font-weight="700" fill="#111">${DYNAMIC_SYL[d.level]}</text>`;
  }

  if (block.line) {
    // Continuous line: marks above the end of the bar, right-aligned.
    const t = [m?.marks?.repeat ? `×${m.marks.repeat}` : '', m?.marks?.note?.trim() ?? ''].filter(Boolean).join(' ');
    if (t) {
      body += `<text x="${r1(endX - 3)}" y="${above - 3}" text-anchor="end" font-family="${UI_FONT}" font-size="11.5" font-weight="700" fill="#111">${esc(t)}</text>`;
    }
    return svg(geo.width, h, body);
  }

  // Repeat count and note after the row.
  let lx = capX + 8;
  if (m?.marks?.repeat) {
    const t = `×${m.marks.repeat}`;
    body += `<text x="${r1(lx)}" y="${base}" font-family="${SAMUL_FONT}" font-size="14" fill="#111">${t}</text>`;
    lx += t.length * 9 + 6;
  }
  if (m?.marks?.note?.trim()) {
    body += `<text x="${r1(lx)}" y="${base}" font-family="${UI_FONT}" font-size="11.5" fill="#111">${esc(m.marks.note.trim())}</text>`;
  }
  return svg(geo.width, h, body);
}

/** Markup of any block (gaps are empty). */
export function blockSvg(project: ScoreProject, geo: Geo, b: Block): string {
  switch (b.kind) {
    case 'section':
      return b.section ? sectionSvg(project, geo, b.section, b.mi) : '';
    case 'name':
      return nameSvg(geo, b.track);
    case 'row':
      return rowSvg(project, geo, b);
    default:
      return '';
  }
}

/** Cell and part under an x position in a row (null outside the cells). */
export function hitCell(geo: Geo, indent: number, x: number): { cell: number; half: 1 | 2 } | null {
  const ox = rowOriginX(geo, indent);
  const rel = (x - ox) / geo.cellW;
  if (rel < 0 || rel >= geo.cells) return null;
  const cell = Math.floor(rel);
  return { cell, half: rel - cell < 0.5 ? 1 : 2 };
}

export const orderLabel = (o: SamulOrder) => (o === 'instrument' ? tr('By instrument') : tr('By jangdan row'));
