/**
 * Real-time pitch and level detector for live rhythm-game style test feedback.
 * Prefers an AudioWorklet ring buffer (fixed audio-thread capture without frame
 * drops) and falls back cleanly to an AnalyserNode when AudioWorklet is
 * unavailable or blocked.
 */

export interface LiveReading {
  /** Signal level in dBFS (approx -100..0) over the whole analysis frame (~46 ms). */
  db: number;
  /** Detected MIDI pitch (fractional), or NaN when unpitched / quiet. */
  midi: number;
}

/** A detected attack: when it began (AudioContext time) and how loud it peaked (dBFS). */
export interface LiveOnset {
  t: number;
  db: number;
}

export interface LivePitchDetector {
  sample(minHz?: number, maxHz?: number): LiveReading;
  /**
   * Attacks (drum strokes) found since the last call, as AudioContext times of the
   * captured sound. Detected on the audio stream itself (~3 ms steps), so their timing
   * does not depend on how often the screen redraws.
   */
  takeOnsets(): LiveOnset[];
  dispose(): void;
}

const FRAME_SIZE = 2048;
/** Samples posted by the worklet per message (and analysed for attacks). */
const HOP = 512;
/** Attack detection step (samples): one level value per block. */
const SUB = 128;
/** Blocks of history an attack must rise above (~20 ms at 48 kHz). */
const ONSET_HISTORY = 8;
/** Rise (dB) over the recent mean level that counts as an attack. */
const ONSET_RISE_DB = 8;
/** Quietest level (dBFS) that can be an attack. */
const ONSET_MIN_DB = -50;
/** Two attacks closer than this are one stroke (rattle, flam). */
const ONSET_REFRACTORY_SEC = 0.07;
/** Blocks after an attack over which its peak loudness is measured (~21 ms at 48 kHz). */
const ONSET_PEAK_BLOCKS = 8;
/** An attack must peak this far (dB) above the background noise floor. */
const ONSET_OVER_FLOOR_DB = 14;
/** How fast (dB/s) the noise floor creeps up toward louder steady noise; it drops at once. */
const FLOOR_RISE_DB_PER_SEC = 3;

const WORKLET_CODE = `
class LiveRingProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(${FRAME_SIZE});
    this.pos = 0;
    this.hop = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.pos] = ch[i];
      this.pos = (this.pos + 1) % ${FRAME_SIZE};
    }
    this.hop += ch.length;
    if (this.hop >= ${HOP}) {
      const hop = this.hop;
      this.hop = 0;
      const out = new Float32Array(${FRAME_SIZE});
      const tail = ${FRAME_SIZE} - this.pos;
      out.set(this.buf.subarray(this.pos), 0);
      out.set(this.buf.subarray(0, this.pos), tail);
      // t: AudioContext time just after the newest sample in the frame.
      this.port.postMessage({ frame: out, hop, t: currentTime + ch.length / sampleRate }, [out.buffer]);
    }
    return true;
  }
}
registerProcessor('live-ring-processor-v2', LiveRingProcessor);
`;

const registeredContexts = new WeakSet<AudioContext>();

function median3(a: number, b: number, c: number): number {
  const valid = [a, b, c].filter((v) => !Number.isNaN(v)).sort((x, y) => x - y);
  if (!valid.length) return NaN;
  return valid[valid.length >> 1];
}

/**
 * YIN single-frame pitch estimator with parabolic interpolation on the CMND
 * minimum for sub-sample frequency precision (~2 cents).
 */
function yinFrame(buf: Float32Array, sr: number, fMin: number, fMax: number): number {
  const n = buf.length;
  const half = n >> 1;
  const minTau = Math.max(2, Math.floor(sr / fMax));
  const maxTau = Math.min(half - 2, Math.floor(sr / fMin));
  if (maxTau <= minTau) return NaN;

  const diff = new Float32Array(maxTau + 2);
  for (let tau = minTau - 1; tau <= maxTau + 1; tau++) {
    let s = 0;
    for (let i = 0; i < half; i++) {
      const d = buf[i] - buf[i + tau];
      s += d * d;
    }
    diff[tau] = s;
  }

  const cmnd = new Float32Array(maxTau + 2);
  cmnd[0] = 1;
  let running = 0;
  let bestTau = -1;
  let bestVal = 1;
  for (let tau = 1; tau <= maxTau + 1; tau++) {
    running += diff[tau];
    cmnd[tau] = running > 0 ? (diff[tau] * tau) / running : 1;
  }

  for (let tau = minTau; tau <= maxTau; tau++) {
    const val = cmnd[tau];
    if (val < 0.2) {
      let t = tau;
      while (t + 1 <= maxTau && cmnd[t + 1] < cmnd[t]) t++;
      bestTau = t;
      bestVal = cmnd[t];
      break;
    }
    if (val < bestVal) {
      bestVal = val;
      bestTau = tau;
    }
  }

  if (bestTau <= 0 || bestVal > 0.35) return NaN;

  // Parabolic interpolation around bestTau
  let refinedTau = bestTau;
  if (bestTau > minTau && bestTau < maxTau) {
    const s0 = cmnd[bestTau - 1];
    const s1 = cmnd[bestTau];
    const s2 = cmnd[bestTau + 1];
    const denom = 2 * (s0 - 2 * s1 + s2);
    if (Math.abs(denom) > 1e-9) {
      const delta = (s0 - s2) / denom;
      if (Math.abs(delta) < 1) refinedTau = bestTau + delta;
    }
  }

  const hz = sr / refinedTau;
  return 69 + 12 * Math.log2(hz / 440);
}

export function createLivePitchDetector(ctx: AudioContext, stream: MediaStream): LivePitchDetector {
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = FRAME_SIZE;
  analyser.smoothingTimeConstant = 0;
  source.connect(analyser);

  const fallbackBuf = new Float32Array(FRAME_SIZE);
  let workletBuf: Float32Array | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let disposed = false;
  let lastSampleT: number | null = null;
  const sr = ctx.sampleRate;
  const hist: [number, number, number] = [NaN, NaN, NaN];

  // Attack detection: level per SUB-sample block against the mean of the blocks before it.
  const levels: number[] = new Array(ONSET_HISTORY).fill(0); // linear mean-square power
  let lastOnset = -Infinity;
  let onsets: LiveOnset[] = [];
  /** Background level (dB): follows quiet blocks at once, louder steady noise slowly. */
  let floorDb = -100;
  /** Attack still measuring its peak: emitted once ONSET_PEAK_BLOCKS blocks have passed. */
  let pending: { t: number; db: number; floor: number; left: number } | null = null;
  const floorStep = (FLOOR_RISE_DB_PER_SEC * SUB) / sr;
  /** Scans the newest `count` samples of `frame`, whose last sample ends at context time `endT`. */
  const scanOnsets = (frame: Float32Array, count: number, endT: number) => {
    const n = frame.length;
    const from = n - Math.min(count, n);
    for (let b = from; b + SUB <= n; b += SUB) {
      let p = 0;
      for (let i = b; i < b + SUB; i++) p += frame[i] * frame[i];
      p /= SUB;
      let mean = 0;
      for (const v of levels) mean += v;
      mean /= levels.length;
      const db = p > 1e-10 ? 10 * Math.log10(p) : -100;
      const meanDb = mean > 1e-10 ? 10 * Math.log10(mean) : -100;
      // Time of the block's first sample: the attack began within it.
      const t = endT - (n - b) / sr;
      if (pending) {
        pending.db = Math.max(pending.db, db);
        if (--pending.left <= 0) {
          // Too little above the steady background: noise swelling, not a stroke.
          if (pending.db - pending.floor >= ONSET_OVER_FLOOR_DB) {
            onsets.push({ t: pending.t, db: pending.db });
            if (onsets.length > 64) onsets.shift();
          }
          pending = null;
        }
      }
      if (db >= ONSET_MIN_DB && db - meanDb >= ONSET_RISE_DB && t - lastOnset >= ONSET_REFRACTORY_SEC) {
        lastOnset = t;
        pending = { t, db, floor: floorDb, left: ONSET_PEAK_BLOCKS };
      }
      floorDb = db < floorDb ? db : Math.min(db, floorDb + floorStep);
      levels.shift();
      levels.push(p);
    }
  };

  if (typeof AudioWorkletNode !== 'undefined' && ctx.audioWorklet) {
    const attach = async () => {
      if (!registeredContexts.has(ctx)) {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await ctx.audioWorklet.addModule(url);
          registeredContexts.add(ctx);
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      if (disposed) return;
      workletNode = new AudioWorkletNode(ctx, 'live-ring-processor-v2');
      workletNode.port.onmessage = (e: MessageEvent<{ frame: Float32Array; hop: number; t: number }>) => {
        workletBuf = e.data.frame;
        scanOnsets(e.data.frame, e.data.hop, e.data.t);
      };
      source.connect(workletNode);
    };
    void attach().catch(() => {
      /* AnalyserNode fallback stays active */
    });
  }

  return {
    sample(minHz = 70, maxHz = 1050): LiveReading {
      let buf: Float32Array;
      if (workletBuf) {
        buf = workletBuf;
      } else {
        analyser.getFloatTimeDomainData(fallbackBuf);
        buf = fallbackBuf;
        // No worklet: look for attacks in what arrived since the last frame (coarser timing).
        const now = ctx.currentTime;
        const fresh = lastSampleT === null ? HOP : Math.round((now - lastSampleT) * sr);
        lastSampleT = now;
        scanOnsets(buf, Math.max(SUB, Math.min(FRAME_SIZE, fresh)), now);
      }
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      const db = rms > 1e-6 ? 20 * Math.log10(rms) : -100;
      if (db < -46) {
        hist[0] = hist[1];
        hist[1] = hist[2];
        hist[2] = NaN;
        return { db, midi: NaN };
      }
      const raw = yinFrame(buf, sr, minHz, maxHz);
      hist[0] = hist[1];
      hist[1] = hist[2];
      hist[2] = raw;
      return { db, midi: median3(hist[0], hist[1], hist[2]) };
    },
    takeOnsets() {
      const out = onsets;
      onsets = [];
      return out;
    },
    dispose() {
      disposed = true;
      try {
        source.disconnect();
        analyser.disconnect();
        if (workletNode) {
          workletNode.port.onmessage = null;
          workletNode.disconnect();
        }
      } catch {
        /* already disconnected */
      }
    },
  };
}
