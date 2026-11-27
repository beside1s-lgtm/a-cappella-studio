import { Barline, Glyph, type RenderContext, Stave } from 'vexflow';
import type { BarRepeat, ScoreProject } from '../../types/score';
import { barRepeat, endingShape, jumpLabel, type EndingShape } from '../../lib/repeats';
import { DYN_FONT } from './drawDynamics';

/**
 * Repeat signs of the staff modes, shared by the editor columns and the
 * printed score. Barlines (|: and :|) are set on the VexFlow staves; the marks
 * band above the first staff carries ending brackets, segno / coda signs and
 * the texts at the bar end (x3, Fine, To Coda, D.C. / D.S.).
 */

/** Everything one bar needs to draw its repeat marks. */
export interface BarRepeatView {
  r: BarRepeat | undefined;
  ending: EndingShape | null;
  /** D.C. / D.S. text with its "al Fine" / "al Coda" ending, or ''. */
  jumpText: string;
  /** The next bar opens with |: (this bar then leaves its end barline to it). */
  nextStart: boolean;
  /** Rehearsal mark in a box at the bar start ('' when none). */
  rehearsal: string;
}

export function barRepeatView(project: ScoreProject, mi: number): BarRepeatView | null {
  const r = barRepeat(project, mi);
  const ending = endingShape(project, mi);
  const nextStart = !!barRepeat(project, mi + 1)?.start;
  const rehearsal = project.mode === 'samulnori' ? '' : (project.rehearsal?.[mi] ?? '');
  if (!r && !ending && !nextStart && !rehearsal) return null;
  return { r, ending, jumpText: r ? jumpLabel(project, r) : '', nextStart, rehearsal };
}

export function sameRepeatView(a: BarRepeatView | null, b: BarRepeatView | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** True when the bar writes something in the marks band (not only barlines). */
export function hasBandMarks(v: BarRepeatView | null): boolean {
  if (!v) return false;
  const r = v.r;
  return !!(v.rehearsal || v.ending || v.jumpText || r?.segno || r?.coda || r?.fine || r?.toCoda || (r?.end && (r.times ?? 2) > 2));
}

/** Text written at the right end of the bar, or ''. */
function endText(v: BarRepeatView): string {
  const r = v.r;
  if (!r) return '';
  const parts: string[] = [];
  if (r.fine) parts.push('Fine');
  if (r.toCoda) parts.push('To Coda');
  if (v.jumpText) parts.push(v.jumpText);
  return parts.join('   ');
}

/** Extra bar width the repeat marks need (barline dots, bar-end texts). */
export function repeatExtraWidth(v: BarRepeatView | null, bodyWidth: number, size: number): number {
  if (!v) return 0;
  let extra = 0;
  if (v.r?.start) extra += 14;
  if (v.r?.end) extra += 10;
  const text = endText(v);
  // Rough italic serif width; leaves room for the ending label and the coda glyph.
  const need = text ? text.length * size * 0.66 + (v.r?.toCoda ? size * 1.6 : 0) + (v.ending?.begin ? size * 2 : 0) + 16 : 0;
  return extra + Math.max(0, need - bodyWidth);
}

/**
 * Barlines of one bar's staves. `rowEnd`: last bar of its line (it keeps its own
 * end barline). `last`: last bar of the piece (final double bar).
 */
export function setRepeatBarlines(staves: Stave[], v: BarRepeatView | null, rowEnd: boolean, last: boolean) {
  if (!v) return;
  for (const s of staves) {
    if (v.r?.start) s.setBegBarType(Barline.type.REPEAT_BEGIN);
    if (v.r?.end) s.setEndBarType(Barline.type.REPEAT_END);
    else if (v.nextStart && !rowEnd && !last) s.setEndBarType(Barline.type.NONE);
  }
}

export interface RepeatDrawInput {
  /** Baseline of the marks band (just above the first staff's top notation). */
  y: number;
  barLeft: number;
  barRight: number;
  /** Where signs at the start of the bar go (first note). */
  startX: number;
  view: BarRepeatView;
  /** Font size of the band texts (VexFlow points). */
  size: number;
  color: string;
}

/** Draws the marks band of one bar. */
export function drawRepeatMarks(ctx: RenderContext, d: RepeatDrawInput) {
  const { view: v, y, size } = d;
  if (!hasBandMarks(v)) return;
  ctx.save();
  ctx.setFillStyle(d.color);
  ctx.setStrokeStyle(d.color);

  // Ending bracket: a line over the bar, hooks down at its start (and at its end when closed).
  let signX = d.startX;
  const e = v.ending;
  if (e) {
    const top = y - size * 1.25;
    const hookBottom = y + 2;
    const x0 = d.barLeft + (e.begin ? 2 : 0);
    const x1 = d.barRight - (e.end ? 3 : 0);
    ctx.setLineWidth(1);
    ctx.beginPath();
    if (e.begin) {
      ctx.moveTo(x0, hookBottom);
      ctx.lineTo(x0, top);
    } else ctx.moveTo(x0, top);
    ctx.lineTo(x1, top);
    if (e.closed) ctx.lineTo(x1, hookBottom);
    ctx.stroke();
    if (e.begin) {
      ctx.setFont('Times New Roman, Georgia, serif', size * 0.85, 'bold');
      const label = `${e.number}.`;
      ctx.fillText(label, x0 + 4, top + size * 0.95);
      signX = Math.max(signX, x0 + 4 + ctx.measureText(label).width + 6);
    }
  }

  // Rehearsal mark: bold text in a box at the bar start (after the measure number).
  if (v.rehearsal) {
    const fs = size * 0.9;
    ctx.setFont('Segoe UI, Arial, sans-serif', fs, 'bold');
    const w = ctx.measureText(v.rehearsal).width;
    const x = e?.begin ? signX : Math.max(d.barLeft + 2, d.startX - 6);
    const top = y - fs * 0.95;
    const h = fs * 1.2;
    ctx.setLineWidth(1.2);
    ctx.beginPath();
    ctx.rect(x, top, w + 8, h);
    ctx.stroke();
    ctx.fillText(v.rehearsal, x + 4, top + h - fs * 0.28);
    signX = x + w + 14;
  }

  // Segno / coda at the bar start. VexFlow centres these glyphs on x.
  const scale = size / 14;
  const segnoPt = 28 * scale;
  const codaPt = 24 * scale;
  const segno = (left: number) => Glyph.renderGlyph(ctx, left + segnoPt * 0.25, y, segnoPt, 'segno', { category: 'segno' });
  const coda = (left: number) => Glyph.renderGlyph(ctx, left + codaPt * 0.45, y - codaPt * 0.27, codaPt, 'coda', { category: 'coda' });
  const r = v.r;
  if (r?.segno) {
    segno(signX);
    signX += segnoPt * 0.5 + 6;
  }
  if (r?.coda) coda(signX);

  // Texts at the bar end, right aligned; "x3" sits right over the end repeat.
  let right = d.barRight - 4;
  if (r?.end && (r.times ?? 2) > 2) {
    ctx.setFont('Segoe UI, sans-serif', size * 0.85, 'bold');
    const t = `×${r.times}`;
    const w = ctx.measureText(t).width;
    ctx.fillText(t, right - w, y);
    right -= w + 8;
  }
  if (r?.toCoda) {
    // The coda sign follows the words.
    const gw = codaPt * 0.9;
    coda(right - gw);
    right -= gw + 4;
  }
  const words = endText({ ...v, r: r && { ...r, toCoda: false } });
  const texts = r?.toCoda ? [words, 'To Coda'].filter(Boolean).join('   ') : words;
  if (texts) {
    ctx.setFont(DYN_FONT, size, 'bold', 'italic');
    const w = ctx.measureText(texts).width;
    ctx.fillText(texts, right - w, y);
  }
  ctx.restore();
}
