import { outputLatency, resumeAudio } from './context';

export interface SyncCalibrationResult {
  /** Measured total round-trip latency (speaker -> air -> mic) in ms. */
  roundTripMs: number;
  /** Latency already reported by the browser (outputLatency + inputLatency) in ms. */
  reportedMs: number;
  /** Extra offset to store in liveSyncOffsetMs (clamped to -200..500). */
  extraOffsetMs: number;
  /** Identifier for saving per-device offset. */
  deviceKey: string;
  deviceLabel: string;
}

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Plays 3 short 1500 Hz calibration beeps through the active output device and
 * listens on the microphone to measure total round-trip audio latency.
 */
export async function calibrateMicSync(signal?: AbortSignal, existingStream?: MediaStream): Promise<SyncCalibrationResult> {
  const reuse = !!existingStream && existingStream.getAudioTracks().some((tr) => tr.readyState === 'live');
  if (!reuse && !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone calibration is not supported in this browser');
  }
  const ctx = await resumeAudio();
  // A caller's stream (opened with the same raw-audio constraints) is borrowed, never stopped here.
  const stream = reuse
    ? existingStream!
    : await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        video: false,
      });

  const track = stream.getAudioTracks()[0];
  const settings = track?.getSettings() as (MediaTrackSettings & { latency?: number; deviceId?: string }) | undefined;
  const inputLatency = typeof settings?.latency === 'number' && Number.isFinite(settings.latency) ? settings.latency : 0;
  const deviceKey = settings?.deviceId || track?.label || 'default';
  const deviceLabel = track?.label || 'Default mic';

  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0;
  source.connect(analyser);

  const buf = new Float32Array(analyser.fftSize);
  const peakOf = () => {
    analyser.getFloatTimeDomainData(buf);
    let max = 0;
    for (let i = 0; i < buf.length; i++) {
      const a = Math.abs(buf[i]);
      if (a > max) max = a;
    }
    return max;
  };

  const cleanup = () => {
    try {
      source.disconnect();
      analyser.disconnect();
    } catch {
      /* ignore */
    }
    if (!reuse) stream.getTracks().forEach((t) => t.stop());
  };

  try {
    // 1. Measure ambient noise floor for ~180ms
    let noisePeak = 0;
    const tFloorEnd = performance.now() + 180;
    while (performance.now() < tFloorEnd) {
      if (signal?.aborted) throw new Error('Cancelled');
      const p = peakOf();
      if (p > noisePeak) noisePeak = p;
      await new Promise((r) => setTimeout(r, 12));
    }
    const threshold = Math.max(0.04, Math.min(0.45, noisePeak * 2.8));

    // 2. Emit 3 short beeps spaced 520ms apart and measure round-trip delay
    const baseCtx = ctx.currentTime + 0.12;
    const offsets = [0, 0.52, 1.04];
    const sentTimes = offsets.map((o) => baseCtx + o);

    for (const startAt of sentTimes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1500, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.45, startAt + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.028);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + 0.032);
    }

    const roundTripsMs: number[] = [];
    let idx = 0;
    const endCtx = sentTimes[sentTimes.length - 1] + 0.55;

    while (ctx.currentTime < endCtx && idx < sentTimes.length) {
      if (signal?.aborted) throw new Error('Cancelled');
      const now = ctx.currentTime;
      const sent = sentTimes[idx];
      // Look for echo between 15ms and 480ms after each beep
      if (now >= sent + 0.015) {
        if (now > sent + 0.48) {
          idx++;
        } else if (peakOf() >= threshold) {
          const rtMs = (now - sent) * 1000;
          roundTripsMs.push(rtMs);
          idx++;
          // Cooldown past the beep tail before listening for the next beep
          await new Promise((r) => setTimeout(r, 120));
          continue;
        }
      }
      await new Promise((r) => setTimeout(r, 4));
    }

    if (!roundTripsMs.length) {
      throw new Error('NO_SIGNAL');
    }

    const roundTripMs = Math.round(median(roundTripsMs));
    const reportedMs = Math.round((outputLatency(ctx) + inputLatency) * 1000);
    const extraOffsetMs = Math.max(-200, Math.min(500, roundTripMs - reportedMs));

    return { roundTripMs, reportedMs, extraOffsetMs, deviceKey, deviceLabel };
  } finally {
    cleanup();
  }
}
