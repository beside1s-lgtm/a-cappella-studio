import { correctionOf, useTools } from '../store/toolsStore';
import { useMixer } from '../store/mixerStore';
import { useEditor } from '../store/projectStore';
import { engine } from '../audio/engine';
import { buildTimeline } from '../audio/timeline';
import { getAudioContext } from '../audio/context';
import { recordingAlignSec, type VoiceRecording } from '../types/playback';
import type { CorrectionJob, ScoreJob, ScoredNote, TakeScore } from '../types/dsp';
import type { ScoreNoteInput } from './score';
import { isSamulPreset } from '../samulnori/strokes';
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

/**
 * Score notes from where the take began to the end of the song, with the
 * written bar each one belongs to (repeats play a bar more than once).
 */
function scoreNotesFor(trackId: string, rec: VoiceRecording): ScoreNoteInput[] {
  const tl = buildTimeline(useEditor.getState().project);
  const align = recordingAlignSec(rec);
  const track = tl.tracks.find((t) => t.trackId === trackId);
  const slots = tl.slots;
  let si = 0;
  const out: ScoreNoteInput[] = [];
  const sorted = [...(track?.notes ?? [])].sort((a, b) => a.start - b.start);
  for (const n of sorted) {
    while (si + 1 < slots.length && slots[si].end <= n.start + 1e-6) si++;
    if (n.dur < 0.04 || n.start - align < -0.1) continue;
    out.push({
      start: n.start - align,
      end: n.start + n.dur - align,
      midi: n.midi,
      measure: slots[si]?.measure ?? 0,
      ...(n.grace || (n.vel ?? 1) <= 0 ? { quiet: true } : {}),
    });
  }
  return out;
}

/** Rhythm parts: an extra stroke weighs half a missed note (the live judgement uses the same). */
const EXTRA_STROKE_WEIGHT = 0.5;

function summarise(rec: VoiceRecording, key: string, notes: ScoredNote[], pitched: boolean, extra = 0): TakeScore {
  let w = 0;
  let pw = 0;
  let tw = 0;
  const bars = new Map<number, { w: number; v: number }>();
  for (const n of notes) {
    const d = n.end - n.start;
    w += d;
    pw += d * (n.pitch ?? 0);
    tw += n.timing;
    const v = pitched ? 0.6 * (n.pitch ?? 0) + 0.4 * n.timing : n.timing;
    const b = bars.get(n.measure) ?? { w: 0, v: 0 };
    b.w += d;
    b.v += d * v;
    bars.set(n.measure, b);
  }
  const pitchPct = pitched ? (w > 0 ? (pw / w) * 100 : 0) : null;
  const timingPct = notes.length ? (tw / (notes.length + extra * EXTRA_STROKE_WEIGHT)) * 100 : 0;
  const totalPct = pitchPct === null ? timingPct : 0.6 * pitchPct + 0.4 * timingPct;
  const measures: Record<number, number> = {};
  for (const [m, b] of bars) if (b.w > 0) measures[m] = b.v / b.w;
  return { recordingId: rec.id, key, pitchPct, timingPct, totalPct, notes, measures, ...(extra ? { extraStrokes: extra } : {}) };
}

const scoring = new Map<string, Running>();

function setScore(trackId: string, job: ScoreJob | null) {
  useTools.setState((s) => {
    const scores = { ...s.scores };
    if (job) scores[trackId] = job;
    else delete scores[trackId];
    return { scores };
  });
}

async function ensureScore(trackId: string, rec: VoiceRecording) {
  const track = useEditor.getState().project.tracks.find((t) => t.id === trackId);
  if (!track) return;
  const pitched = !isSamulPreset(track.preset);
  const notes = scoreNotesFor(trackId, rec);
  const key = [
    rec.id,
    rec.offsetMs,
    pitched ? 'p' : 'r',
    hash(notes.map((n) => `${n.start.toFixed(3)}:${n.end.toFixed(3)}:${n.midi}:${n.measure}${n.quiet ? 'q' : ''}`).join(',')),
  ].join('|');
  if (useTools.getState().scores[trackId]?.key === key || scoring.get(trackId)?.key === key) return;

  scoring.get(trackId)?.cancel();
  let cancelled = false;
  let cancelJob = () => undefined as void;
  scoring.set(trackId, {
    key,
    cancel: () => {
      cancelled = true;
      cancelJob();
    },
  });
  setScore(trackId, { status: 'running', progress: 0, key });
  try {
    if (!notes.length) throw new Error(tr('This voice has no score notes after the point where the take began'));
    const buf = await engine.decodeTake(rec);
    if (cancelled) return;
    if (!buf) throw new Error(tr('The take could not be decoded'));
    // Grade only notes up to where the take stopped so stopping early scores performance so far.
    const reached = notes.filter((n) => n.start < buf.duration - 0.05);
    if (!reached.length) throw new Error(tr('The take was too short to grade'));
    const handle = runJob({ kind: 'score', pcm: monoOf(buf), sampleRate: buf.sampleRate, notes: reached, pitched }, (stage, v) => {
      if (cancelled) return;
      setScore(trackId, { status: 'running', progress: stage === 'Analysing take' ? v * 0.95 : 0.95, key });
    });
    cancelJob = handle.cancel;
    const r = await handle.promise;
    if (cancelled) return;
    setScore(trackId, { status: 'done', key, result: summarise(rec, key, r.notes, pitched, r.extra) });
  } catch (err) {
    if (cancelled || err instanceof JobCancelled) return;
    setScore(trackId, { status: 'error', key, error: (err as Error).message });
  } finally {
    if (scoring.get(trackId)?.key === key && !cancelled) scoring.delete(trackId);
  }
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
  for (const jobs of [corrections, scoring]) {
    for (const [id, job] of jobs) {
      if (!recs[id]) {
        job.cancel();
        jobs.delete(id);
      }
    }
  }
  for (const [trackId, rec] of Object.entries(recs)) {
    void ensureLevel(trackId, rec);
    void ensureCorrection(trackId, rec);
    void ensureScore(trackId, rec);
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

export function retryScore(trackId: string) {
  const rec = useMixer.getState().recordings[trackId];
  if (!rec) return;
  setScore(trackId, null);
  void ensureScore(trackId, rec);
}

export function retryCorrection(trackId: string) {
  const rec = useMixer.getState().recordings[trackId];
  if (!rec) return;
  setJob(trackId, null);
  void ensureCorrection(trackId, rec);
}
