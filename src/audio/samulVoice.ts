import { strokeByCode, type SamulInstrument, type SamulSound } from '../samulnori/strokes';
import { HARD_FROM, SOUND_GAIN, synthSound, type SoundSet, type SynthSound } from './samulSynth';
import type { GuideVoice } from './guideInstruments';

/**
 * Built-in samulnori sounds (audio/samulSynth.ts): modelled vibration modes of
 * the gongs and drum heads, computed once per sample rate and played as
 * buffers. Still synthesized, not recordings, but close to how the real
 * instruments ring.
 *
 * Muted kkwaenggwari strokes (gaen, gaet, deup) and the stop stroke (ut) damp
 * a gong that is still ringing, as the player's hand inside the gong does.
 */

type Buffers = { soft: AudioBuffer[]; hard: AudioBuffer[] };
const cache = new Map<string, Buffers>();

function toBuffers(set: SoundSet, sr: number): Buffers {
  const conv = (a: Float32Array) => {
    const b = new AudioBuffer({ length: a.length, sampleRate: sr, numberOfChannels: 1 });
    b.copyToChannel(a, 0);
    return b;
  };
  const soft = set.soft.map(conv);
  return { soft, hard: set.hard === set.soft ? soft : set.hard.map(conv) };
}

function buffersFor(sound: SynthSound, sr: number): Buffers {
  const key = `${sound}@${sr}`;
  let b = cache.get(key);
  if (!b) {
    b = toBuffers(synthSound(sound, sr), sr);
    cache.set(key, b);
  }
  return b;
}

/**
 * Computes every samulnori sound in idle moments, one sound per step, so the
 * first press of play does not stall. Called when a samulnori score opens.
 */
export function warmSamulSounds(sr: number) {
  const todo: SynthSound[] = ['gaeng', 'gaengShort', 'gaengMute', 'gaengDead', 'gung', 'tta', 'buk', 'bukRim', 'jing'];
  const step = () => {
    const s = todo.shift();
    if (!s) return;
    buffersFor(s, sr);
    setTimeout(step, 30);
  };
  setTimeout(step, 300);
}

const SOUNDS_OF: Record<SamulInstrument, SynthSound[]> = {
  kkwaenggwari: ['gaeng', 'gaengShort', 'gaengMute', 'gaengDead'],
  jing: ['jing'],
  janggu: ['gung', 'tta'],
  buk: ['buk', 'bukRim'],
};

/** Strokes that stop the ringing of the same instrument. */
const DAMPS = new Set<SamulSound>(['gaengShort', 'gaengMute', 'gaengDead', 'none']);

interface Ringing {
  src: AudioBufferSourceNode;
  gain: GainNode;
  start: number;
}

export class SamulVoice implements GuideVoice {
  private ctx: BaseAudioContext;
  private out: GainNode;
  private turn = 0;
  private ringing: Ringing[] = [];

  constructor(dest: AudioNode, inst?: SamulInstrument) {
    this.ctx = dest.context;
    this.out = this.ctx.createGain();
    this.out.connect(dest);
    // Build this instrument's sounds now, not at the first hit.
    const sr = this.ctx.sampleRate;
    for (const s of inst ? SOUNDS_OF[inst] : []) buffersFor(s, sr);
  }

  play(code: number, when: number, dur: number, vel = 0.8) {
    const stroke = strokeByCode(code);
    if (!stroke) return;
    if (stroke.sounds.some((s) => DAMPS.has(s))) this.damp(when);
    if (vel <= 0) return;
    if (stroke.roll) {
      this.roll(stroke.sounds, when, dur, vel);
      return;
    }
    this.turn++;
    for (const s of stroke.sounds) if (s !== 'none') this.hit(s, when, vel);
  }

  /**
   * A roll ("garreureureu"): about 15 quick hits a second for the whole cell,
   * alternately a little stronger and weaker; the open rings pile up into a
   * shimmer until a muted stroke stops them.
   */
  private roll(sounds: SamulSound[], when: number, dur: number, vel: number) {
    const n = Math.max(2, Math.round(Math.max(0.05, dur) * 15));
    const step = dur / n;
    for (let i = 0; i < n; i++) {
      this.turn++;
      const v = vel * (i % 2 ? 0.62 : 0.78) * (0.92 + Math.random() * 0.16);
      const at = when + i * step + (i ? (Math.random() - 0.5) * step * 0.15 : 0);
      for (const s of sounds) if (s !== 'none') this.hit(s, at, v);
    }
  }

  private hit(sound: SynthSound, when: number, vel: number) {
    const bufs = buffersFor(sound, this.ctx.sampleRate);
    const layer = vel >= HARD_FROM ? bufs.hard : bufs.soft;
    const buf = layer[this.turn % layer.length];
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const gain = this.ctx.createGain();
    gain.gain.value = SOUND_GAIN[sound] * Math.pow(Math.min(1, vel), 1.4);
    src.connect(gain).connect(this.out);
    src.start(when);
    const r: Ringing = { src, gain, start: when };
    if (buf.duration > 0.3) this.ringing.push(r);
    src.onended = () => {
      gain.disconnect();
      this.ringing = this.ringing.filter((x) => x !== r);
    };
  }

  /** Hand damping: sounds started before `when` fade out quickly from then. */
  private damp(when: number) {
    for (const r of this.ringing) {
      if (r.start >= when) continue;
      r.gain.gain.setTargetAtTime(0, when, 0.012);
      try {
        r.src.stop(when + 0.1);
      } catch {
        // already stopped
      }
    }
    this.ringing = this.ringing.filter((r) => r.start >= when);
  }

  dispose() {
    for (const r of this.ringing) {
      try {
        r.src.stop();
      } catch {
        // already stopped
      }
    }
    this.ringing = [];
    this.out.disconnect();
  }
}
