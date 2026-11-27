import type { RenderContext } from 'vexflow';
import type { MeasureDynamics, NoteStress, PartCue } from '../../types/score';
import type { HairpinPiece } from '../../lib/dynamics';

/** Dynamics are set in bold italic serif, as in printed music. */
export const DYN_FONT = 'Times New Roman, Georgia, serif';

export interface DynamicsDrawInput {
  /** Text baseline of the dynamics band. */
  y: number;
  /** x of the first note (where a level is written) and of the bar's right edge. */
  left: number;
  right: number;
  /** Bar's left edge, where a continuing hairpin piece begins. */
  barLeft: number;
  dyn: MeasureDynamics | undefined;
  hairpin: HairpinPiece | null;
  /** Notehead centres with their emphasis marks. */
  notes: { x: number; stress?: NoteStress }[];
  size: number;
  color: string;
  /** Solo / Tutti written first in the band (choirs write directions and dynamics above the staff). */
  cue?: PartCue;
}

export function hasDynamicsMarks(d: Pick<DynamicsDrawInput, 'dyn' | 'hairpin' | 'notes' | 'cue'>): boolean {
  return !!(d.dyn?.level || d.hairpin || d.cue || d.notes.some((n) => n.stress));
}

export const CUE_WORD: Record<PartCue, string> = { solo: 'Solo', tutti: 'Tutti' };

/**
 * Draws one bar's dynamics band: the level at the bar start, the bar's piece of
 * a hairpin wedge, and accent / sf / sfz / fp at their notes. Shared by the
 * editor columns and the printed score.
 */
export function drawDynamics(ctx: RenderContext, d: DynamicsDrawInput) {
  if (!hasDynamicsMarks(d)) return;
  ctx.save();
  ctx.setFillStyle(d.color);
  ctx.setStrokeStyle(d.color);
  ctx.setFont(DYN_FONT, d.size, 'bold', 'italic');

  let wedgeStart = d.left - 2;
  let skipFirstNote = false;
  let levelLeft = d.left;
  if (d.cue) {
    ctx.setFont(DYN_FONT, d.size * 0.9, 'bold');
    const word = CUE_WORD[d.cue];
    const x = d.left - 6;
    ctx.fillText(word, x, d.y);
    const w = ctx.measureText(word).width;
    levelLeft = x + w + 6 + d.size * 0.5;
    wedgeStart = x + w + 6;
    ctx.setFont(DYN_FONT, d.size, 'bold', 'italic');
  }
  if (d.dyn?.level) {
    let text: string = d.dyn.level;
    // A mark on the first note shares the bar-start spot: "f" + "sfz" -> "f sfz".
    const first = d.notes[0];
    if (first?.stress && first.stress !== 'accent' && Math.abs(first.x - d.left) < 14) {
      text = `${text} ${first.stress}`;
      skipFirstNote = true;
    }
    const w = ctx.measureText(text).width;
    const x = d.cue ? levelLeft - d.size * 0.5 : Math.max(d.left - 6, d.left - w / 2);
    ctx.fillText(text, x, d.y);
    wedgeStart = x + w + 4;
  }

  d.notes.forEach((n, i) => {
    if (!n.stress || (i === 0 && skipFirstNote)) return;
    if (n.stress === 'accent') {
      const h = d.size * 0.32;
      const cy = d.y - d.size * 0.33;
      ctx.setLineWidth(1.3);
      ctx.beginPath();
      ctx.moveTo(n.x - h * 1.3, cy - h);
      ctx.lineTo(n.x + h * 1.3, cy);
      ctx.lineTo(n.x - h * 1.3, cy + h);
      ctx.stroke();
      return;
    }
    const w = ctx.measureText(n.stress).width;
    ctx.fillText(n.stress, n.x - w / 2, d.y);
  });

  const hp = d.hairpin;
  if (hp) {
    const x0 = hp.starts || d.dyn?.level ? Math.min(wedgeStart, d.right - 10) : d.barLeft;
    const x1 = d.right - (hp.endsBeforeLevel ? 8 : 0);
    const cy = d.y - d.size * 0.33;
    const half = d.size * 0.36;
    ctx.setLineWidth(1.1);
    ctx.beginPath();
    ctx.moveTo(x0, cy - half * hp.open0);
    ctx.lineTo(x1, cy - half * hp.open1);
    ctx.moveTo(x0, cy + half * hp.open0);
    ctx.lineTo(x1, cy + half * hp.open1);
    ctx.stroke();
  }
  ctx.restore();
}
