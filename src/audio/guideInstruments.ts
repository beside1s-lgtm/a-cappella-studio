import * as Tone from 'tone';
import type { ClefType, VoicePreset } from '../types/score';
import type { SoundFontPlayer } from './soundfont';
import { drumKind } from '../lib/drums';
import { synthShapeFor } from '../lib/instruments';
import { isSamulPreset } from '../samulnori/strokes';
import { SamulVoice } from './samulVoice';

/** Plays one MIDI-guide note into a voice's channel input. */
export interface GuideVoice {
  /** vel: loudness 0..1 when the score gives one (samulnori strokes). */
  play(midi: number, when: number, dur: number, vel?: number): void;
  dispose(): void;
}

const VELOCITY = 0.75;

/**
 * Built-in synth used until a SoundFont is loaded. Its harmonics and envelope
 * follow the voice's instrument family (lib/instruments.ts synthShapeFor).
 */
class SynthVoice implements GuideVoice {
  private synth: Tone.PolySynth;
  constructor(dest: AudioNode, program: number) {
    const sh = synthShapeFor(program);
    this.synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'custom', partials: sh.partials },
      envelope: { attack: sh.attack, decay: sh.decay, sustain: sh.sustain, release: sh.release },
      volume: -10,
    });
    Tone.connect(this.synth, dest);
  }
  play(midi: number, when: number, dur: number) {
    this.synth.triggerAttackRelease(Tone.Frequency(midi, 'midi').toFrequency(), Math.max(0.05, dur * 0.97), when, VELOCITY);
  }
  dispose() {
    this.synth.dispose();
  }
}

/**
 * Vocal percussion guide: staff position picks the sound, following drum-set
 * notation (lib/drums.ts): F4 and below kick, C5 snare, other middle lines
 * toms, F5 and above cymbals / hi-hat.
 */
class PercussionVoice implements GuideVoice {
  private kick = new Tone.MembraneSynth({ volume: -6 });
  private snare = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.12, sustain: 0 }, volume: -14 });
  private hat = new Tone.MetalSynth({ envelope: { attack: 0.001, decay: 0.05, release: 0.01 }, volume: -26 });
  private tom = new Tone.MembraneSynth({ pitchDecay: 0.03, octaves: 3, volume: -10 });
  constructor(dest: AudioNode) {
    for (const n of [this.kick, this.snare, this.hat, this.tom]) Tone.connect(n, dest);
  }
  play(midi: number, when: number) {
    const kind = drumKind(midi);
    if (kind === 'kick') this.kick.triggerAttackRelease('C1', 0.1, when);
    else if (kind === 'snare') this.snare.triggerAttackRelease(0.1, when);
    else if (kind === 'tom') this.tom.triggerAttackRelease(midi >= 74 ? 'A2' : 'E2', 0.15, when);
    else this.hat.triggerAttackRelease(300, 0.03, when);
  }
  dispose() {
    this.kick.dispose();
    this.snare.dispose();
    this.hat.dispose();
    this.tom.dispose();
  }
}

/** Rendered level (RMS) every preset is matched to: about a GM flute or cello at velocity 96. */
const SF_TARGET_LEVEL = 0.06;

/**
 * SoundFont voice with loudness matching: GM banks mix instruments at very
 * different levels (a horn can be 13 dB under a flute), which buries some
 * parts in a practice mix. The engine measures each preset at the voice's
 * range centre while preparing the SoundFont (SoundFontPlayer.measureLevel);
 * the first note then sets a gain (limited to +-12 dB) towards a common level.
 * If no measurement is ready the note plays at the bank's own level.
 */
class SoundFontVoice implements GuideVoice {
  private out: GainNode;
  private matched = false;
  constructor(
    private player: SoundFontPlayer,
    private preset: number,
    dest: AudioNode,
    private centreMidi: number,
  ) {
    this.out = dest.context.createGain();
    this.out.connect(dest);
  }
  private match() {
    const level = this.player.cachedLevel(this.preset, this.centreMidi);
    if (level === undefined) return;
    this.matched = true;
    if (level > 0) this.out.gain.value = Math.max(0.25, Math.min(4, SF_TARGET_LEVEL / level));
  }
  play(midi: number, when: number, dur: number) {
    if (!this.matched) this.match();
    this.player.play(this.preset, midi, 96, when, dur, this.out);
  }
  dispose() {
    this.out.disconnect();
  }
}

export function createGuideVoice(
  clef: ClefType,
  dest: AudioNode,
  soundfont: { player: SoundFontPlayer; preset: number } | null,
  program: number,
  centreMidi = 64,
  preset?: VoicePreset,
): GuideVoice {
  if (preset && isSamulPreset(preset)) return new SamulVoice(dest, preset);
  if (clef === 'percussion') return new PercussionVoice(dest);
  if (soundfont) return new SoundFontVoice(soundfont.player, soundfont.preset, dest, centreMidi);
  return new SynthVoice(dest, program);
}

/** Short sine click; accented on the downbeat. */
export function scheduleClick(ctx: AudioContext, dest: AudioNode, when: number, accent: boolean) {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.frequency.value = accent ? 1760 : 1175;
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(accent ? 0.6 : 0.35, when + 0.002);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
  osc.connect(g).connect(dest);
  osc.start(when);
  osc.stop(when + 0.06);
  osc.onended = () => g.disconnect();
}
