import type { DynamicLevel, Hairpin, Measure, NoteStress, VoiceTrack } from '../types/score';
import { eventTicks } from './music';

/**
 * Dynamics of the staff modes (a cappella, ensemble): levels and hairpins on
 * bars, emphasis marks on notes. Pure functions shared by the playback
 * timeline, MIDI export, the editor score and the printed score.
 *
 * Loudness is a gain relative to mf, which is how unmarked music sounds, so
 * scores without dynamics play exactly as before.
 */

export const DYNAMIC_LEVELS: DynamicLevel[] = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'];
/** The six basic levels; ppp and fff are the extreme ones. */
export const BASIC_LEVELS: DynamicLevel[] = ['pp', 'p', 'mp', 'mf', 'f', 'ff'];

/** Level -> dB relative to mf. */
const LEVEL_DB: Record<DynamicLevel, number> = { ppp: -18, pp: -14, p: -9, mp: -4.5, mf: 0, f: 3.5, ff: 6.5, fff: 9 };
const DEFAULT_INDEX = DYNAMIC_LEVELS.indexOf('mf');

export const dbToGain = (db: number) => Math.pow(10, db / 20);

/** MIDI velocity for a loudness in dB relative to mf (mf = 80, as before dynamics existed). */
export function dbToVelocity(db: number): number {
  return Math.max(1, Math.min(127, Math.round(80 + db * 4.2)));
}

/** One point of a gain curve; `ramp` = linear change from the previous point. */
export interface DynPoint {
  tick: number;
  db: number;
  ramp: boolean;
}

/** Short loudness change around one note, on top of the level curve. */
export interface StressEvent {
  tick: number;
  endTick: number;
  stress: NoteStress;
  /** Level curve in dB at the note start (fp drops to an absolute p). */
  baseDb: number;
}

export interface TrackDynamics {
  /** Level curve; first point at tick 0. */
  points: DynPoint[];
  stresses: StressEvent[];
}

export function hasDynamics(track: VoiceTrack): boolean {
  return track.measures.some((m) => m.dyn || m.events.some((e) => e.stress));
}

/** Curve value (dB) at a tick. */
export function dbAt(points: DynPoint[], tick: number): number {
  let prev = points[0];
  if (!prev) return 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (p.tick > tick) {
      if (!p.ramp || p.tick === prev.tick) return prev.db;
      return prev.db + ((p.db - prev.db) * (tick - prev.tick)) / (p.tick - prev.tick);
    }
    prev = p;
  }
  return prev.db;
}

/**
 * Builds a part's loudness curve. A hairpin over bars a..b ramps from the level
 * in force at bar a to the level written at bar b+1, or one level further
 * (louder for cresc, softer for dim) when none is written there.
 */
export function trackDynamics(track: VoiceTrack, measureStartTicks: number[]): TrackDynamics {
  const ms = track.measures;
  const dyn = (i: number) => ms[i]?.dyn;
  const points: DynPoint[] = [{ tick: 0, db: 0, ramp: false }];
  /** anchor: keep the point even at an unchanged level (a ramp must start there). */
  const push = (tick: number, db: number, ramp: boolean, anchor = false) => {
    const last = points[points.length - 1];
    if (!ramp && last.db === db && (!anchor || last.tick === tick)) return;
    if (!ramp && last.tick === tick && !last.ramp) {
      last.db = db;
      return;
    }
    points.push({ tick, db, ramp });
  };
  let idx = DEFAULT_INDEX;
  let mi = 0;
  while (mi < ms.length) {
    const d = dyn(mi);
    if (d?.level) idx = DYNAMIC_LEVELS.indexOf(d.level);
    const start = measureStartTicks[mi];
    if (d?.hairpin) {
      let b = mi;
      while (b + 1 < ms.length && dyn(b + 1)?.hairpin === d.hairpin && !dyn(b + 1)?.level) b++;
      const written = dyn(b + 1)?.level;
      const target = written
        ? DYNAMIC_LEVELS.indexOf(written)
        : Math.max(0, Math.min(DYNAMIC_LEVELS.length - 1, idx + (d.hairpin === 'cresc' ? 1 : -1)));
      push(start, LEVEL_DB[DYNAMIC_LEVELS[idx]], false, true);
      push(measureStartTicks[b + 1], LEVEL_DB[DYNAMIC_LEVELS[target]], true);
      idx = target;
      mi = b + 1;
      continue;
    }
    push(start, LEVEL_DB[DYNAMIC_LEVELS[idx]], false);
    mi++;
  }

  const stresses: StressEvent[] = [];
  ms.forEach((m, i) => {
    let tick = measureStartTicks[i];
    for (const e of m.events) {
      const len = eventTicks(e);
      if (e.kind === 'note' && e.stress) {
        stresses.push({ tick, endTick: tick + len, stress: e.stress, baseDb: dbAt(points, tick) });
      }
      tick += len;
    }
  });
  return { points, stresses };
}

/** Extra dB at the attack of a stressed note. */
export function stressPeakDb(s: StressEvent): number {
  switch (s.stress) {
    case 'accent':
      return 4;
    case 'sf':
      return 8;
    case 'sfz':
      return 10;
    case 'fp':
      return LEVEL_DB.f + 2 - s.baseDb;
  }
}

/** For fp: where the note settles after the attack (dB relative to the curve). */
export function fpSettleDb(s: StressEvent): number {
  return LEVEL_DB.p - s.baseDb;
}

/** Velocity of a note starting at `tick` (MIDI export). */
export function velocityAt(td: TrackDynamics | null, tick: number): number {
  if (!td) return 80;
  let db = dbAt(td.points, tick);
  const s = td.stresses.find((x) => x.tick === tick);
  if (s) db += stressPeakDb(s);
  return dbToVelocity(db);
}

/* ------------------------------------------------------------------ */
/* Drawing geometry                                                    */
/* ------------------------------------------------------------------ */

/** The part of one hairpin wedge inside one bar: opening at the left / right edge, 0..1. */
export interface HairpinPiece {
  kind: Hairpin;
  open0: number;
  open1: number;
  /** First bar of the wedge (it starts at the first note, later pieces at the barline). */
  starts: boolean;
  /** The wedge ends in this bar and the next bar starts with a level: stop short of the barline. */
  endsBeforeLevel: boolean;
}

const hairpinCache = new WeakMap<VoiceTrack, (HairpinPiece | null)[]>();

export function hairpinPieceFor(track: VoiceTrack, mi: number): HairpinPiece | null {
  let list = hairpinCache.get(track);
  if (!list) {
    list = track.measures.map(() => null);
    const ms: Measure[] = track.measures;
    let i = 0;
    while (i < ms.length) {
      const kind = ms[i].dyn?.hairpin;
      if (!kind) {
        i++;
        continue;
      }
      let b = i;
      while (b + 1 < ms.length && ms[b + 1].dyn?.hairpin === kind && !ms[b + 1].dyn?.level) b++;
      const n = b - i + 1;
      for (let k = 0; k < n; k++) {
        const lo = k / n;
        const hi = (k + 1) / n;
        list[i + k] = {
          kind,
          open0: kind === 'cresc' ? lo : 1 - lo,
          open1: kind === 'cresc' ? hi : 1 - hi,
          starts: k === 0,
          endsBeforeLevel: k === n - 1 && !!ms[b + 1]?.dyn?.level,
        };
      }
      i = b + 1;
    }
    hairpinCache.set(track, list);
  }
  return list[mi] ?? null;
}

export function sameHairpin(a: HairpinPiece | null, b: HairpinPiece | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.open0 === b.open0 && a.open1 === b.open1 && a.starts === b.starts && a.endsBeforeLevel === b.endsBeforeLevel;
}
