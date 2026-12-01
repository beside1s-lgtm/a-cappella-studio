import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { engine } from '../../audio/engine';
import { resumeAudio } from '../../audio/context';
import { createLivePitchDetector, type LivePitchDetector } from '../../audio/livePitch';
import { calibrateMicSync } from '../../audio/syncCalibration';
import { eventTicks, measureCapacity } from '../../lib/music';
import { isSamulPreset } from '../../samulnori/strokes';
import { useT } from '../../i18n';
import { useLiveTest } from '../../store/liveTestStore';
import { useMixer } from '../../store/mixerStore';
import { useEditor } from '../../store/projectStore';
import type { PartRef, TestRecord } from '../../team/types';
import type { TakeScore } from '../../types/dsp';
import { PauseIcon, PlayIcon } from '../icons';

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function midiLabel(midi: number): { note: string; hz: number } | null {
  if (Number.isNaN(midi)) return null;
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  const hz = Math.round(440 * Math.pow(2, (midi - 69) / 12));
  return { note: `${name}${octave}`, hz };
}

/** Samulnori parts are judged on timing only (no pitch). */
export function useRhythmOnly(trackId: string | null | undefined): boolean {
  return useEditor((s) => {
    const tr = trackId ? s.project.tracks.find((t) => t.id === trackId) : undefined;
    return !!tr && isSamulPreset(tr.preset);
  });
}

function isPickupMeasure(trackId: string): boolean {
  const project = useEditor.getState().project;
  const tr = project.tracks.find((t) => t.id === trackId);
  const m0 = tr?.measures[0];
  if (!m0 || !m0.events.length) return false;
  const cap = measureCapacity(project.timeSignature);
  const used = m0.events.reduce((s, e) => s + eventTicks(e), 0);
  return used < cap || m0.events[0]?.kind === 'rest';
}

/* -------------------------------------------------------------------------- */
/* Stage 1: Pre-Test Mic Check Overlay                                        */
/* -------------------------------------------------------------------------- */

export function MicCheckOverlay({
  parts,
  mine,
  track,
  onTrack,
  records,
  onStartCountdown,
  onCancel,
}: {
  parts: PartRef[];
  mine?: string;
  track: string;
  onTrack: (id: string) => void;
  records?: Record<string, TestRecord>;
  onStartCountdown: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const liveSyncOffsetMs = useMixer((s) => s.liveSyncOffsetMs);
  const rhythmOnly = useRhythmOnly(track);
  const [micReady, setMicReady] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [level, setLevel] = useState(0); // 0..16 segments
  const [reading, setReading] = useState<{ note: string; hz: number } | null>(null);
  const [deviceKey, setDeviceKey] = useState<string | undefined>(undefined);
  const [calState, setCalState] = useState<{ status: 'idle' | 'running' | 'done' | 'error'; msg?: string }>({ status: 'idle' });
  const streamRef = useRef<MediaStream | null>(null);
  const calAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let detector: LivePitchDetector | null = null;

    const init = async () => {
      try {
        const ctx = await resumeAudio();
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          video: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        streamRef.current = stream;
        const tr = stream.getAudioTracks()[0];
        const settings = tr?.getSettings() as (MediaTrackSettings & { deviceId?: string }) | undefined;
        const key = settings?.deviceId || tr?.label;
        if (key) {
          setDeviceKey(key);
          useMixer.getState().applyDeviceSyncOffset(key);
        }
        detector = createLivePitchDetector(ctx, stream);
        setMicReady(true);

        const tick = () => {
          if (cancelled || !detector) return;
          const r = detector.sample();
          const norm = Math.max(0, Math.min(1, (r.db + 55) / 45));
          setLevel(Math.round(norm * 16));
          setReading(midiLabel(r.midi));
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } catch (err) {
        if (cancelled) return;
        const e = err as Error;
        setMicError(
          e.name === 'NotAllowedError' || e.name === 'SecurityError'
            ? t('Allow microphone access to take the test.')
            : e.name === 'NotFoundError'
              ? t('No microphone was found.')
              : t('Could not open the {device}', { device: t('microphone') }),
        );
      }
    };

    void init();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      calAbort.current?.abort();
      detector?.dispose();
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    };
  }, [t]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && micReady) {
        e.preventDefault();
        onStartCountdown();
      } else if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [micReady, onStartCountdown, onCancel]);

  const runCalibration = async () => {
    calAbort.current?.abort();
    const ac = new AbortController();
    calAbort.current = ac;
    setCalState({ status: 'running', msg: t('Playing 3 beeps… hold earphones near the mic if needed.') });
    try {
      // Reuse the mic-check stream rather than opening the microphone a second time.
      const res = await calibrateMicSync(ac.signal, streamRef.current ?? undefined);
      setDeviceKey(res.deviceKey);
      useMixer.getState().setLiveSyncOffsetMs(res.extraOffsetMs, res.deviceKey);
      setCalState({
        status: 'done',
        msg: t('Saved for {device}: {rt}ms total ({offset}ms)', {
          device: res.deviceLabel,
          rt: res.roundTripMs,
          offset: res.extraOffsetMs > 0 ? `+${res.extraOffsetMs}` : String(res.extraOffsetMs),
        }),
      });
    } catch (err) {
      if (ac.signal.aborted) return;
      const code = (err as Error).message;
      setCalState({
        status: 'error',
        msg: code === 'NO_SIGNAL' ? t('No beep heard. Turn up volume or hold earphones near the mic.') : code,
      });
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-[clamp(0.25rem,2dvh,0.75rem)] backdrop-blur-md"
      style={{
        paddingTop: 'max(clamp(0.25rem, 2dvh, 0.75rem), env(safe-area-inset-top))',
        paddingBottom: 'max(clamp(0.25rem, 2dvh, 0.75rem), env(safe-area-inset-bottom))',
      }}
    >
      <motion.div
        initial={{ scale: 0.94, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.96, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 280, damping: 24 }}
        style={{ willChange: 'transform, opacity' }}
        className="flex max-h-full w-full max-w-2xl flex-col gap-[clamp(0.3rem,2.2dvh,0.75rem)] overflow-auto rounded-2xl border border-cyan-500/30 bg-slate-900/95 p-[clamp(0.5rem,3dvh,1rem)] text-slate-100 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-[clamp(0.25rem,1.6dvh,0.625rem)]">
          <div>
            <div className="text-[11px] font-bold uppercase leading-tight tracking-widest text-cyan-400">{t('Mic check')}</div>
            <h2 className="text-[clamp(0.875rem,3.6dvh,1rem)] font-bold leading-snug text-white">{t('Choose the part to test')}</h2>
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-1">
            <span className={`h-2 w-2 rounded-full ${micReady ? 'bg-emerald-400 shadow-[0_0_8px_#10B981]' : 'bg-amber-400'}`} />
            <span className="font-mono text-xs text-slate-200">
              {reading && !rhythmOnly ? `${reading.note} · ${reading.hz} Hz` : micError ? t('Mic error') : micReady ? t('Listening…') : t('Connecting…')}
            </span>
          </div>
        </div>

        {/* Segmented Neon RMS Level Visualizer */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/80 px-2.5 py-[clamp(0.3rem,1.6dvh,0.625rem)]">
          <div className="mb-[clamp(0.2rem,1dvh,0.375rem)] flex items-center justify-between text-[11px] text-slate-400">
            <span>{t('Input level')}</span>
            <span className={micError ? 'text-rose-300' : undefined}>
              {micError
                ? micError
                : micReady
                  ? rhythmOnly
                    ? t('Play a stroke to test the mic')
                    : t('Sing or play a note to test the mic')
                  : t('Requesting permission…')}
            </span>
          </div>
          <div className="grid grid-cols-[repeat(16,minmax(0,1fr))] gap-1">
            {Array.from({ length: 16 }, (_, i) => {
              const active = i < level;
              const color = i >= 13 ? 'bg-rose-500' : i >= 9 ? 'bg-emerald-400' : 'bg-cyan-400';
              return (
                <div
                  key={i}
                  className={`h-[clamp(0.4rem,2dvh,0.75rem)] rounded-sm transition-colors duration-75 ${active ? color : 'bg-slate-800'}`}
                />
              );
            })}
          </div>
        </div>

        <div className={`grid grid-cols-2 gap-[clamp(0.3rem,1.6dvh,0.5rem)] ${parts.length > 6 ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
          {parts.map((p) => {
            const rec = records?.[p.trackId];
            return (
              <button
                key={p.trackId}
                type="button"
                onClick={() => onTrack(p.trackId)}
                className={`min-h-[clamp(2.25rem,10dvh,3rem)] rounded-xl border px-3 py-[clamp(0.2rem,1.4dvh,0.5rem)] text-left text-sm leading-tight transition-colors ${
                  track === p.trackId
                    ? 'border-cyan-400 bg-cyan-500/15 text-white'
                    : 'border-slate-700 bg-slate-800/60 text-slate-200 active:bg-slate-700'
                }`}
              >
                <div className="truncate font-semibold">{p.name}</div>
                <div className="mt-px truncate text-[11px] text-slate-400">
                  {p.trackId === mine && <span className="mr-1 text-cyan-300">{t('My part')}</span>}
                  {rec ? t('Best {best}, {n} tests', { best: rec.best, n: rec.n }) : t('No test yet')}
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex-1 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-[clamp(0.3rem,1.6dvh,0.5rem)]">
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
              <span>{t('Mic sync offset')}</span>
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-slate-100">{liveSyncOffsetMs > 0 ? `+${liveSyncOffsetMs}ms` : `${liveSyncOffsetMs}ms`}</span>
                <button
                  type="button"
                  onClick={() => (calState.status === 'running' ? calAbort.current?.abort() : void runCalibration())}
                  className="rounded border border-cyan-500/50 bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200"
                >
                  {calState.status === 'running' ? t('Measuring…') : t('Auto sync')}
                </button>
              </div>
            </div>
            <input
              type="range"
              min={-200}
              max={500}
              step={10}
              value={liveSyncOffsetMs}
              onChange={(e) => useMixer.getState().setLiveSyncOffsetMs(Number(e.target.value), deviceKey)}
              aria-label={t('Mic sync offset')}
              className="mt-[clamp(0.2rem,1dvh,0.375rem)] h-1.5 w-full accent-cyan-400"
            />
            {calState.msg && (
              <p className={`mt-1 text-[10px] ${calState.status === 'error' ? 'text-rose-300' : 'text-emerald-300'}`}>
                {calState.msg}
              </p>
            )}
          </div>

          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="h-[clamp(2.5rem,11dvh,3rem)] rounded-xl border border-slate-700 px-4 text-sm font-medium text-slate-300 active:bg-slate-800"
            >
              {t('Cancel')}
            </button>
            <button
              type="button"
              disabled={!micReady}
              onClick={() => onStartCountdown()}
              className="h-[clamp(2.5rem,11dvh,3rem)] rounded-xl bg-cyan-500 px-5 text-sm font-bold text-slate-950 shadow-[0_0_20px_rgba(6,182,212,0.4)] transition hover:bg-cyan-400 disabled:bg-slate-700 disabled:text-slate-400 disabled:shadow-none"
            >
              {t('Start countdown')}
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

/* -------------------------------------------------------------------------- */
/* Stage 2 & Resume: Visual Countdown Synced 1:1 to Existing Pre-Count        */
/* -------------------------------------------------------------------------- */

export function CountdownOverlay({ trackId, resuming }: { trackId: string; resuming: boolean }) {
  const t = useT();
  const ts = useEditor((s) => s.project.timeSignature);
  const [label, setLabel] = useState<string>(resuming ? '2' : String(ts.beats));
  const [isStrong, setIsStrong] = useState(true);
  const [goFlash, setGoFlash] = useState(false);

  const isCompound = ts.beatValue === 8 && (ts.beats === 6 || ts.beats === 9 || ts.beats === 12);
  const pickup = useMemo(() => !resuming && isPickupMeasure(trackId), [resuming, trackId]);

  useEffect(() => {
    let raf = 0;
    const step = () => {
      const info = engine.getCountInInfo();
      const trState = useMixer.getState().transport;
      if (trState === 'recording') {
        setGoFlash(true);
        setLabel('GO');
        setTimeout(() => {
          if (useLiveTest.getState().phase === 'COUNTDOWN' || useLiveTest.getState().phase === 'RESUME_COUNTDOWN') {
            useLiveTest.getState().setPhase('ACTIVE');
          }
        }, 260);
        return;
      }
      if (info && info.beatsPerMeasure > 0) {
        const remainingSec = info.songStartCtx - info.ctxTime;
        const beatIdx = Math.ceil(remainingSec / info.beatSec);
        const clamped = Math.max(1, Math.min(info.beatsPerMeasure, beatIdx));
        setLabel(String(clamped));
        setIsStrong(clamped === info.beatsPerMeasure || (isCompound && clamped % 3 === 0));
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [isCompound]);

  return (
    <div className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/35 backdrop-blur-[2px]">
      {resuming && (
        <div className="mb-2 rounded-full border border-cyan-500/40 bg-slate-900/90 px-3 py-0.5 text-xs font-semibold uppercase tracking-widest text-cyan-300">
          {t('Resuming…')}
        </div>
      )}
      <AnimatePresence mode="popLayout">
        <motion.div
          key={label}
          initial={{ scale: 1.45, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.75, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 380, damping: 24 }}
          style={{ willChange: 'transform, opacity' }}
          className={`font-mono text-7xl font-black tracking-tight drop-shadow-[0_0_24px_rgba(6,182,212,0.65)] ${
            goFlash ? 'text-emerald-400' : isStrong ? 'text-cyan-300' : 'text-white'
          }`}
        >
          {label}
        </motion.div>
      </AnimatePresence>
      {!resuming && (
        <div className="mt-3 flex items-center gap-2">
          <span className="rounded-full border border-slate-700 bg-slate-900/90 px-3 py-1 font-mono text-xs font-bold text-slate-200">
            {ts.beats}/{ts.beatValue}
          </span>
          {isCompound && (
            <span className="rounded-full border border-cyan-500/40 bg-cyan-950/80 px-2.5 py-1 text-[11px] font-semibold text-cyan-200">
              {t('Compound meter')}
            </span>
          )}
          {pickup && (
            <span className="rounded-full border border-amber-500/40 bg-amber-950/80 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
              {t('Pick-up bar')}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Stage 5: Arcade Top HUD                                                    */
/* -------------------------------------------------------------------------- */

export function ArcadeHud({ onPause, onExit }: { onPause: () => void; onExit: () => void }) {
  const t = useT();
  const { phase, score, combo, multiplier, cents, trackId, lastTimingMs, hitSeq } = useLiveTest(
    useShallow((s) => ({
      phase: s.phase,
      score: s.score,
      combo: s.combo,
      multiplier: s.multiplier,
      cents: s.cents,
      trackId: s.trackId,
      lastTimingMs: s.lastTimingMs,
      hitSeq: s.hitSeq,
    })),
  );
  const rhythmOnly = useRhythmOnly(trackId);

  // Rhythm meter: ±160 ms (the GOOD window) across the bar; early to the left, late to the right.
  const timingPosPct = lastTimingMs === null ? 50 : Math.max(0, Math.min(100, 50 + (lastTimingMs / 160) * 50));
  const absTiming = lastTimingMs === null ? null : Math.abs(lastTimingMs);
  const timingColor =
    absTiming === null ? 'bg-slate-600' : absTiming <= 50 ? 'bg-emerald-400' : absTiming <= 100 ? 'bg-lime-400' : absTiming <= 160 ? 'bg-amber-400' : 'bg-rose-500';

  const glowCls =
    multiplier >= 4
      ? 'border-emerald-400/80 shadow-[0_0_16px_rgba(16,185,129,0.45)] text-emerald-300'
      : multiplier >= 2
        ? 'border-cyan-400/70 shadow-[0_0_12px_rgba(6,182,212,0.35)] text-cyan-300'
        : 'border-slate-700 text-slate-300';

  // The scale shows ±50c; cents beyond it pin the needle to the edge and turn it red.
  const tunerPosPct = cents === null ? 50 : Math.max(0, Math.min(100, 50 + cents));
  const tunerColor =
    cents === null ? 'bg-slate-600' : Math.abs(cents) <= 35 ? 'bg-emerald-400' : Math.abs(cents) <= 50 ? 'bg-amber-400' : 'bg-rose-500';

  return (
    <div
      style={{ willChange: 'transform, opacity' }}
      className="fixed inset-x-0 top-0 z-40 flex h-12 items-center justify-between gap-3 border-b border-slate-700/60 bg-slate-900/85 px-3 backdrop-blur-md"
    >
      <div className="flex items-center gap-3">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{t('Score')}</div>
          <div className="font-mono text-lg font-black leading-none tabular-nums text-white">{score.toLocaleString()}</div>
        </div>
        <motion.div
          key={combo}
          initial={{ scale: combo > 0 ? 1.15 : 1 }}
          animate={{ scale: 1 }}
          transition={{ type: 'spring', stiffness: 400, damping: 20 }}
          className={`flex items-center gap-1.5 rounded-lg border bg-slate-950/80 px-2.5 py-1 ${glowCls}`}
        >
          <span className="font-mono text-sm font-bold tabular-nums">{combo}</span>
          <span className="text-[10px] font-bold uppercase">{t('Combo')}</span>
          {multiplier > 1 && (
            <span className="rounded bg-white/10 px-1 font-mono text-[11px] font-black">x{multiplier}</span>
          )}
        </motion.div>
      </div>

      {rhythmOnly ? (
        /* Timing meter: where the last stroke landed against the beat */
        <div className="hidden max-w-xs flex-1 flex-col items-center sm:flex">
          <div className="mb-1 flex w-full justify-between text-[10px] text-slate-400">
            <span>{t('Early')}</span>
            <span className="font-mono text-slate-200">
              {lastTimingMs === null ? '—' : lastTimingMs > 0 ? `+${lastTimingMs}ms` : `${lastTimingMs}ms`}
            </span>
            <span>{t('Late')}</span>
          </div>
          <div className="relative h-2 w-full rounded-full bg-slate-800">
            {/* PERFECT zone (±50 ms) */}
            <div className="absolute top-0 h-full rounded-full bg-emerald-500/25" style={{ left: '34.4%', width: '31.2%' }} />
            <div className="absolute left-1/2 top-0 h-full w-0.5 -translate-x-1/2 bg-slate-400" />
            <motion.div
              key={hitSeq}
              initial={{ scale: 1.8 }}
              animate={{ scale: 1 }}
              transition={{ type: 'spring', stiffness: 500, damping: 22 }}
              className={`absolute top-1/2 -ml-1.5 -mt-1.5 h-3 w-3 rounded-full ${timingColor}`}
              style={{ left: `${timingPosPct}%` }}
            />
          </div>
        </div>
      ) : (
      /* Compact Real-Time Pitch Tuner Bar (-50c to +50c) */
      <div className="hidden max-w-xs flex-1 flex-col items-center sm:flex">
        <div className="mb-1 flex w-full justify-between font-mono text-[10px] text-slate-400">
          <span>-50c</span>
          <span className="text-slate-200">{cents === null ? '—' : cents > 0 ? `+${cents}c` : `${cents}c`}</span>
          <span>+50c</span>
        </div>
        <div className="relative h-2 w-full rounded-full bg-slate-800">
          <div className="absolute left-1/2 top-0 h-full w-0.5 -translate-x-1/2 bg-slate-500" />
          <div
            className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full transition-[left] duration-75 ${tunerColor}`}
            style={{ left: `${tunerPosPct}%` }}
          />
        </div>
      </div>
      )}

      <div className="flex items-center gap-1.5">
        {phase === 'ACTIVE' && (
          <button
            type="button"
            onClick={onPause}
            aria-label={t('Pause')}
            title={t('Pause')}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-200 active:bg-slate-700"
          >
            <PauseIcon size={16} />
          </button>
        )}
        <button
          type="button"
          onClick={onExit}
          className="h-9 rounded-lg border border-slate-700 bg-slate-800 px-3 text-xs font-semibold text-slate-200 active:bg-slate-700"
        >
          {t('Exit test')}
        </button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Stage 2B: Pause Modal                                                      */
/* -------------------------------------------------------------------------- */

export function PauseModal({
  onResume,
  onRestart,
  onExit,
}: {
  onResume: () => void;
  onRestart: () => void;
  onExit: () => void;
}) {
  const t = useT();
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
    >
      <motion.div
        initial={{ scale: 0.92, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 320, damping: 24 }}
        className="w-full max-w-xs space-y-2.5 rounded-2xl border border-slate-700 bg-slate-900/95 p-5 text-center shadow-2xl"
      >
        <div className="text-xs font-bold uppercase tracking-widest text-cyan-400">{t('Paused')}</div>
        <h3 className="text-lg font-bold text-white">{t('Test paused')}</h3>
        <div className="space-y-2 pt-2">
          <button
            type="button"
            onClick={onResume}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 text-sm font-bold text-slate-950 active:bg-cyan-400"
          >
            <PlayIcon size={16} />
            {t('Resume')}
          </button>
          <button
            type="button"
            onClick={onRestart}
            className="h-11 w-full rounded-xl border border-slate-700 bg-slate-800 text-sm font-semibold text-slate-200 active:bg-slate-700"
          >
            {t('Start over')}
          </button>
          <button
            type="button"
            onClick={onExit}
            className="h-11 w-full rounded-xl border border-slate-800 text-sm font-medium text-slate-400 active:bg-slate-800"
          >
            {t('Exit test')}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

/* -------------------------------------------------------------------------- */
/* Stage 6: Post-Performance Commercial Scorecard                             */
/* -------------------------------------------------------------------------- */

export function ScorecardModal({
  part,
  result,
  onRetry,
  onExit,
}: {
  part: string;
  result: TakeScore;
  onRetry: () => void;
  onExit: () => void;
}) {
  const t = useT();
  const { score, maxCombo, counts, strays, timingErrorSumMs, timingErrorCount, reviewMissed, toggleReviewMissed } = useLiveTest(
    useShallow((s) => ({
      strays: s.strays,
      score: s.score,
      maxCombo: s.maxCombo,
      counts: s.counts,
      timingErrorSumMs: s.timingErrorSumMs,
      timingErrorCount: s.timingErrorCount,
      reviewMissed: s.reviewMissed,
      toggleReviewMissed: s.toggleReviewMissed,
    })),
  );

  const pct = Math.max(0, Math.min(100, Math.round(result.totalPct)));
  const rank = pct >= 90 ? 'S' : pct >= 80 ? 'A' : pct >= 65 ? 'B' : 'C';
  const rankColor =
    rank === 'S' ? 'text-cyan-300 border-cyan-400/60 bg-cyan-500/15' : rank === 'A' ? 'text-emerald-300 border-emerald-400/60 bg-emerald-500/15' : rank === 'B' ? 'text-amber-300 border-amber-400/60 bg-amber-500/15' : 'text-rose-300 border-rose-400/60 bg-rose-500/15';
  const avgOffset = timingErrorCount > 0 ? Math.round(timingErrorSumMs / timingErrorCount) : 0;

  const r = 42;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - pct / 100);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className={`fixed inset-0 z-50 flex items-center justify-center p-3 ${reviewMissed ? 'pointer-events-none bg-transparent' : 'bg-slate-950/75 backdrop-blur-md'}`}
    >
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 280, damping: 24 }}
        className="pointer-events-auto w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900/95 p-5 text-slate-100 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-widest text-cyan-400">{t('Test result')}</div>
            <h3 className="text-base font-bold text-white">{part}</h3>
          </div>
          <motion.div
            initial={{ scale: 0.4, rotate: -15 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 16, delay: 0.1 }}
            className={`flex h-12 w-12 items-center justify-center rounded-xl border font-mono text-3xl font-black ${rankColor}`}
          >
            {rank}
          </motion.div>
        </div>

        <div className="my-4 flex items-center gap-5">
          {/* Animated Circular Accuracy Gauge */}
          <div className="relative flex h-28 w-28 shrink-0 items-center justify-center">
            <svg className="-rotate-90" width="104" height="104" viewBox="0 0 104 104">
              <circle cx="52" cy="52" r={r} fill="none" stroke="#1E293B" strokeWidth="9" />
              <motion.circle
                cx="52"
                cy="52"
                r={r}
                fill="none"
                stroke="#06B6D4"
                strokeWidth="9"
                strokeLinecap="round"
                strokeDasharray={circ}
                initial={{ strokeDashoffset: circ }}
                animate={{ strokeDashoffset: dashOffset }}
                transition={{ duration: 0.85, ease: 'easeOut' }}
              />
            </svg>
            <div className="absolute text-center">
              <div className="font-mono text-2xl font-black leading-none text-white">{pct}%</div>
              <div className="mt-0.5 text-[10px] uppercase text-slate-400">{t('Final grade')}</div>
            </div>
          </div>

          <div className="grid flex-1 grid-cols-2 gap-2 text-xs">
            {/* The gauge is the careful after-the-take grade (what gets saved); the tiles are the live judgement. */}
            <div className="col-span-2 -mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {t('Live judgement')}
            </div>
            <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
              <span className="text-slate-400">{t('Score')}</span>
              <div className="font-mono text-sm font-bold text-white">{score.toLocaleString()}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
              <span className="text-slate-400">{t('Max combo')}</span>
              <div className="font-mono text-sm font-bold text-cyan-300">{maxCombo}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
              <span className="text-slate-400">{t('Avg timing')}</span>
              <div className="font-mono text-sm font-bold text-slate-200">{avgOffset > 0 ? `+${avgOffset}ms` : `${avgOffset}ms`}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
              <span className="text-emerald-400">PERFECT / GREAT</span>
              <div className="font-mono text-sm font-bold text-white">
                {counts.perfect} / {counts.great}
              </div>
            </div>
            <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
              <span className="text-amber-400">GOOD</span>
              <div className="font-mono text-sm font-bold text-white">{counts.good}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
              <span className="text-rose-400">MISS</span>
              <div className="font-mono text-sm font-bold text-white">{counts.miss}</div>
            </div>
            {strays > 0 && (
              <div className="col-span-2 rounded-lg bg-slate-950/70 px-2.5 py-1.5">
                <span className="text-orange-300">{t('Extra strokes')}</span>
                <div className="font-mono text-sm font-bold text-white">{strays}</div>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="h-11 flex-1 rounded-xl bg-cyan-500 px-3 text-sm font-bold text-slate-950 active:bg-cyan-400"
          >
            {t('Try again')}
          </button>
          <button
            type="button"
            onClick={toggleReviewMissed}
            className={`h-11 flex-1 rounded-xl border px-3 text-sm font-semibold ${
              reviewMissed
                ? 'border-rose-400 bg-rose-500/20 text-rose-200'
                : 'border-slate-700 bg-slate-800 text-slate-200 active:bg-slate-700'
            }`}
          >
            {reviewMissed ? t('Hide missed bars') : t('Show missed bars')}
          </button>
          <button
            type="button"
            onClick={onExit}
            className="h-11 rounded-xl border border-slate-700 px-4 text-sm font-medium text-slate-300 active:bg-slate-800"
          >
            {t('Exit test')}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
