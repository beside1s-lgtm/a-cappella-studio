import { VOICE_PRESETS } from '../lib/factory';
import type { VoicePreset } from '../types/score';

/**
 * Choosing harmony parts for a duet, trio or quartet around a melody.
 * Parts go below the melody, nearest first (the usual a cappella layout);
 * a quartet's last part is the lowest voice available (a bass line). Only
 * when nothing fits below are voices above the melody used.
 */

interface Ranged {
  low: number;
  high: number;
}

const centre = (r: Ranged) => (r.low + r.high) / 2;

function choose<T>(
  items: T[],
  rangeOf: (x: T) => Ranged,
  melodyCentre: number,
  count: number,
  floorCeiling = Infinity,
  /** Harmony parts in the whole ensemble (sets the spacing rules). */
  ensemble = count,
): T[] {
  if (count <= 0) return [];
  // Distance of the first part under the melody, and between later parts.
  const gap = ensemble === 2 ? 3 : 4;
  const spacing = ensemble === 2 ? 2 : 4;
  const c = (x: T) => centre(rangeOf(x));
  const below = items.filter((x) => c(x) <= melodyCentre - gap).sort((a, b) => c(b) - c(a));
  const out: T[] = [];
  let ceiling = Math.min(melodyCentre - gap, floorCeiling);
  while (out.length < count) {
    const fits = below.filter((x) => !out.includes(x) && c(x) <= ceiling);
    if (!fits.length) break;
    // Quartet bass: the lowest voice; otherwise the nearest below.
    const pick = ensemble >= 3 && out.length === count - 1 ? fits[fits.length - 1] : fits[0];
    out.push(pick);
    ceiling = c(pick) - spacing;
  }
  // Not enough room below: the remaining voices nearest the melody, but not a
  // copy of the melody's own range.
  const rest = items
    .filter((x) => !out.includes(x))
    .sort((a, b) => {
      const da = Math.abs(c(a) - melodyCentre);
      const db = Math.abs(c(b) - melodyCentre);
      return (da < 2 ? 100 : da) - (db < 2 ? 100 : db);
    });
  while (out.length < count && rest.length) out.push(rest.shift()!);
  return out;
}

export interface PartCandidate extends Ranged {
  id: string;
}

/** Picks `count` existing voices to harmonise a melody whose range centre is `melodyCentre`. */
export function pickParts<T extends PartCandidate>(cands: T[], melodyCentre: number, count: number): T[] {
  return choose(cands, (x) => x, melodyCentre, count);
}

type SingingPreset = Exclude<VoicePreset, 'custom' | 'vocal_percussion' | 'lead'>;
const SINGING: SingingPreset[] = ['soprano', 'soprano2', 'alto', 'tenor', 'baritone', 'baritone2', 'bass'];

/**
 * Voice presets to add when the score has fewer voices than the ensemble
 * needs: `missing` more parts below the ones already chosen, for an ensemble
 * of `total` harmony parts.
 */
export function presetsToAdd(melodyCentre: number, chosen: Ranged[], missing: number, total: number): SingingPreset[] {
  if (missing <= 0) return [];
  const spacing = total === 2 ? 2 : 4;
  const floorCeiling = chosen.length ? Math.min(...chosen.map((r) => centre(r) - spacing)) : Infinity;
  return choose(SINGING, (p) => VOICE_PRESETS[p].range!, melodyCentre, missing, floorCeiling, total);
}
