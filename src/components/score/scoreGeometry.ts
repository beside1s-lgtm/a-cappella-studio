import type { ClefType, Pitch, VoiceTrack } from '../../types/score';
import { clefWrittenOctaveShift } from '../../lib/music';
import { hairpinPieceFor } from '../../lib/dynamics';
import type { SlurPiece } from './renderColumn';

/** Tie and slur geometry shared by the editor score and the printed score. */

export function tieInFor(track: VoiceTrack, mi: number): boolean {
  if (mi === 0) return false;
  const prev = track.measures[mi - 1]?.events;
  const last = prev?.[prev.length - 1];
  return !!(last && last.kind === 'note' && last.tieToNext);
}

export function tieOutFor(track: VoiceTrack, mi: number): boolean {
  const events = track.measures[mi]?.events;
  const last = events?.[events.length - 1];
  const next = track.measures[mi + 1]?.events[0];
  return !!(last && last.kind === 'note' && last.tieToNext && next?.kind === 'note');
}

const STEP_INDEX: Record<string, number> = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
/** Diatonic step of the bottom staff line, in written pitch (E4 treble, G2 bass). */
const BOTTOM_LINE: Record<ClefType, number> = { treble: 30, treble_8vb: 30, percussion: 30, alto: 24, bass: 18, bass_8vb: 18 };

/** Staff position of a pitch in diatonic steps above the bottom line (written pitch). */
export function staffSteps(p: Pitch, clef: ClefType): number {
  return (p.octave + clefWrittenOctaveShift(clef)) * 7 + STEP_INDEX[p.step] - BOTTOM_LINE[clef];
}

const dynShiftCache = new WeakMap<VoiceTrack, Map<string, number>>();

/**
 * How far (VexFlow units) the editor's dynamics band moves away from the staff
 * so marks clear high notes (above) or low notes (below). A hairpin's bars all
 * share one shift so its pieces join at the barlines. Clamped to the room
 * between parts.
 */
export function dynamicsShiftFor(track: VoiceTrack, mi: number, below: boolean): number {
  let byKey = dynShiftCache.get(track);
  if (!byKey) {
    byKey = new Map();
    dynShiftCache.set(track, byKey);
  }
  const key = `${mi}${below ? 'b' : 'a'}`;
  const hit = byKey.get(key);
  if (hit !== undefined) return hit;
  let from = mi;
  let to = mi;
  if (hairpinPieceFor(track, mi)) {
    while (from > 0 && hairpinPieceFor(track, from) && !hairpinPieceFor(track, from)!.starts) from--;
    const kind = hairpinPieceFor(track, mi)!.kind;
    while (to + 1 < track.measures.length) {
      const next = hairpinPieceFor(track, to + 1);
      if (!next || next.starts || next.kind !== kind) break;
      to++;
    }
  }
  let top = 8;
  let bottom = 0;
  for (let i = from; i <= to; i++) {
    for (const e of track.measures[i]?.events ?? []) {
      // A fermata sits above the staff or the note: keep the band clear of it.
      if (e.fermata) top = Math.max(top, (e.kind === 'note' && e.pitch ? Math.max(9, staffSteps(e.pitch, track.clef) + 1) : 9) + 4);
      if (e.kind !== 'note' || !e.pitch) continue;
      const st = staffSteps(e.pitch, track.clef);
      const up = st < 4;
      top = Math.max(top, st + (up ? 7 : 1));
      bottom = Math.min(bottom, st - (up ? 1 : 7));
    }
  }
  // The band sits 11 units off the staff with ~10 units of text: it clears 8 units of notation.
  const shift = below ? Math.min(24, Math.max(0, -bottom * 5 - 8)) : Math.min(30, Math.max(0, (top - 8) * 5 - 8));
  for (let i = from; i <= to; i++) byKey.set(`${i}${below ? 'b' : 'a'}`, shift);
  return shift;
}

const slurCache = new WeakMap<VoiceTrack, Map<number, SlurPiece[]>>();

/**
 * Slur pieces per bar for one track. Each slur gets one side (above when its
 * notes sit mostly on the upper half of the staff, as their stems point down)
 * and one outer height, so the pieces drawn by separate bar columns join.
 */
export function slurPiecesFor(track: VoiceTrack, mi: number): SlurPiece[] {
  let byBar = slurCache.get(track);
  if (!byBar) {
    byBar = new Map();
    slurCache.set(track, byBar);
    let open: { mi: number; ei: number; steps: number[] } | null = null;
    track.measures.forEach((m, bi) =>
      m.events.forEach((e, ei) => {
        if (e.kind !== 'note' || !e.pitch) return;
        const st = staffSteps(e.pitch, track.clef);
        if (open) open.steps.push(st);
        if (e.slurEnd && open && (open.mi !== bi || open.ei !== ei)) {
          const avg = open.steps.reduce((x, y) => x + y, 0) / open.steps.length;
          const above = avg >= 4;
          const apex = above ? Math.max(...open.steps) + 3 : Math.min(...open.steps) - 3;
          for (let b = open.mi; b <= bi; b++) {
            const list = byBar!.get(b) ?? [];
            list.push({ from: b === open.mi ? open.ei : null, to: b === bi ? ei : null, above, apex });
            byBar!.set(b, list);
          }
          open = null;
        }
        if (e.slurStart) open = { mi: bi, ei, steps: [st] };
      }),
    );
  }
  return byBar.get(mi) ?? [];
}
