import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { engine } from '../../audio/engine';
import type { PlaybackMode } from '../../types/playback';
import { openProjectFile } from '../../store/fileActions';
import { useT } from '../../i18n';
import { TeamButtons } from '../team/TeamButtons';
import { TeamName } from '../team/TeamName';
import { ScoreView } from '../score/ScoreView';
import { SamulScoreView } from '../samulnori/SamulScoreView';
import { COLUMN_TOP_PAD, TRACK_HEIGHT } from '../score/layout';
import { jumpToCursorBar, Segmented, startPlayback, togglePause } from '../layout/TransportControls';
import { FolderIcon, MetronomeIcon, PauseIcon, PlayIcon, StopIcon, WarningIcon } from '../icons';
import { canFullscreen, enterLandscapeFullscreen, isFullscreen, isStandalone } from '../../mobile/playerMode';
import { PartTest, useLocalTests } from '../member/PartTest';


const MODES: { id: PlaybackMode; label: string; title: string }[] = [
  { id: 'all', label: 'All', title: 'All voices (per-voice Solo / Mute apply)' },
  { id: 'solo', label: 'Solo', title: 'Only the selected voice' },
  { id: 'practice', label: 'Practice', title: 'Everything except the selected voice' },
];

const keep = (e: React.MouseEvent) => e.preventDefault();
const btn =
  'flex h-9 w-8 shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-200 active:bg-slate-700 disabled:opacity-35';

export function useMedia(query: string): boolean {
  const [hit, setHit] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setHit(mq.matches);
    mq.addEventListener('change', on);
    on();
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return hit;
}

function useFullscreen(): boolean {
  const [fs, setFs] = useState(isFullscreen);
  useEffect(() => {
    const on = () => setFs(isFullscreen());
    document.addEventListener('fullscreenchange', on);
    document.addEventListener('webkitfullscreenchange', on);
    return () => {
      document.removeEventListener('fullscreenchange', on);
      document.removeEventListener('webkitfullscreenchange', on);
    };
  }, []);
  return fs;
}

function FullscreenIcon({ exit }: { exit?: boolean }) {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
      {exit ? (
        <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
      ) : (
        <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
      )}
    </svg>
  );
}

function PlayerBar() {
  const t = useT();
  const { title, tracks, activeTrackId, startBar, tempo, bars } = useEditor(
    useShallow((s) => ({
      title: s.project.title,
      bars: s.project.measureCount,
      tracks: s.project.tracks,
      activeTrackId: s.activeTrackId,
      startBar: s.cursor.measureIndex + 1,
      tempo: s.project.tempo,
    })),
  );
  const { transport, mode, metronome, paused } = useMixer(
    useShallow((s) => ({ transport: s.transport, mode: s.mode, metronome: s.metronome, paused: s.pausedSec !== null })),
  );
  const m = useMixer.getState();
  const fs = useFullscreen();
  const stopped = transport === 'stopped';

  return (
    <header
      className="flex h-12 shrink-0 items-center gap-1.5 overflow-x-auto whitespace-nowrap border-b border-slate-800 bg-[#0F172A] px-2"
      style={{ paddingLeft: 'max(0.5rem, env(safe-area-inset-left))', paddingRight: 'max(0.5rem, env(safe-area-inset-right))' }}
    >
      <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="SSS" className="h-7 w-7 shrink-0 rounded-md" draggable={false} />
      <TeamName className="max-w-[7rem]" />
      <span className="hidden min-w-0 max-w-[9rem] shrink truncate text-sm font-medium text-slate-100 min-[820px]:block" title={title}>
        {title}
      </span>
      <button type="button" onMouseDown={keep} onClick={openProjectFile} className={btn} aria-label={t('Open')} title={t('Open')}>
        <FolderIcon size={16} />
      </button>
      <TeamButtons btnClass={btn} labelClass="hidden" compact />
      <div className="mx-0.5 h-6 w-px shrink-0 bg-slate-700" />
      <button
        type="button"
        onMouseDown={keep}
        onClick={startPlayback}
        disabled={!stopped}
        className={`${btn} ${transport === 'playing' ? 'border-emerald-500 text-emerald-400' : ''}`}
        aria-label={t('Play')}
      >
        <PlayIcon size={16} />
      </button>
      <button
        type="button"
        onMouseDown={keep}
        onClick={togglePause}
        disabled={transport === 'saving' || transport === 'starting'}
        className={`${btn} ${paused ? 'border-amber-500 text-amber-300' : ''}`}
        aria-label={paused ? t('Continue') : t('Pause')}
        aria-pressed={paused}
      >
        {paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
      </button>
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => engine.halt()}
        disabled={stopped && !paused}
        className={btn}
        aria-label={t('Stop')}
      >
        <StopIcon size={16} />
      </button>
      <StartBar bar={startBar} bars={bars} />
      <div className="mx-0.5 h-6 w-px shrink-0 bg-slate-700" />
      <Segmented label={t('Playback mode')} value={mode} options={MODES} onChange={(v) => m.setMode(v)} />
      <select
        value={activeTrackId}
        onChange={(e) => useEditor.getState().setActiveTrack(e.target.value)}
        aria-label={t('Voice')}
        className="h-9 max-w-[7.5rem] shrink-0 rounded-md border border-slate-700 bg-slate-900 px-1.5 text-sm text-slate-100"
      >
        {tracks.map((tr) => (
          <option key={tr.id} value={tr.id}>
            {tr.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => m.toggleMetronome()}
        aria-pressed={metronome}
        className={`${btn} ${metronome ? 'border-blue-500 text-blue-300' : 'text-slate-400'}`}
        aria-label={t('Metronome')}
      >
        <MetronomeIcon size={16} />
      </button>
      <span className="shrink-0 px-0.5 text-xs text-slate-400">♩={tempo}</span>
      <PlayerTest />
      {canFullscreen() && (
        <button
          type="button"
          onMouseDown={keep}
          onClick={() => (fs ? void document.exitFullscreen?.() : void enterLandscapeFullscreen())}
          className={`${btn} ml-auto ${fs ? 'text-slate-400' : 'border-blue-500 text-blue-300'}`}
          aria-label={fs ? t('Exit full screen') : t('Full screen')}
        >
          <FullscreenIcon exit={fs} />
        </button>
      )}
    </header>
  );
}

/** Test on the phone screen (leader or solo): the score stays on this device. */
function PlayerTest() {
  const { projectId, tracks, activeTrackId } = useEditor(
    useShallow((s) => ({ projectId: s.project.id, tracks: s.project.tracks, activeTrackId: s.activeTrackId })),
  );
  const parts = useMemo(() => tracks.map((tr) => ({ trackId: tr.id, name: tr.name })), [tracks]);
  const [records, add] = useLocalTests(projectId);
  const onTrack = useCallback((id: string) => useEditor.getState().setActiveTrack(id), []);
  if (!parts.length) return null;
  return <PartTest parts={parts} track={activeTrackId} onTrack={onTrack} records={records} onResult={add} buttonClass="h-9 px-2.5 text-sm" />;
}

/** Bar playback starts from: tap a bar in the score, or step here. */
export function StartBar({ bar, bars }: { bar: number; bars: number }) {
  const t = useT();
  const go = (n: number) => {
    const s = useEditor.getState();
    s.setCursor(s.activeTrackId, Math.max(0, Math.min(bars - 1, n - 1)), 0);
    jumpToCursorBar();
  };
  const step = 'flex h-9 w-6 shrink-0 items-center justify-center text-base text-slate-300 active:bg-slate-700 disabled:opacity-30';
  return (
    <div
      className="flex h-9 shrink-0 items-center overflow-hidden rounded-md border border-slate-700 bg-slate-900"
      title={t('Tap a bar to start playing there')}
    >
      <button type="button" onMouseDown={keep} onClick={() => go(bar - 1)} disabled={bar <= 1} className={step} aria-label={t('Previous bar')}>
        {'\u2039'}
      </button>
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => go(1)}
        className="h-9 shrink-0 px-1 text-xs text-slate-200 active:bg-slate-700"
        title={t('Back to bar 1')}
      >
        {t('From bar {n}', { n: bar })}
      </button>
      <button type="button" onMouseDown={keep} onClick={() => go(bar + 1)} disabled={bar >= bars} className={step} aria-label={t('Next bar')}>
        {'\u203A'}
      </button>
    </div>
  );
}

/** Staff score sized so all voices fit the phone's height when they can; in Solo mode only the selected part. */
export function FittedScore({ onlyTrackId }: { onlyTrackId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const all = useEditor((s) => s.project.tracks.length);
  const voices = onlyTrackId ? 1 : all;
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  // 48px is the score's own top and bottom padding.
  const fit = height > 0 ? (height - 48) / (COLUMN_TOP_PAD + voices * TRACK_HEIGHT) : 0.7;
  const scale = Math.round(Math.max(0.5, Math.min(onlyTrackId ? 1.1 : 0.9, fit)) * 20) / 20;
  return (
    <div ref={ref} className="h-full">
      {height > 0 && <ScoreView scale={scale} onlyTrackId={onlyTrackId} />}
    </div>
  );
}

export function StatusToast() {
  const { status, tone } = useEditor(useShallow((s) => ({ status: s.status, tone: s.statusTone })));
  if (!status) return null;
  return (
    <div
      role="status"
      onClick={() => useEditor.getState().setStatus(null)}
      className={`fixed bottom-3 left-1/2 z-40 flex max-w-[90vw] -translate-x-1/2 items-center gap-1.5 rounded-md border bg-slate-900/95 px-3 py-2 text-xs shadow-lg ${
        tone === 'warning' ? 'border-red-500/60 text-red-200' : 'border-slate-600 text-emerald-200'
      }`}
    >
      {tone === 'warning' && <WarningIcon size={13} />}
      <span className="truncate">{status}</span>
    </div>
  );
}

/**
 * Covers the screen until the phone is used as asked: a start tap that goes
 * full screen and turns sideways, and a notice whenever it is held upright.
 */
function OrientationGate() {
  const t = useT();
  const portrait = useMedia('(orientation: portrait)');
  // Ask for full screen once at start (it needs a tap); installed apps already have the whole screen.
  const [started, setStarted] = useState(() => isStandalone() || !canFullscreen());
  const start = () => {
    setStarted(true);
    void enterLandscapeFullscreen();
  };
  if (started && !portrait) return null;
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-[#0F172A] p-6 text-center text-slate-200">
      <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" className="h-14 w-14 rounded-xl" draggable={false} />
      <div className="text-base font-semibold">School Score Studio</div>
      {portrait && (
        <svg width={56} height={56} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="text-blue-300" aria-hidden="true">
          <rect x="7" y="3" width="10" height="18" rx="2" />
          <path d="M3 14a9 9 0 0 0 6 6M21 10a9 9 0 0 0-6-6" strokeLinecap="round" />
        </svg>
      )}
      <p className="max-w-xs text-sm text-slate-300">
        {portrait ? t('Turn your phone sideways to see the score.') : t('On a phone you can play scores and test your singing. Edit them on a computer.')}
      </p>
      {canFullscreen() && (
        <button
          type="button"
          onClick={start}
          className="rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold text-white active:bg-blue-700"
        >
          {t('Full screen, sideways')}
        </button>
      )}
      {portrait && !canFullscreen() && (
        <p className="max-w-xs text-xs text-slate-500">{t('Tip: Add to Home Screen to hide the browser bars.')}</p>
      )}
    </div>
  );
}

/** Phone screen: score playback only (no editing). */
export function PlayerApp() {
  const samul = useEditor((s) => s.project.mode === 'samulnori');
  // Solo mode: show only the part being played.
  const soloId = useEditor((s) => s.activeTrackId);
  const solo = useMixer((s) => s.mode === 'solo');
  const onlyTrackId = solo ? soloId : undefined;
  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0F172A]">
      <PlayerBar />
      <div className="min-h-0 flex-1" style={{ paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }}>
        {samul ? <SamulScoreView onlyTrackId={onlyTrackId} /> : <FittedScore onlyTrackId={onlyTrackId} />}
      </div>
      <StatusToast />
      <OrientationGate />
    </div>
  );
}
