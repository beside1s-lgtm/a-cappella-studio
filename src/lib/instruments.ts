import type { VoicePreset, VoiceTrack } from '../types/score';

/**
 * Guide sounds per voice, as General MIDI programs (0-127). A voice without
 * an explicit `instrument` uses the automatic choice for its preset: each
 * part gets a different timbre so singers can pick their line out by ear.
 * Names are English i18n keys (translated in the UI).
 */

export const AUTO_INSTRUMENT: Record<VoicePreset, number> = {
  soprano: 73, // Flute
  soprano2: 68, // Oboe
  lead: 65, // Alto Sax
  alto: 71, // Clarinet
  tenor: 60, // French Horn
  baritone: 42, // Cello
  baritone2: 57, // Trombone
  bass: 70, // Bassoon
  vocal_percussion: 52,
  custom: 52, // Choir Aahs
  flute: 73,
  oboe: 68,
  clarinet: 71,
  bassoon: 70,
  horn: 60,
  trumpet: 56,
  trombone: 57,
  tuba: 58,
  timpani: 47,
  violin1: 40,
  violin2: 40,
  viola: 41,
  cello: 42,
  contrabass: 43,
  // Samulnori parts play built-in percussion sounds (audio/samulVoice.ts); unused.
  kkwaenggwari: 113,
  jing: 113,
  janggu: 116,
  buk: 116,
};

/** The sound a voice plays: its own choice, or the automatic one for its preset. */
export function instrumentOf(track: Pick<VoiceTrack, 'instrument' | 'preset'>): number {
  return track.instrument ?? AUTO_INSTRUMENT[track.preset] ?? 52;
}

/** Common choices shown in the picker (any 0-127 number can still be typed). */
export const COMMON_INSTRUMENTS: { program: number; name: string }[] = [
  { program: 52, name: 'Choir (aah)' },
  { program: 53, name: 'Voice (ooh)' },
  { program: 54, name: 'Synth voice' },
  { program: 0, name: 'Piano' },
  { program: 4, name: 'Electric piano' },
  { program: 11, name: 'Vibraphone' },
  { program: 19, name: 'Church organ' },
  { program: 21, name: 'Accordion' },
  { program: 22, name: 'Harmonica' },
  { program: 24, name: 'Acoustic guitar' },
  { program: 40, name: 'Violin' },
  { program: 41, name: 'Viola' },
  { program: 42, name: 'Cello' },
  { program: 43, name: 'Double bass' },
  { program: 48, name: 'Strings' },
  { program: 56, name: 'Trumpet' },
  { program: 57, name: 'Trombone' },
  { program: 58, name: 'Tuba' },
  { program: 60, name: 'French horn' },
  { program: 65, name: 'Alto sax' },
  { program: 66, name: 'Tenor sax' },
  { program: 68, name: 'Oboe' },
  { program: 70, name: 'Bassoon' },
  { program: 71, name: 'Clarinet' },
  { program: 73, name: 'Flute' },
  { program: 74, name: 'Recorder' },
  { program: 75, name: 'Pan flute' },
  { program: 80, name: 'Synth lead' },
];

export function commonInstrumentName(program: number): string | null {
  return COMMON_INSTRUMENTS.find((i) => i.program === program)?.name ?? null;
}

/** Built-in synth shape for a program, so voices sound different even without a SoundFont. */
export interface SynthShape {
  partials: number[];
  attack: number;
  decay: number;
  sustain: number;
  release: number;
}

export function synthShapeFor(program: number): SynthShape {
  // Keyboards and plucked: quick attack, decaying.
  if (program < 8 || (program >= 24 && program < 32) || (program >= 8 && program < 16))
    return { partials: [1, 0.5, 0.3, 0.15, 0.08], attack: 0.005, decay: 0.6, sustain: 0.25, release: 0.3 };
  // Organs, accordion, harmonica: steady, rich.
  if (program < 24) return { partials: [1, 0.7, 0.5, 0.4, 0.3, 0.2], attack: 0.02, decay: 0.1, sustain: 0.95, release: 0.1 };
  // Strings: bowed, sawtooth-like.
  if (program >= 40 && program < 52)
    return { partials: [1, 0.5, 0.33, 0.25, 0.2, 0.16, 0.13], attack: 0.09, decay: 0.2, sustain: 0.85, release: 0.3 };
  // Brass: bright.
  if (program >= 56 && program < 64)
    return { partials: [1, 0.8, 0.6, 0.45, 0.3, 0.2, 0.12], attack: 0.04, decay: 0.15, sustain: 0.8, release: 0.15 };
  // Clarinet: odd harmonics.
  if (program === 71) return { partials: [1, 0.05, 0.5, 0.05, 0.3, 0.03, 0.15], attack: 0.04, decay: 0.1, sustain: 0.9, release: 0.15 };
  // Reeds: nasal.
  if (program >= 64 && program < 72)
    return { partials: [1, 0.6, 0.55, 0.4, 0.3, 0.2], attack: 0.03, decay: 0.1, sustain: 0.85, release: 0.15 };
  // Flutes and pipes: almost pure.
  if (program >= 72 && program < 80) return { partials: [1, 0.12, 0.04], attack: 0.05, decay: 0.1, sustain: 0.9, release: 0.2 };
  // Synth leads: square-ish.
  if (program >= 80 && program < 88) return { partials: [1, 0, 0.33, 0, 0.2, 0, 0.14], attack: 0.01, decay: 0.1, sustain: 0.9, release: 0.1 };
  // Voices and anything else: the soft "ooh" used before.
  return { partials: [1, 0.45, 0.18, 0.08, 0.03], attack: 0.06, decay: 0.15, sustain: 0.85, release: 0.25 };
}
