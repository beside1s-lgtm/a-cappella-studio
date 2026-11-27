/**
 * Minimal SoundFont 2 (.sf2) / SoundFont 3 (.sf3) reader and player.
 *
 * Supported: presets, instruments, global zones, key/velocity ranges, root key,
 * coarse/fine/scale tuning, attenuation, pan, volume envelope, sample loops.
 * Not supported: modulators, filters, LFOs, chorus/reverb sends, sm24.
 * .sf3 samples are Ogg Vorbis and are decoded with AudioContext.decodeAudioData.
 */

import type { SoundFontPresetInfo } from '../types/playback';
import { t as tr } from '../i18n';

const G = {
  startAddrsOffset: 0,
  endAddrsOffset: 1,
  startloopAddrsOffset: 2,
  endloopAddrsOffset: 3,
  startAddrsCoarse: 4,
  endAddrsCoarse: 12,
  pan: 17,
  holdVolEnv: 35,
  attackVolEnv: 34,
  decayVolEnv: 36,
  sustainVolEnv: 37,
  releaseVolEnv: 38,
  instrument: 41,
  keyRange: 43,
  velRange: 44,
  startloopAddrsCoarse: 45,
  initialAttenuation: 48,
  endloopAddrsCoarse: 50,
  coarseTune: 51,
  fineTune: 52,
  sampleID: 53,
  sampleModes: 54,
  scaleTuning: 56,
  overridingRootKey: 58,
} as const;

/** Generators whose preset-level value is added to the instrument value. */
const ADDITIVE = new Set<number>([
  G.pan, G.attackVolEnv, G.holdVolEnv, G.decayVolEnv, G.sustainVolEnv, G.releaseVolEnv,
  G.initialAttenuation, G.coarseTune, G.fineTune, G.scaleTuning,
]);

const DEFAULTS: Record<number, number> = {
  [G.attackVolEnv]: -12000,
  [G.holdVolEnv]: -12000,
  [G.decayVolEnv]: -12000,
  [G.releaseVolEnv]: -12000,
  [G.scaleTuning]: 100,
  [G.overridingRootKey]: -1,
};

interface Zone {
  gens: Map<number, number>;
  keyLo: number;
  keyHi: number;
  velLo: number;
  velHi: number;
  /** instrument index (preset zone) or sample index (instrument zone) */
  target: number;
}

interface SampleHeader {
  name: string;
  start: number;
  end: number;
  startLoop: number;
  endLoop: number;
  sampleRate: number;
  originalPitch: number;
  pitchCorrection: number;
  compressed: boolean;
}

interface Preset {
  name: string;
  bank: number;
  program: number;
  zones: Zone[];
}

export interface SoundFontData {
  name: string;
  presets: Preset[];
  instruments: Zone[][];
  samples: SampleHeader[];
  smpl: Uint8Array;
}

export class SoundFontError extends Error {}

/* ------------------------------------------------------------------ */
/* RIFF parsing                                                        */
/* ------------------------------------------------------------------ */

function fourcc(v: DataView, o: number): string {
  return String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
}

function cstr(v: DataView, o: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = v.getUint8(o + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.trim();
}

interface Chunk {
  id: string;
  start: number;
  size: number;
}

function subChunks(v: DataView, start: number, end: number): Chunk[] {
  const out: Chunk[] = [];
  let o = start;
  while (o + 8 <= end) {
    const id = fourcc(v, o);
    const size = v.getUint32(o + 4, true);
    out.push({ id, start: o + 8, size });
    o += 8 + size + (size & 1);
  }
  return out;
}

export function parseSoundFont(buffer: ArrayBuffer, fileName = 'SoundFont'): SoundFontData {
  const v = new DataView(buffer);
  if (buffer.byteLength < 12 || fourcc(v, 0) !== 'RIFF' || fourcc(v, 8) !== 'sfbk') {
    throw new SoundFontError(tr('Not a SoundFont file (.sf2 / .sf3)'));
  }
  const lists = new Map<string, Chunk[]>();
  for (const c of subChunks(v, 12, Math.min(buffer.byteLength, 8 + v.getUint32(4, true)))) {
    if (c.id === 'LIST') lists.set(fourcc(v, c.start), subChunks(v, c.start + 4, c.start + c.size));
  }
  const pdta = lists.get('pdta');
  const sdta = lists.get('sdta');
  if (!pdta || !sdta) throw new SoundFontError(tr('SoundFont is missing sample or preset data'));
  const find = (list: Chunk[], id: string) => {
    const c = list.find((x) => x.id === id);
    if (!c) throw new SoundFontError(tr('SoundFont chunk "{id}" missing', { id }));
    return c;
  };
  const smplChunk = find(sdta, 'smpl');
  const smpl = new Uint8Array(buffer, smplChunk.start, smplChunk.size);

  const records = <T>(id: string, size: number, read: (o: number) => T): T[] => {
    const c = find(pdta, id);
    const out: T[] = [];
    for (let o = c.start; o + size <= c.start + c.size; o += size) out.push(read(o));
    return out;
  };

  const phdr = records('phdr', 38, (o) => ({
    name: cstr(v, o, 20),
    program: v.getUint16(o + 20, true),
    bank: v.getUint16(o + 22, true),
    bag: v.getUint16(o + 24, true),
  }));
  const bagRead = (o: number) => ({ gen: v.getUint16(o, true) });
  const pbag = records('pbag', 4, bagRead);
  const ibag = records('ibag', 4, bagRead);
  const genRead = (o: number) => ({ oper: v.getUint16(o, true), o });
  const pgen = records('pgen', 4, genRead);
  const igen = records('igen', 4, genRead);
  const inst = records('inst', 22, (o) => ({ name: cstr(v, o, 20), bag: v.getUint16(o + 20, true) }));
  const shdr = records('shdr', 46, (o) => ({
    name: cstr(v, o, 20),
    start: v.getUint32(o + 20, true),
    end: v.getUint32(o + 24, true),
    startLoop: v.getUint32(o + 28, true),
    endLoop: v.getUint32(o + 32, true),
    sampleRate: v.getUint32(o + 36, true),
    originalPitch: v.getUint8(o + 40),
    pitchCorrection: v.getInt8(o + 41),
    compressed: (v.getUint16(o + 44, true) & 0x10) !== 0,
  }));

  const readZones = (
    bags: { gen: number }[],
    gens: { oper: number; o: number }[],
    bagStart: number,
    bagEnd: number,
    terminal: number,
  ): Zone[] => {
    const zones: Zone[] = [];
    let global: Map<number, number> | null = null;
    for (let b = bagStart; b < bagEnd && b + 1 < bags.length; b++) {
      const map = new Map<number, number>();
      let keyLo = 0, keyHi = 127, velLo = 0, velHi = 127, target = -1;
      for (let gi = bags[b].gen; gi < bags[b + 1].gen && gi < gens.length; gi++) {
        const { oper, o } = gens[gi];
        if (oper === G.keyRange) {
          keyLo = v.getUint8(o + 2);
          keyHi = v.getUint8(o + 3);
        } else if (oper === G.velRange) {
          velLo = v.getUint8(o + 2);
          velHi = v.getUint8(o + 3);
        } else if (oper === terminal) {
          target = v.getUint16(o + 2, true);
        } else {
          map.set(oper, v.getInt16(o + 2, true));
        }
      }
      if (target < 0) {
        if (b === bagStart) global = map; // global zone: defaults for the other zones
        continue;
      }
      if (global) for (const [k, val] of global) if (!map.has(k)) map.set(k, val);
      zones.push({ gens: map, keyLo, keyHi, velLo, velHi, target });
    }
    return zones;
  };

  const instruments = inst
    .slice(0, -1)
    .map((x, i) => readZones(ibag, igen, x.bag, inst[i + 1].bag, G.sampleID));
  const presets: Preset[] = phdr.slice(0, -1).map((p, i) => ({
    name: p.name,
    bank: p.bank,
    program: p.program,
    zones: readZones(pbag, pgen, p.bag, phdr[i + 1].bag, G.instrument),
  }));

  if (!presets.length) throw new SoundFontError(tr('SoundFont has no presets'));
  return { name: fileName, presets, instruments, samples: shdr.slice(0, -1), smpl };
}

export function listPresets(sf: SoundFontData): SoundFontPresetInfo[] {
  return sf.presets
    .map((p, index) => ({ index, name: p.name, bank: p.bank, program: p.program }))
    .sort((a, b) => a.bank - b.bank || a.program - b.program);
}

/**
 * The preset that plays a General MIDI program: the melodic (bank 0, else any
 * non-drum bank) preset with that program number. A SoundFont without it
 * (e.g. a choir-only file) uses `fallback`.
 */
export function presetForProgram(presets: SoundFontPresetInfo[], program: number, fallback: number): number {
  const hit =
    presets.find((p) => p.bank === 0 && p.program === program) ??
    presets.find((p) => p.bank !== 128 && p.program === program);
  return hit ? hit.index : fallback;
}

/** Prefer a choir / voice patch for vocal guide tracks. */
export function pickDefaultPreset(presets: SoundFontPresetInfo[]): number {
  const melodic = presets.filter((p) => p.bank !== 128);
  const vocal = melodic.find((p) => /choir|aah|ooh|voice|vox/i.test(p.name));
  return (vocal ?? melodic[0] ?? presets[0]).index;
}

/* ------------------------------------------------------------------ */
/* Player                                                              */
/* ------------------------------------------------------------------ */

interface Region {
  sampleIndex: number;
  gen: (g: number) => number;
}

const timecents = (tc: number) => Math.pow(2, tc / 1200);

export class SoundFontPlayer {
  private buffers = new Map<number, AudioBuffer>();
  private pending = new Map<number, Promise<void>>();
  private regionCache = new Map<string, Region[]>();

  constructor(
    private readonly ctx: BaseAudioContext,
    readonly data: SoundFontData,
  ) {}

  private regions(presetIndex: number, midi: number, vel: number): Region[] {
    const key = `${presetIndex}:${midi}:${vel > 64 ? 1 : 0}`;
    const hit = this.regionCache.get(key);
    if (hit) return hit;
    const out: Region[] = [];
    const preset = this.data.presets[presetIndex];
    for (const pz of preset?.zones ?? []) {
      if (midi < pz.keyLo || midi > pz.keyHi || vel < pz.velLo || vel > pz.velHi) continue;
      for (const iz of this.data.instruments[pz.target] ?? []) {
        if (midi < iz.keyLo || midi > iz.keyHi || vel < iz.velLo || vel > iz.velHi) continue;
        if (!this.data.samples[iz.target]) continue;
        out.push({
          sampleIndex: iz.target,
          gen: (g) => {
            const base = iz.gens.get(g) ?? DEFAULTS[g] ?? 0;
            return ADDITIVE.has(g) ? base + (pz.gens.get(g) ?? 0) : base;
          },
        });
      }
    }
    this.regionCache.set(key, out);
    return out;
  }

  private loadSample(index: number): Promise<void> {
    if (this.buffers.has(index)) return Promise.resolve();
    const existing = this.pending.get(index);
    if (existing) return existing;
    const s = this.data.samples[index];
    const job = (async () => {
      if (s.compressed) {
        const bytes = this.data.smpl.slice(s.start, s.end);
        this.buffers.set(index, await this.ctx.decodeAudioData(bytes.buffer));
      } else {
        const frames = Math.max(1, s.end - s.start);
        const buf = this.ctx.createBuffer(1, frames, Math.max(3000, Math.min(384000, s.sampleRate)));
        const ch = buf.getChannelData(0);
        const dv = new DataView(this.data.smpl.buffer, this.data.smpl.byteOffset, this.data.smpl.byteLength);
        for (let i = 0; i < frames; i++) {
          const o = (s.start + i) * 2;
          ch[i] = o + 1 < dv.byteLength ? dv.getInt16(o, true) / 32768 : 0;
        }
        this.buffers.set(index, buf);
      }
    })().catch((err) => {
      console.warn(`SoundFont sample ${s.name} could not be decoded`, err);
    });
    this.pending.set(index, job);
    return job;
  }

  /** Decode every sample a preset can use, so playback never waits on decoding. */
  async prepare(presetIndex: number, lowMidi = 21, highMidi = 108): Promise<void> {
    const needed = new Set<number>();
    for (let m = lowMidi; m <= highMidi; m++) for (const r of this.regions(presetIndex, m, 90)) needed.add(r.sampleIndex);
    await Promise.all([...needed].map((i) => this.loadSample(i)));
  }

  private levels = new Map<string, number>();

  /**
   * Loudness of a preset at one note, measured by rendering a short note
   * offline (RMS of the held part). Cached; prepare() the preset first.
   * Used to even out instruments that GM banks mix at very different levels.
   */
  async measureLevel(presetIndex: number, midi: number): Promise<number> {
    const key = `${presetIndex}:${midi}`;
    const hit = this.levels.get(key);
    if (hit !== undefined) return hit;
    const sr = 22050;
    const off = new OfflineAudioContext(1, Math.floor(sr * 0.8), sr);
    const probe = new SoundFontPlayer(off, this.data);
    probe.buffers = this.buffers; // decoded AudioBuffers work in any context
    probe.play(presetIndex, midi, 96, 0, 0.75, off.destination);
    const x = (await off.startRendering()).getChannelData(0);
    let s = 0;
    const a = Math.floor(sr * 0.1);
    const b = Math.floor(sr * 0.7);
    for (let i = a; i < b; i++) s += x[i] * x[i];
    const level = Math.sqrt(s / (b - a));
    this.levels.set(key, level);
    return level;
  }

  /** A level measured earlier by measureLevel(), if any. */
  cachedLevel(presetIndex: number, midi: number): number | undefined {
    return this.levels.get(`${presetIndex}:${midi}`);
  }

  play(presetIndex: number, midi: number, velocity: number, when: number, dur: number, dest: AudioNode): void {
    const ctx = this.ctx;
    for (const r of this.regions(presetIndex, midi, velocity)) {
      const buffer = this.buffers.get(r.sampleIndex);
      if (!buffer) continue;
      const s = this.data.samples[r.sampleIndex];
      const root = r.gen(G.overridingRootKey) >= 0 ? r.gen(G.overridingRootKey) : s.originalPitch;
      const cents =
        (midi - root) * r.gen(G.scaleTuning) + r.gen(G.coarseTune) * 100 + r.gen(G.fineTune) + s.pitchCorrection;

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = Math.pow(2, cents / 1200);
      const rate = s.sampleRate || buffer.sampleRate;
      const startOffset = (r.gen(G.startAddrsOffset) + r.gen(G.startAddrsCoarse) * 32768) / rate;
      const mode = r.gen(G.sampleModes) & 3;
      if (mode === 1 || mode === 3) {
        const base = s.compressed ? 0 : s.start;
        const ls = (s.startLoop - base + r.gen(G.startloopAddrsOffset) + r.gen(G.startloopAddrsCoarse) * 32768) / rate;
        const le = (s.endLoop - base + r.gen(G.endloopAddrsOffset) + r.gen(G.endloopAddrsCoarse) * 32768) / rate;
        if (le > ls && ls >= 0) {
          src.loop = true;
          src.loopStart = ls;
          src.loopEnd = Math.min(le, buffer.duration);
        }
      }

      const attack = Math.min(5, Math.max(0.002, timecents(r.gen(G.attackVolEnv))));
      const hold = Math.min(5, timecents(r.gen(G.holdVolEnv)));
      const decay = Math.min(10, Math.max(0.01, timecents(r.gen(G.decayVolEnv))));
      const release = Math.min(3, Math.max(0.04, timecents(r.gen(G.releaseVolEnv))));
      const sustain = Math.pow(10, -Math.max(0, r.gen(G.sustainVolEnv)) / 200);
      const peak = Math.pow(10, -Math.max(0, r.gen(G.initialAttenuation)) / 200) * (velocity / 127) * 0.6;

      const amp = ctx.createGain();
      const g = amp.gain;
      g.setValueAtTime(0, when);
      g.linearRampToValueAtTime(peak, when + attack);
      const off = Math.max(when + dur, when + attack);
      // Decay starts after attack + hold. A hold of 0 timecents is a whole second, so on a
      // short note the decay would start after the release and keep the note sounding:
      // only schedule it while the note is still held.
      if (when + attack + hold < off) g.setTargetAtTime(peak * sustain, when + attack + hold, decay / 4);
      g.setTargetAtTime(0, off, release / 4);

      const panValue = Math.max(-1, Math.min(1, r.gen(G.pan) / 500));
      if (panValue !== 0 && 'createStereoPanner' in ctx) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = panValue;
        src.connect(amp).connect(panner).connect(dest);
      } else {
        src.connect(amp).connect(dest);
      }
      src.start(when, Math.min(startOffset, buffer.duration));
      src.stop(off + release * 1.5 + 0.05);
      src.onended = () => amp.disconnect();
    }
  }
}
