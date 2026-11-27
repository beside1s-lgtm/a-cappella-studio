import * as Tone from 'tone';
import { strokeByCode, type SamulSound } from '../samulnori/strokes';
import type { GuideVoice } from './guideInstruments';

/**
 * Built-in synthesized sounds for the samulnori instruments. These are
 * practice approximations (a bright metal hit for kkwaenggwari, a long
 * low gong for jing, two drum heads for janggu, a deep drum for buk), not
 * recordings of the real instruments.
 */
export class SamulVoice implements GuideVoice {
  private gaeng = new Tone.MetalSynth({
    envelope: { attack: 0.001, decay: 0.35, release: 0.05 },
    harmonicity: 3.1,
    modulationIndex: 16,
    resonance: 5200,
    octaves: 0.8,
    volume: -14,
  });
  private gaengMute = new Tone.MetalSynth({
    envelope: { attack: 0.001, decay: 0.06, release: 0.02 },
    harmonicity: 3.1,
    modulationIndex: 16,
    resonance: 5200,
    octaves: 0.8,
    volume: -14,
  });
  private jing = new Tone.FMSynth({
    harmonicity: 1.41,
    modulationIndex: 2.2,
    oscillator: { type: 'sine' },
    envelope: { attack: 0.02, decay: 3, sustain: 0, release: 2.5 },
    modulation: { type: 'sine' },
    modulationEnvelope: { attack: 0.1, decay: 1.5, sustain: 0.2, release: 2 },
    volume: -6,
  });
  private gung = new Tone.MembraneSynth({ pitchDecay: 0.06, octaves: 3, envelope: { attack: 0.001, decay: 0.45, sustain: 0 }, volume: -4 });
  private tta = new Tone.MembraneSynth({ pitchDecay: 0.01, octaves: 2, envelope: { attack: 0.001, decay: 0.09, sustain: 0 }, volume: -8 });
  private ttaNoise = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.04, sustain: 0 }, volume: -20 });
  private buk = new Tone.MembraneSynth({ pitchDecay: 0.08, octaves: 4, envelope: { attack: 0.001, decay: 0.6, sustain: 0 }, volume: -2 });
  private rim = new Tone.MembraneSynth({ pitchDecay: 0.004, octaves: 1.5, envelope: { attack: 0.001, decay: 0.04, sustain: 0 }, volume: -10 });

  constructor(dest: AudioNode) {
    for (const n of [this.gaeng, this.gaengMute, this.jing, this.gung, this.tta, this.ttaNoise, this.buk, this.rim]) {
      Tone.connect(n, dest);
    }
  }

  play(code: number, when: number, _dur: number, vel = 0.8) {
    const stroke = strokeByCode(code);
    if (!stroke) return;
    for (const s of stroke.sounds) this.hit(s, when, vel);
  }

  private hit(s: SamulSound, when: number, vel: number) {
    switch (s) {
      case 'gaeng':
        this.gaeng.triggerAttackRelease(520, 0.3, when, vel);
        break;
      case 'gaengMute':
        this.gaengMute.triggerAttackRelease(520, 0.05, when, vel);
        break;
      case 'jing':
        this.jing.triggerAttackRelease('A1', 2.5, when, vel);
        break;
      case 'gung':
        this.gung.triggerAttackRelease('C2', 0.4, when, vel);
        break;
      case 'tta':
        this.tta.triggerAttackRelease('G4', 0.06, when, vel);
        this.ttaNoise.triggerAttackRelease(0.03, when, vel);
        break;
      case 'buk':
        this.buk.triggerAttackRelease('F1', 0.5, when, vel);
        break;
      case 'bukRim':
        this.rim.triggerAttackRelease('C5', 0.03, when, vel);
        break;
      default:
        break;
    }
  }

  dispose() {
    for (const n of [this.gaeng, this.gaengMute, this.jing, this.gung, this.tta, this.ttaNoise, this.buk, this.rim]) n.dispose();
  }
}
