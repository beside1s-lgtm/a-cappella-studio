import * as Tone from 'tone';

let ctx: AudioContext | null = null;

/**
 * One native AudioContext shared by Tone.js and the native Web Audio graph,
 * so Tone instruments can connect straight into native mixer nodes.
 */
export function getAudioContext(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    Tone.setContext(new Tone.Context(ctx));
  }
  return ctx;
}

/** Must be called from a user gesture before the first sound. */
export async function resumeAudio(): Promise<AudioContext> {
  const c = getAudioContext();
  if (c.state !== 'running') await c.resume();
  return c;
}

/** Output latency in seconds (what the listener hears lags ctx.currentTime by this much). */
export function outputLatency(c: AudioContext): number {
  return (c.outputLatency || 0) + (c.baseLatency || 0);
}
