/**
 * Samulnori instrument sounds, synthesized once into sample arrays (no DOM;
 * also runs in Node for listening tests). Each sound is a sum of decaying
 * vibration modes, the way a struck metal plate or drum head rings, plus the
 * noise of the stick or mallet hitting it:
 *
 *   kkwaenggwari  small brass gong, hard stick: many bright inharmonic modes,
 *                 a sharp click; muted strokes are the same modes damped by
 *                 the hand inside the gong; the clamped stroke grips the
 *                 gong so it hardly rings: a dry "ttak".  A roll is many quick
 *                 open hits whose rings pile up (played by audio/samulVoice.ts).
 *   jing          large gong, padded mallet: low modes that beat slowly
 *                 against each other ("woong"), upper modes that bloom a
 *                 moment after the hit, a long ring and a soft thump.
 *   janggu        gungpyeon (left): low head hit with the gungchae mallet,
 *                 pitch falling at the start; chaepyeon (right): tight thin
 *                 head hit with the bamboo yeolchae, a short high crack.
 *   buk           barrel drum, wooden stick: deep head with falling pitch and
 *                 a stick knock; rim stroke: a short wooden click.
 *
 * Every sound comes in a few slightly different copies (seeded, so the same
 * every time) to avoid a machine-gun effect, and in a soft and a hard layer
 * where the stroke's force changes the colour.
 */

export type SynthSound = 'gaeng' | 'gaengShort' | 'gaengMute' | 'gaengDead' | 'jing' | 'gung' | 'tta' | 'buk' | 'bukRim';

export interface Mode {
  /** Frequency in Hz. */
  f: number;
  /** Start amplitude. */
  a: number;
  /** Decay time constant in seconds (amplitude falls to 1/e). */
  d: number;
  /** Bloom: the mode grows in over this time constant (seconds). */
  attack?: number;
  /** Pitch glide: starts this fraction higher (negative: lower), settling over glideT seconds. */
  glide?: number;
  glideT?: number;
}

/** Small seeded random generator (mulberry32). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addModes(out: Float32Array, sr: number, modes: Mode[], rand: () => number) {
  const nyq = sr * 0.45;
  for (const m of modes) {
    if (m.f >= nyq || m.a <= 0) continue;
    let phase = rand() * Math.PI * 2;
    const k = 1 / (m.d * sr);
    const decay = Math.exp(-k);
    let env = m.a;
    const att = m.attack ? Math.exp(-1 / (m.attack * sr)) : 0;
    let bloom = m.attack ? 1 : 0; // 1 - bloom = growth factor
    const glide = m.glide ?? 0;
    const gT = m.glideT ? Math.exp(-1 / (m.glideT * sr)) : 0;
    let g = glide;
    const w0 = (2 * Math.PI * m.f) / sr;
    for (let i = 0; i < out.length; i++) {
      const amp = m.attack ? env * (1 - bloom) : env;
      out[i] += amp * Math.sin(phase);
      phase += w0 * (1 + g);
      env *= decay;
      if (m.attack) bloom *= att;
      if (glide) g *= gT;
      if (env < 1e-5) break;
    }
  }
}

type Filter = { kind: 'lp' | 'hp' | 'bp'; f: number; q?: number };

/** Biquad coefficients (RBJ cookbook). */
function biquad(sr: number, { kind, f, q = 0.707 }: Filter) {
  const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr;
  const cs = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  let b0: number, b1: number, b2: number;
  if (kind === 'lp') [b0, b1, b2] = [(1 - cs) / 2, 1 - cs, (1 - cs) / 2];
  else if (kind === 'hp') [b0, b1, b2] = [(1 + cs) / 2, -(1 + cs), (1 + cs) / 2];
  else [b0, b1, b2] = [al, 0, -al];
  const a0 = 1 + al;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cs) / a0, a2: (1 - al) / a0 };
}

/** Filtered noise burst with an exponential decay (stick or mallet contact). */
function addNoise(out: Float32Array, sr: number, amp: number, d: number, filters: Filter[], rand: () => number) {
  const n = Math.min(out.length, Math.ceil(d * sr * 9));
  let buf = new Float32Array(n);
  const k = Math.exp(-1 / (d * sr));
  let env = 1;
  for (let i = 0; i < n; i++) {
    buf[i] = (rand() * 2 - 1) * env;
    env *= k;
  }
  for (const f of filters) {
    const c = biquad(sr, f);
    const y = new Float32Array(n);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) {
      const x0 = buf[i];
      const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      y[i] = y0;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    }
    buf = y;
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(buf[i]));
  const g = peak > 0 ? amp / peak : 0;
  for (let i = 0; i < n; i++) out[i] += buf[i] * g;
}

/** Very short raised-cosine pulse: the hard contact of a stick. */
function addClick(out: Float32Array, sr: number, amp: number, ms: number) {
  const n = Math.max(2, Math.round((ms / 1000) * sr));
  for (let i = 0; i < n && i < out.length; i++) out[i] += amp * 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
}

function finish(out: Float32Array, sr: number, fadeSec: number): Float32Array {
  // Trim the silent tail, fade out the end, remove DC, normalise the peak to 1.
  let end = out.length;
  while (end > 1 && Math.abs(out[end - 1]) < 2e-4) end--;
  const res = out.slice(0, Math.max(end, Math.round(0.01 * sr)));
  const fade = Math.min(res.length, Math.round(fadeSec * sr));
  for (let i = 0; i < fade; i++) res[res.length - 1 - i] *= i / fade;
  let mean = 0;
  for (let i = 0; i < res.length; i++) mean += res[i];
  mean /= res.length;
  let peak = 0;
  for (let i = 0; i < res.length; i++) {
    res[i] -= mean;
    peak = Math.max(peak, Math.abs(res[i]));
  }
  if (peak > 0) for (let i = 0; i < res.length; i++) res[i] /= peak;
  return res;
}

/** Varies a mode list a little: detune and level, for one copy of a sound. */
function vary(modes: Mode[], rand: () => number, detune: number, level = 0.15): Mode[] {
  return modes.map((m) => ({ ...m, f: m.f * (1 + (rand() * 2 - 1) * detune), a: m.a * (1 + (rand() * 2 - 1) * level) }));
}

/** Upper modes quieter for a soft hit (ratio to the lowest mode). */
function soften(modes: Mode[], base: number, power: number): Mode[] {
  return modes.map((m) => ({ ...m, a: m.a * Math.pow(Math.max(1, m.f / base), -power) }));
}

/* ------------------------------------------------------------------ */
/* Instruments                                                          */
/* ------------------------------------------------------------------ */

const KKW_BASE = 740;
/** [ratio, amplitude, decay seconds]; close pairs beat and shimmer. */
const KKW_MODES: [number, number, number][] = [
  [1.0, 0.55, 0.24],
  [1.007, 0.3, 0.22],
  [1.57, 0.6, 0.2],
  [2.2, 0.95, 0.18],
  [2.226, 0.45, 0.16],
  [2.86, 0.85, 0.15],
  [3.53, 0.8, 0.13],
  [4.27, 0.7, 0.11],
  [5.08, 0.6, 0.09],
  [5.97, 0.5, 0.075],
  [7.05, 0.38, 0.06],
  [8.26, 0.28, 0.05],
  [9.62, 0.2, 0.04],
  [11.1, 0.13, 0.03],
];

function kkwaenggwari(sr: number, rand: () => number, hard: boolean, damp: number): Float32Array {
  const len = damp >= 1 ? 1.6 : 0.35;
  const out = new Float32Array(Math.round(len * sr));
  let modes: Mode[] = KKW_MODES.map(([r, a, d]) => ({ f: KKW_BASE * r, a, d: d * damp * (damp < 1 ? Math.pow(r, -0.35) : 1) }));
  if (!hard) modes = soften(modes, KKW_BASE, 0.55);
  addModes(out, sr, vary(modes, rand, 0.004), rand);
  // Hard stick on brass: bright tick, plus a dull knock when the hand damps the gong.
  addNoise(out, sr, hard ? 0.55 : 0.3, 0.0025, [{ kind: 'hp', f: 3500 }, { kind: 'lp', f: 11000 }], rand);
  addClick(out, sr, hard ? 0.35 : 0.2, 0.5);
  if (damp < 1) addNoise(out, sr, 0.25, 0.008, [{ kind: 'bp', f: 1400, q: 1.2 }], rand);
  // Gripped gong: the stick knock and a hard metal slap carry the sound.
  if (damp < 0.06) {
    addNoise(out, sr, hard ? 0.75 : 0.5, 0.005, [{ kind: 'bp', f: 2300, q: 1 }], rand);
    addClick(out, sr, hard ? 0.5 : 0.35, 0.6);
  }
  return finish(out, sr, damp >= 1 ? 0.3 : 0.02);
}

const JING_BASE = 131;

function jing(sr: number, rand: () => number): Float32Array {
  const out = new Float32Array(Math.round(5 * sr));
  const beat = 3.2 + rand() * 0.8; // slow "woong" of the two lowest modes
  const modes: Mode[] = [
    { f: JING_BASE, a: 1, d: 0.95, glide: -0.012, glideT: 0.35 },
    { f: JING_BASE + beat, a: 0.75, d: 0.9, glide: -0.012, glideT: 0.35 },
    { f: JING_BASE * 2.03, a: 0.42, d: 0.7, attack: 0.08 },
    { f: JING_BASE * 2.058, a: 0.3, d: 0.6, attack: 0.1 },
    { f: JING_BASE * 2.94, a: 0.3, d: 0.5, attack: 0.14 },
    { f: JING_BASE * 3.61, a: 0.22, d: 0.42, attack: 0.18 },
    { f: JING_BASE * 4.4, a: 0.15, d: 0.34, attack: 0.2 },
    { f: JING_BASE * 5.22, a: 0.1, d: 0.26, attack: 0.22 },
    { f: JING_BASE * 6.31, a: 0.06, d: 0.2, attack: 0.2 },
    { f: JING_BASE * 0.5, a: 0.18, d: 0.25 }, // body hum under the note
  ];
  addModes(out, sr, vary(modes, rand, 0.002, 0.1), rand);
  // Padded mallet: soft low thump, no click.
  addNoise(out, sr, 0.35, 0.02, [{ kind: 'lp', f: 300 }, { kind: 'lp', f: 300 }], rand);
  return finish(out, sr, 0.8);
}

const MEMBRANE: [number, number][] = [
  [1.0, 1],
  [1.59, 0.5],
  [2.14, 0.34],
  [2.3, 0.25],
  [2.65, 0.18],
  [2.92, 0.13],
  [3.16, 0.09],
];

function gung(sr: number, rand: () => number, hard: boolean): Float32Array {
  const base = 108;
  const out = new Float32Array(Math.round(0.9 * sr));
  let modes: Mode[] = MEMBRANE.map(([r, a], i) => ({ f: base * r, a, d: 0.17 / Math.pow(r, 1.1), glide: 0.12, glideT: 0.05 + i * 0.002 }));
  modes.push({ f: 78, a: 0.3, d: 0.11 }); // air in the hourglass body
  if (!hard) modes = soften(modes, base, 0.8);
  addModes(out, sr, vary(modes, rand, 0.006), rand);
  addNoise(out, sr, hard ? 0.45 : 0.3, 0.007, [{ kind: 'lp', f: 900 }], rand);
  return finish(out, sr, 0.1);
}

function tta(sr: number, rand: () => number, hard: boolean): Float32Array {
  const base = 380;
  const out = new Float32Array(Math.round(0.35 * sr));
  let modes: Mode[] = MEMBRANE.map(([r, a]) => ({ f: base * r, a, d: 0.055 / Math.pow(r, 1.3), glide: 0.05, glideT: 0.015 }));
  if (!hard) modes = soften(modes, base, 0.7);
  addModes(out, sr, vary(modes, rand, 0.008), rand);
  // Thin bamboo stick on a tight head: a bright crack.
  addNoise(out, sr, hard ? 1.7 : 1.0, 0.006, [{ kind: 'bp', f: hard ? 3400 : 2700, q: 0.8 }], rand);
  addNoise(out, sr, hard ? 0.8 : 0.5, 0.0018, [{ kind: 'hp', f: 5000 }], rand);
  addClick(out, sr, hard ? 0.4 : 0.25, 0.35);
  return finish(out, sr, 0.04);
}

function buk(sr: number, rand: () => number, hard: boolean): Float32Array {
  const base = 94;
  const out = new Float32Array(Math.round(1.1 * sr));
  let modes: Mode[] = MEMBRANE.slice(0, 6).map(([r, a], i) => ({ f: base * r, a, d: 0.22 / Math.pow(r, 1.2), glide: 0.16, glideT: 0.05 + i * 0.003 }));
  modes.push({ f: 180, a: 0.18, d: 0.08 }); // barrel shell
  if (!hard) modes = soften(modes, base, 0.8);
  addModes(out, sr, vary(modes, rand, 0.006), rand);
  // Wooden stick on thick hide: knock and low thud.
  addNoise(out, sr, hard ? 0.7 : 0.4, 0.005, [{ kind: 'bp', f: 1100, q: 1 }], rand);
  addNoise(out, sr, 0.5, 0.014, [{ kind: 'lp', f: 250 }], rand);
  return finish(out, sr, 0.12);
}

function bukRim(sr: number, rand: () => number): Float32Array {
  const out = new Float32Array(Math.round(0.2 * sr));
  const modes: Mode[] = [
    { f: 840, a: 1, d: 0.026 },
    { f: 1370, a: 0.6, d: 0.02 },
    { f: 2260, a: 0.45, d: 0.014 },
    { f: 3650, a: 0.25, d: 0.009 },
  ];
  addModes(out, sr, vary(modes, rand, 0.01), rand);
  addNoise(out, sr, 0.5, 0.003, [{ kind: 'bp', f: 2500, q: 0.8 }], rand);
  addClick(out, sr, 0.4, 0.4);
  return finish(out, sr, 0.02);
}

/** Copies of one sound: [soft layer variants, hard layer variants]. */
export interface SoundSet {
  soft: Float32Array[];
  hard: Float32Array[];
}

const VARIANTS = 3;

export function synthSound(sound: SynthSound, sr: number): SoundSet {
  const seed = [...sound].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const layer = (hard: boolean, n = VARIANTS) =>
    Array.from({ length: n }, (_, i) => {
      const rand = rng(seed + i * 101 + (hard ? 5000 : 0));
      switch (sound) {
        case 'gaeng':
          return kkwaenggwari(sr, rand, hard, 1);
        case 'gaengShort':
          return kkwaenggwari(sr, rand, hard, 0.32);
        case 'gaengMute':
          return kkwaenggwari(sr, rand, hard, 0.11);
        case 'gaengDead':
          return kkwaenggwari(sr, rand, hard, 0.04);
        case 'jing':
          return jing(sr, rand);
        case 'gung':
          return gung(sr, rand, hard);
        case 'tta':
          return tta(sr, rand, hard);
        case 'buk':
          return buk(sr, rand, hard);
        case 'bukRim':
          return bukRim(sr, rand);
      }
    });
  // The jing and the rim sound the same at any force; one layer serves both.
  if (sound === 'jing') {
    const one = layer(false, 2);
    return { soft: one, hard: one };
  }
  if (sound === 'bukRim') {
    const one = layer(true);
    return { soft: one, hard: one };
  }
  return { soft: layer(false), hard: layer(true) };
}

/**
 * Playback level of each sound (buffers are peak-normalised). Balanced for
 * heard loudness (the gongs carry, the drums sit under them) and kept low
 * enough that all four instruments hitting together stay below full scale.
 */
export const SOUND_GAIN: Record<SynthSound, number> = {
  gaeng: 0.21,
  gaengShort: 0.21,
  gaengMute: 0.2,
  gaengDead: 0.3,
  jing: 0.3,
  gung: 0.42,
  tta: 0.25,
  buk: 0.47,
  bukRim: 0.2,
};

/** Force at and above which the hard (brighter) layer is used. */
export const HARD_FROM = 0.7;
