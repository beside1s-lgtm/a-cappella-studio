/**
 * DSP worker. Every heavy job (pitch / onset analysis, level measurement,
 * correction rendering, harmony search) runs here so the UI thread and the
 * audio scheduler never stall. One worker per job; the client terminates it
 * to cancel.
 */
import { extractMelody } from './melody';
import { stereoFocus } from './vocal';
import { midiToHz } from './math';
import { measureLevel } from './level';
import { correctTake } from './correct';
import { scoreTake } from './score';
import { generateHarmony, suggestChords } from '../harmony/generate';
import type { WorkerJob, WorkerReply } from './protocol';

interface WorkerScope {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((ev: MessageEvent<WorkerJob>) => void) | null;
}
const ctx = self as unknown as WorkerScope;

const post = (msg: WorkerReply, transfer: Transferable[] = []) => ctx.postMessage(msg, transfer);

ctx.onmessage = (ev: MessageEvent<WorkerJob>) => {
  const job = ev.data;
  let lastSent = 0;
  const progress = (stage: string, value: number) => {
    const now = Date.now();
    if (now - lastSent < 80 && value < 1) return;
    lastSent = now;
    post({ type: 'progress', stage, value: Math.max(0, Math.min(1, value)) });
  };
  try {
    switch (job.kind) {
      case 'melody': {
        let result;
        if (job.right) {
          // Stereo position: isolate it within the chosen range, then analyse that.
          const sr = job.sampleRate;
          const s0 = Math.max(0, Math.floor(job.options.startSec * sr));
          const s1 = Math.min(job.pcm.length, Math.floor(job.options.endSec * sr));
          const focus = stereoFocus(
            job.pcm.subarray(s0, s1),
            job.right.subarray(s0, s1),
            sr,
            midiToHz(job.options.minMidi),
            job.pan ?? 'centre',
            progress,
          );
          const r = extractMelody(
            focus.data,
            focus.sr,
            { ...job.options, startSec: 0, endSec: focus.data.length / focus.sr },
            progress,
          );
          result = { ...r, originSec: r.originSec + s0 / sr };
        } else {
          result = extractMelody(job.pcm, job.sampleRate, job.options, progress);
        }
        post({ type: 'done', result: { kind: 'melody', result } });
        break;
      }
      case 'level': {
        const result = measureLevel(job.pcm, job.sampleRate);
        post({ type: 'done', result: { kind: 'level', result } });
        break;
      }
      case 'correct': {
        const { data, stats } = correctTake(
          job.pcm,
          job.sampleRate,
          job.notes,
          job.pitchStrength,
          job.timingStrength,
          progress,
        );
        post({ type: 'done', result: { kind: 'correct', data, stats } }, [data.buffer as ArrayBuffer]);
        break;
      }
      case 'score': {
        const { notes, extra } = scoreTake(job.pcm, job.sampleRate, job.notes, job.pitched, progress);
        post({ type: 'done', result: { kind: 'score', notes, extra } });
        break;
      }
      case 'harmony': {
        const result = generateHarmony(job.request);
        post({ type: 'done', result: { kind: 'harmony', result } });
        break;
      }
      case 'suggest': {
        const chords = suggestChords(job.request);
        post({ type: 'done', result: { kind: 'suggest', chords } });
        break;
      }
    }
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
