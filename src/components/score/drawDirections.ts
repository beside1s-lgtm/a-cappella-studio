import type { RenderContext, StaveNote } from 'vexflow';
import type { NoteEvent, PartCue } from '../../types/score';
import { CUE_WORD, DYN_FONT } from './drawDynamics';

/**
 * Ensemble directions of the staff modes, shared by the editor columns and the
 * printed score: caesura // after a note, Solo / Tutti above a part. The
 * fermata is a VexFlow articulation (renderColumn buildNote); rehearsal marks
 * live in the repeat marks band (drawRepeats).
 */

/** Writes Solo / Tutti with its left edge at x; returns the width used. */
export function drawCue(ctx: RenderContext, cue: PartCue, x: number, y: number, size: number, color: string): number {
  ctx.save();
  ctx.setFillStyle(color);
  ctx.setFont(DYN_FONT, size * 0.9, 'bold');
  const text = CUE_WORD[cue];
  ctx.fillText(text, x, y);
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

/**
 * Caesuras of one bar: two slanted strokes through the top staff line, halfway
 * between the marked event and the next one (or the bar end).
 */
export function drawCaesuras(
  ctx: RenderContext,
  events: NoteEvent[],
  notes: StaveNote[],
  barRight: number,
  staffTopY: number,
  color: string,
) {
  if (!events.some((e) => e.caesura)) return;
  ctx.save();
  ctx.setStrokeStyle(color);
  ctx.setLineWidth(1.6);
  events.forEach((e, ei) => {
    if (!e.caesura || !notes[ei]) return;
    const end = notes[ei].getNoteHeadEndX();
    const next = notes[ei + 1] ? notes[ei + 1].getNoteHeadBeginX() - 4 : barRight - 2;
    const x = Math.max(end + 5, (end + next) / 2);
    ctx.beginPath();
    for (const dx of [-2.5, 2.5]) {
      ctx.moveTo(x + dx - 3.5, staffTopY + 6);
      ctx.lineTo(x + dx + 3.5, staffTopY - 9);
    }
    ctx.stroke();
  });
  ctx.restore();
}
