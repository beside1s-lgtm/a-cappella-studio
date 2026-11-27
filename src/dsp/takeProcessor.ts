import { correctionOf, useTools } from '../store/toolsStore';
import { useMixer } from '../store/mixerStore';
import { useEditor } from '../store/projectStore';
import { engine } from '../audio/engine';
import { buildTimeline } from '../audio/timeline';
import { getAudioContext } from '../audio/context';
import { recordingAlignSec, type VoiceRecording } from '../types/playback';
import type { CorrectionJob } from '../types/dsp';
import { JobCancelled, monoOf, runJob } from './client';
import { processedCache } from './processedCache';
import type { CorrectNote } from './correct';
import { t as tr } from '../i18n';

/**
 * Keeps derived take audio up to date, off the UI thread:
 * - measures every take's active level once (for cross-voice auto-level);
 * - renders the pitch / timing corrected version whenever the voice's
 *   correction settings, sync offset or score notes change.
 * The original take is never modified, so 0 % or "Original" is instant.
 */

interface Running {
  key: string;
  cancel: () => void;
}

const corrections = new Map<string, Running>();
const levelJobs = new Set<string>();

function setJob(trackId: string, job: CorrectionJob | null) {
  useTools.setState((s) => {
    const jobs = { ...s.jobs };
    if (job) jobs[trackId] = job;
    else delete jobs[trackId];
    return { jobs };
  });
}

function notesFor(trackId: string, rec: VoiceRecording): CorrectNote[] {
  const tl = buildTimeline(useEditor.getState().project);
  const align = recordingAlignSec(rec);
  const track = tl.tracks.find((t) => t.trackId === trackId);
  return (track?.notes ?? []).map((n) => ({ start: n.start - align, end: n.start + n.dur - align, midi: n.midi }));
}

function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

async function ensureLevel(trackId: string, rec: VoiceRecording) {
  const lv = useTools.getState().levels[trackId];
  if (lv?.recordingId === rec.id || levelJobs.has(rec.id)) return;
  levelJobs.add(rec.id);
  try {
    const buf = await engine.decodeTake(rec);
    if (!buf) return;
    const { result } = await runJob({ kind: 'level', pcm: monoOf(buf), sampleRate: buf.sampleRate }).promise;
    if (useMixer.getState().recordings[trackId]?.id !== rec.id) return;
    useTools.setState((s) => ({ levels: { ...s.levels, [trackId]: { recordingId: rec.id, ...result } } }));
  } catch (err) {
    console.warn('Level analysis failed', err);
  } finally {
    levelJobs.delete(rec.id);
  }
}

async function ensureCorrection(trackId: string, rec: VoiceRecording) {
  const st = correctionOf(useTools.getState(), trackId);
  const active = st.enabled && (st.pitchStrength > 0 || st.timingStrength > 0);
  if (!active) {
    corrections.get(trackId)?.cancel();
    corrections.delete(trackId);
    processedCache.delete(trackId);
    if (useTools.getState().jobs[trackId]) setJob(trackId, null);
    return;
  }
  const notes = notesFor(trackId, rec);
  const key = [
    rec.id,
    rec.offsetMs,
    st.pitchStrength.toFixed(2),
    st.timingStrength.toFixed(2),
    hash(notes.map((n) => `${n.start.toFixed(3)}:${n.end.toFixed(3)}:${n.midi}`).join(',')),
  ].join('|');
  if (processedCache.get(trackId)?.key === key || corrections.get(trackId)?.key === key) return;

  corrections.get(trackId)?.cancel();
  let cancelled = false;
  let cancelJob = () => undefined as void;
  corrections.set(trackId, {
    key,
    cancel: () => {
      cancelled = true;
      cancelJob();
    },
  });
  setJob(trackId, { status: 'running', progress: 0, key });
  try {
    const buf = await engine.decodeTake(rec);
    if (cancelled) return;
    if (!buf) throw new Error(tr('The take could not be decoded'));
    if (!notes.length) throw new Error(tr('This voice has no score notes to correct against'));
    const handle = runJob(
      {
        kind: 'correct',
        pcm: monoOf(buf),
        sampleRate: buf.sampleRate,
        notes,
        pitchStrength: st.pitchStrength,
        timingStrength: st.timingStrength,
      },
      (stage, v) => {
        if (cancelled) return;
        const progress = stage === 'Rendering' ? 0.5 + v * 0.5 : stage === 'Comparing with the score' ? 0.5 : v * 0.5;
        setJob(trackId, { status: 'running', progress, key });
      },
    );
    cancelJob = handle.cancel;
    const r = await handle.promise;
    if (cancelled) return;
    const out = getAudioContext().createBuffer(1, r.data.length, buf.sampleRate);
    out.copyToChannel(r.data as Float32Array<ArrayBuffer>, 0);
    processedCache.set(trackId, { recordingId: rec.id, key, buffer: out });
    setJob(trackId, { status: 'done', progress: 1, key, stats: r.stats });
  } catch (err) {
    if (cancelled || err instanceof JobCancelled) return;
    setJob(trackId, { status: 'error', progress: 0, key, error: (err as Error).message });
  } finally {
    if (corrections.get(trackId)?.key === key && !cancelled) corrections.delete(trackId);
  }
}

function sweep() {
  const recs = useMixer.getState().recordings;
  for (const id of processedCache.keys()) {
    if (processedCache.get(id)?.recordingId !== recs[id]?.id) processedCache.delete(id);
  }
  for (const [id, job] of corrections) {
    if (!recs[id]) {
      job.cancel();
      corrections.delete(id);
    }
  }
  for (const [trackId, rec] of Object.entries(recs)) {
    void ensureLevel(trackId, rec);
    void ensureCorrection(trackId, rec);
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
function schedule(delay: number) {
  clearTimeout(timer);
  timer = setTimeout(sweep, delay);
}

useTools.subscribe((s, prev) => {
  if (s.corrections !== prev.corrections) schedule(350);
});
useMixer.subscribe((s, prev) => {
  if (s.recordings !== prev.recordings) schedule(150);
});
useEditor.subscribe((s, prev) => {
  if (
    s.project.tracks !== prev.project.tracks ||
    s.project.tempo !== prev.project.tempo ||
    s.project.timeSignature !== prev.project.timeSignature
  ) {
    if (Object.keys(useMixer.getState().recordings).length) schedule(800);
  }
});

export function retryCorrection(trackId: string) {
  const rec = useMixer.getState().recordings[trackId];
  if (!rec) return;
  setJob(trackId, null);
  void ensureCorrection(trackId, rec);
}
