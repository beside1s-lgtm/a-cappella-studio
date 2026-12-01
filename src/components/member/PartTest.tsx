import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { useLiveTest } from '../../store/liveTestStore';
import { useTools } from '../../store/toolsStore';
import { engine } from '../../audio/engine';
import { retryScore } from '../../dsp/takeProcessor';
import { useT } from '../../i18n';
import type { PartRef, TestRecord } from '../../team/types';
import type { TakeScore } from '../../types/dsp';
import { StopIcon } from '../icons';
import { ArcadeHud, CountdownOverlay, MicCheckOverlay, PauseModal, ScorecardModal, useRhythmOnly } from './TestOverlays';

const LOCAL_KEY = 'sss.localTests.v1';
type LocalTests = Record<string, Record<string, TestRecord>>;

function readLocal(): LocalTests {
  try {
    return (JSON.parse(localStorage.getItem(LOCAL_KEY) ?? '{}') as LocalTests) ?? {};
  } catch {
    return {};
  }
}

export function addTestResult(
  r: TestRecord | undefined,
  score: number,
  pitch: number | null,
  timing: number,
  at: string,
): TestRecord {
  const prev = r ?? { n: 0, best: 0, bestAt: '', last: 0, at: '' };
  const best = score >= prev.best;
  return {
    n: prev.n + 1,
    best: best ? score : prev.best,
    bestAt: best ? at : prev.bestAt,
    last: score,
    at,
    pitch,
    timing,
  };
}

export function useLocalTests(songId: string): [Record<string, TestRecord>, (trackId: string, r: TakeScore) => void] {
  const [all, setAll] = useState<LocalTests>(readLocal);
  const add = (trackId: string, r: TakeScore) => {
    const next = readLocal();
    const bySong = next[songId] ?? {};
    bySong[trackId] = addTestResult(
      bySong[trackId],
      Math.round(r.totalPct),
      r.pitchPct === null ? null : Math.round(r.pitchPct),
      Math.round(r.timingPct),
      new Date().toISOString(),
    );
    next[songId] = bySong;
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(next));
    } catch {
      /* kept for this visit only */
    }
    setAll(next);
  };
  return [all[songId] ?? {}, add];
}

export function PartTest({
  parts,
  mine,
  track,
  onTrack,
  records,
  onResult,
  compact = false,
  buttonClass = 'h-10 px-3 text-sm',
}: {
  parts: PartRef[];
  mine?: string;
  track: string;
  onTrack: (trackId: string) => void;
  records?: Record<string, TestRecord>;
  onResult: (trackId: string, result: TakeScore) => void;
  shared?: boolean;
  compact?: boolean;
  buttonClass?: string;
}) {
  const t = useT();
  const { phase, trackId: testTrackId, currentBar, totalBars, progressPct, accuracyPct, result } = useLiveTest(
    useShallow((s) => ({
      phase: s.phase,
      trackId: s.trackId,
      currentBar: s.currentBar,
      totalBars: s.totalBars,
      progressPct: s.progressPct,
      accuracyPct: s.accuracyPct,
      result: s.result,
    })),
  );
  const { transport, message } = useMixer(useShallow((s) => ({ transport: s.transport, message: s.message })));
  const activeTrack = testTrackId ?? track;
  const rhythmOnly = useRhythmOnly(activeTrack);
  const rec = useMixer((s) => s.recordings[activeTrack] ?? null);
  const job = useTools((s) => s.scores[activeTrack]);

  const [prevRecId, setPrevRecId] = useState<string | null>(null);
  const [gradingRecId, setGradingRecId] = useState<string | null>(null);
  const reported = useRef<string | null>(null);

  const partName = (id: string) => parts.find((p) => p.trackId === id)?.name ?? '';

  const handleOpenMicCheck = () => {
    const ed = useEditor.getState();
    useLiveTest.getState().openMicCheck(track, ed.project.measureCount);
  };

  const handleExit = useCallback(() => {
    // Leaving test mode throws the unfinished take away instead of saving it over the part's recording.
    if (useLiveTest.getState().phase !== 'RESULT') engine.abortTest();
    setPrevRecId(null);
    setGradingRecId(null);
    useLiveTest.getState().exitTest();
  }, []);

  const handleStartCountdown = useCallback(() => {
    const ed = useEditor.getState();
    const targetTrack = useLiveTest.getState().trackId ?? track;
    ed.setActiveTrack(targetTrack);
    ed.setCursor(targetTrack, 0, 0);
    useMixer.setState({ message: null });
    useMixer.getState().setRecordKind('audio');
    setPrevRecId(useMixer.getState().recordings[targetTrack]?.id ?? null);
    setGradingRecId(null);
    useLiveTest.getState().resetRun(targetTrack, ed.project.measureCount);
    void engine.record(targetTrack, 0);
  }, [track]);

  const handlePause = useCallback(() => {
    if (useLiveTest.getState().phase !== 'ACTIVE') return;
    engine.pauseTest();
    useLiveTest.getState().setPhase('PAUSED');
  }, []);

  const handleResume = useCallback(() => {
    if (useLiveTest.getState().phase !== 'PAUSED') return;
    useLiveTest.getState().setPhase('RESUME_COUNTDOWN');
    void engine.resumeTest(2);
  }, []);

  const handleStopAndGrade = useCallback(() => {
    const ph = useLiveTest.getState().phase;
    engine.halt();
    // Stopped while paused / during the resume count-in: grade what was sung so far.
    // halt() has already moved the transport to 'saving', so the watcher waits for the take.
    if (ph === 'PAUSED' || ph === 'RESUME_COUNTDOWN') useLiveTest.getState().setPhase('ACTIVE');
  }, []);

  // Spacebar shortcut for Pause / Resume during ACTIVE / PAUSED
  useEffect(() => {
    if (phase !== 'ACTIVE' && phase !== 'PAUSED') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        if (phase === 'ACTIVE') handlePause();
        else handleResume();
      } else if (e.key === 'Escape') {
        handleExit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, handlePause, handleResume, handleExit]);

  // Watch transport -> recording finish -> scoring -> RESULT
  useEffect(() => {
    if (phase === 'COUNTDOWN' && transport === 'stopped' && message) {
      handleExit();
      return;
    }
    if (phase === 'ACTIVE' && transport === 'stopped') {
      if (rec && rec.id !== prevRecId) {
        setGradingRecId(rec.id);
      } else {
        // Stopped before producing a valid take (e.g., too short)
        useLiveTest.getState().exitTest();
      }
    }
  }, [phase, transport, message, rec, prevRecId, handleExit]);

  useEffect(() => {
    if (!gradingRecId || !testTrackId) return;
    if (job?.status === 'done' && job.result.recordingId === gradingRecId) {
      setGradingRecId(null);
      useLiveTest.getState().setResult(job.result);
      if (reported.current !== gradingRecId) {
        reported.current = gradingRecId;
        onResult(testTrackId, job.result);
      }
    }
  }, [gradingRecId, testTrackId, job, onResult]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (useLiveTest.getState().phase !== 'IDLE') {
        engine.abortTest();
        useLiveTest.getState().exitTest();
      }
    };
  }, []);

  const stopped = transport === 'stopped';
  const showHud = phase === 'COUNTDOWN' || phase === 'ACTIVE' || phase === 'PAUSED' || phase === 'RESUME_COUNTDOWN';

  return (
    <>
      <button
        type="button"
        onClick={handleOpenMicCheck}
        disabled={!stopped || phase !== 'IDLE'}
        className={
          compact
            ? `flex ${buttonClass} shrink-0 items-center justify-center rounded-md border border-indigo-500/45 bg-indigo-950/75 text-white active:bg-indigo-900 disabled:border-slate-700 disabled:bg-slate-800 disabled:opacity-40`
            : `flex ${buttonClass} shrink-0 items-center gap-1 rounded-lg bg-violet-600 font-bold uppercase tracking-wide text-white active:bg-violet-700 disabled:bg-slate-700 disabled:text-slate-400`
        }
        aria-label={t('Test my singing')}
        title={t('Test my singing')}
      >
        {compact ? (
          <span className="h-3.5 w-3.5 rounded-full bg-red-500 shadow-[0_0_6px_rgba(239,68,68,0.65)]" aria-hidden="true" />
        ) : (
          t('Test')
        )}
      </button>

      {createPortal(
        <>
          {showHud && <ArcadeHud onPause={handlePause} onExit={handleExit} />}

          <AnimatePresence>
            {phase === 'MIC_CHECK' && (
              <MicCheckOverlay
                parts={parts}
                mine={mine}
                track={track}
                onTrack={(id) => {
                  onTrack(id);
                  useLiveTest.getState().openMicCheck(id, useEditor.getState().project.measureCount);
                }}
                records={records}
                onStartCountdown={handleStartCountdown}
                onCancel={handleExit}
              />
            )}

            {(phase === 'COUNTDOWN' || phase === 'RESUME_COUNTDOWN') && testTrackId && (
              <CountdownOverlay trackId={testTrackId} resuming={phase === 'RESUME_COUNTDOWN'} />
            )}

            {phase === 'PAUSED' && (
              <PauseModal onResume={handleResume} onRestart={handleStartCountdown} onExit={handleExit} />
            )}

            {phase === 'RESULT' && result && (
              <ScorecardModal
                part={partName(activeTrack)}
                result={result}
                onRetry={handleStartCountdown}
                onExit={handleExit}
              />
            )}
          </AnimatePresence>

          {/* Bottom Progress & Accuracy Footer during active test */}
          {(phase === 'ACTIVE' || phase === 'PAUSED' || phase === 'RESUME_COUNTDOWN') && (
            <div
              className="fixed inset-x-0 bottom-0 z-40 border-t border-cyan-500/35 bg-slate-950/95 px-3 py-2 backdrop-blur-md"
              style={{
                paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))',
                paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
                paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
              }}
            >
              <div className="mb-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div className="h-full bg-cyan-400 transition-[width] duration-150" style={{ width: `${progressPct}%` }} />
              </div>
              <div className="flex items-center gap-3">
                <span className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-rose-500" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-slate-100">
                    {rhythmOnly
                      ? t('Test: playing {part}', { part: partName(activeTrack) })
                      : t('Test: singing {part}', { part: partName(activeTrack) })}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-300">
                    <span className="tabular-nums">
                      {t('Bar {cur} / {total} ({pct}%)', {
                        cur: currentBar,
                        total: totalBars,
                        pct: progressPct,
                      })}
                    </span>
                    <span className="font-semibold tabular-nums">
                      {t('Accuracy')}:{' '}
                      <span
                        className={
                          accuracyPct === null
                            ? 'text-slate-400'
                            : accuracyPct >= 80
                              ? 'text-emerald-400'
                              : accuracyPct >= 50
                                ? 'text-amber-300'
                                : 'text-rose-400'
                        }
                      >
                        {accuracyPct === null ? '--%' : `${accuracyPct}%`}
                      </span>
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleStopAndGrade}
                  className="flex h-11 shrink-0 items-center gap-2 rounded-xl bg-rose-600 px-4 text-sm font-semibold text-white active:bg-rose-700"
                >
                  <StopIcon size={16} />
                  {t('Stop and grade')}
                </button>
              </div>
            </div>
          )}

          {/* Scoring progress dialog while worker grades the finished take */}
          {gradingRecId && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
              <div className="w-full max-w-xs space-y-3 rounded-2xl border border-slate-700 bg-slate-900 p-5 text-center shadow-2xl">
                {job?.status === 'error' ? (
                  <>
                    <p className="text-sm text-rose-300">{t(job.error)}</p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => retryScore(activeTrack)}
                        className="h-10 flex-1 rounded-xl bg-slate-700 text-sm font-semibold text-white"
                      >
                        {t('Retry')}
                      </button>
                      <button
                        type="button"
                        onClick={handleExit}
                        className="h-10 flex-1 rounded-xl border border-slate-700 text-sm text-slate-300"
                      >
                        {t('Close')}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-medium text-slate-200">{t('Grading your take')}</p>
                    <div className="h-2 w-full overflow-hidden rounded bg-slate-800">
                      <div
                        className="h-full bg-cyan-400 transition-all"
                        style={{ width: `${Math.round((job?.status === 'running' ? job.progress : 0) * 100)}%` }}
                      />
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </>,
        document.body,
      )}
    </>
  );
}
