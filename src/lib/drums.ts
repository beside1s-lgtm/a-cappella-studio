import type { Pitch } from '../types/score';

/**
 * Drum / vocal percussion notation on the percussion staff (five-line staff
 * read like a treble staff). A note's staff position decides the sound and
 * the notehead, following common drum-set notation:
 *
 *   A5  crash / splash   (x)        D5  high-mid tom
 *   G5  hi-hat           (x)        C5  snare / side stick / clap
 *   F5  ride             (x)        A4  floor tom
 *   E5  high tom                    F4  bass drum (kick)
 *
 * Pitches on the percussion staff are therefore staff positions, not sounding
 * pitches. MIDI files use General MIDI drum keys on channel 10 instead; the
 * two maps below convert between them.
 */

export type DrumKind = 'kick' | 'snare' | 'tom' | 'cymbal';

const POS = {
  kick: 65, // F4
  floorTom: 69, // A4
  snare: 72, // C5
  midTom: 74, // D5
  highTom: 76, // E5
  ride: 77, // F5
  hihat: 79, // G5
  crash: 81, // A5
} as const;

const POS_PITCH: Record<number, Pitch> = {
  65: { step: 'F', alter: 0, octave: 4 },
  69: { step: 'A', alter: 0, octave: 4 },
  72: { step: 'C', alter: 0, octave: 5 },
  74: { step: 'D', alter: 0, octave: 5 },
  76: { step: 'E', alter: 0, octave: 5 },
  77: { step: 'F', alter: 0, octave: 5 },
  79: { step: 'G', alter: 0, octave: 5 },
  81: { step: 'A', alter: 0, octave: 5 },
};

/** General MIDI drum key -> staff position. */
const GM_TO_POS: Record<number, number> = {
  35: POS.kick, 36: POS.kick,
  37: POS.snare, 38: POS.snare, 39: POS.snare, 40: POS.snare,
  41: POS.floorTom, 43: POS.floorTom,
  45: POS.midTom, 47: POS.midTom,
  48: POS.highTom, 50: POS.highTom,
  42: POS.hihat, 44: POS.hihat, 46: POS.hihat,
  51: POS.ride, 53: POS.ride, 59: POS.ride,
  49: POS.crash, 52: POS.crash, 55: POS.crash, 57: POS.crash,
};

/** Staff position -> General MIDI drum key (for MIDI export). */
const POS_TO_GM: Record<number, number> = {
  [POS.kick]: 36,
  [POS.floorTom]: 43,
  [POS.snare]: 38,
  [POS.midTom]: 47,
  [POS.highTom]: 48,
  [POS.ride]: 51,
  [POS.hihat]: 42,
  [POS.crash]: 49,
};

/** Sound family of a staff position (also used for unlisted positions). */
export function drumKind(staffMidi: number): DrumKind {
  if (staffMidi <= POS.kick) return 'kick';
  if (staffMidi >= POS.ride) return 'cymbal';
  if (staffMidi === POS.snare || staffMidi === POS.snare + 1) return 'snare';
  return 'tom';
}

/** Cymbals and hi-hat are written with x noteheads. */
export function isCrossNotehead(staffMidi: number): boolean {
  return drumKind(staffMidi) === 'cymbal';
}

/**
 * When a drum source plays several instruments at once and only one note fits,
 * keep the backbeat: snare, then kick, then toms, then cymbals.
 */
export function drumPriority(staffMidi: number): number {
  return { snare: 4, kick: 3, tom: 2, cymbal: 1 }[drumKind(staffMidi)];
}

export function gmDrumToStaff(gmKey: number): { midi: number; pitch: Pitch } {
  const midi =
    GM_TO_POS[gmKey] ?? (gmKey < 37 ? POS.kick : gmKey >= 49 ? POS.crash : gmKey >= 42 ? POS.hihat : POS.snare);
  return { midi, pitch: { ...POS_PITCH[midi] } };
}

export function staffToGmDrum(staffMidi: number): number {
  const exact = POS_TO_GM[staffMidi];
  if (exact !== undefined) return exact;
  return { kick: 36, snare: 38, tom: 47, cymbal: 42 }[drumKind(staffMidi)];
}
