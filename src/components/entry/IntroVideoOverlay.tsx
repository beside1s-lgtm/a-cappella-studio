import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { PauseIcon, PlayIcon } from '../icons';

const INTRO_DISABLED_KEY = 'acs.introVideoDisabled.v1';

/** Returns true when the user has permanently turned off the first-visit intro video. */
export function isIntroVideoDisabled(): boolean {
  try {
    return localStorage.getItem(INTRO_DISABLED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Permanently suppresses automatic playback of the intro video on future visits. */
export function disableIntroVideoPermanently(): void {
  try {
    localStorage.setItem(INTRO_DISABLED_KEY, '1');
  } catch {
    // Private browsing or blocked storage: ignore silently.
  }
}

/** Re-enables automatic intro video playback on the next visit. */
export function enableIntroVideo(): void {
  try {
    localStorage.removeItem(INTRO_DISABLED_KEY);
  } catch {
    // Ignore storage errors.
  }
}

function VolumeIcon({ muted }: { muted: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" />
      {muted ? (
        <>
          <line x1="23" y1="9" x2="17" y2="15" />
          <line x1="17" y1="9" x2="23" y2="15" />
        </>
      ) : (
        <>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </>
      )}
    </svg>
  );
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `0:${String(s).padStart(2, '0')}`;
}

export function IntroVideoOverlay({
  initialMuted = true,
  autoOpen = true,
  onClose,
}: {
  initialMuted?: boolean;
  autoOpen?: boolean;
  onClose: (permanentlyDisabled: boolean) => void;
}) {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(initialMuted);
  const [playing, setPlaying] = useState(true);
  const [needsPlay, setNeedsPlay] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentSec, setCurrentSec] = useState(0);
  const [durationSec, setDurationSec] = useState(10);

  const closeAndDisable = useCallback(() => {
    disableIntroVideoPermanently();
    onClose(true);
  }, [onClose]);

  const closeFromPlayback = useCallback(() => {
    if (autoOpen) {
      closeAndDisable();
    } else {
      onClose(false);
    }
  }, [autoOpen, closeAndDisable, onClose]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = muted;
  }, [muted]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = initialMuted;
    const attempt = v.play();
    if (attempt) {
      attempt.catch(() => {
        // Fallback if browser blocks unmuted autoplay: retry muted, else show play button.
        if (!v.muted) {
          v.muted = true;
          setMuted(true);
          v.play().catch(() => {
            setPlaying(false);
            setNeedsPlay(true);
          });
        } else {
          setPlaying(false);
          setNeedsPlay(true);
        }
      });
    }
  }, [initialMuted]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFromPlayback();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeFromPlayback]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().then(() => {
        setPlaying(true);
        setNeedsPlay(false);
      });
    } else {
      v.pause();
      setPlaying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('School Score Studio Intro')}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0F172A]/95 px-3 py-4 backdrop-blur-sm sm:px-6"
      style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))', paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
    >
      <div className="flex w-full max-w-4xl flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" className="h-7 w-7 rounded-lg" draggable={false} />
            <span className="text-sm font-semibold text-slate-100">School Score Studio</span>
            <span className="rounded-full border border-sky-400/30 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
              {t('Intro video')}
            </span>
          </div>
          <button
            type="button"
            onClick={closeFromPlayback}
            className="whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-500 hover:bg-slate-700"
          >
            {t('Skip')}
          </button>
        </div>

        <div className="relative aspect-video max-h-[calc(100dvh-11rem)] w-full overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-950 shadow-2xl">
          <video
            ref={videoRef}
            src={`${import.meta.env.BASE_URL}promo/school-score-studio-promo.mp4`}
            autoPlay
            muted={muted}
            playsInline
            preload="auto"
            onClick={togglePlay}
            onPlay={() => {
              setPlaying(true);
              setNeedsPlay(false);
            }}
            onPause={() => setPlaying(false)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDurationSec(d);
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : durationSec;
              setCurrentSec(v.currentTime);
              setProgress(Math.min(100, (v.currentTime / d) * 100));
            }}
            onEnded={closeFromPlayback}
            onError={() => onClose(false)}
            className="h-full w-full cursor-pointer object-contain"
          />

          {needsPlay && (
            <button
              type="button"
              onClick={togglePlay}
              aria-label={t('Play')}
              className="absolute inset-0 flex items-center justify-center bg-slate-950/60 transition-colors hover:bg-slate-950/40"
            >
              <span className="flex items-center gap-2 rounded-full bg-sky-500 px-5 py-3 text-sm font-semibold text-white shadow-lg">
                <PlayIcon size={18} />
                {t('Play')}
              </span>
            </button>
          )}

          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-slate-800/80">
            <div className="h-full bg-sky-400 transition-[width] duration-150" style={{ width: `${progress}%` }} />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              {playing ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
              {playing ? t('Pause') : t('Play')}
            </button>
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                muted
                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25'
                  : 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
              }`}
            >
              <VolumeIcon muted={muted} />
              {muted ? t('Sound on') : t('Sound off')}
            </button>
            <span className="text-xs tabular-nums text-slate-400">
              {formatSec(currentSec)} / {formatSec(durationSec)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={closeAndDisable}
              className="whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white"
            >
              {t('Do not show again')}
            </button>
            <button
              type="button"
              onClick={closeFromPlayback}
              className="whitespace-nowrap rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-500"
            >
              {t('Get started')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
