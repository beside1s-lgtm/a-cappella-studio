import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import { jumpToCursorBar, startPlayback, togglePause } from '../layout/TransportControls';
import { FolderIcon, MetronomeIcon, PauseIcon, PlayIcon, StopIcon, WarningIcon } from '../icons';
import { canFullscreen, enterLandscapeFullscreen, isStandalone } from '../../mobile/playerMode';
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

function TempoControl({ tempo }: { tempo: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(String(tempo));
  const [pos, setPos] = useState<{ top: number; right: number }>({ top: 52, right: 8 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) setDraft(String(tempo));
  }, [tempo, open]);

  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(id);
  }, [open]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      setPos({
        top: r.bottom + 6,
        right: Math.max(8, window.innerWidth - r.right),
      });
    }
    setDraft(String(tempo));
    setOpen(true);
  };

  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && n > 0) useEditor.getState().setTempo(Math.round(n));
    else setDraft(String(tempo));
    setOpen(false);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onMouseDown={keep}
        onClick={toggle}
        aria-expanded={open}
        aria-label={t('Tempo in BPM')}
        title={t('Tempo')}
        className={`flex h-9 shrink-0 items-center rounded-md border px-1.5 text-xs tabular-nums transition-colors ${
          open ? 'border-blue-500 bg-slate-800 text-white' : 'border-transparent text-slate-300 hover:border-slate-700 active:bg-slate-800'
        }`}
      >
        ♩={tempo}
      </button>
      {open &&
        createPortal(
          <>
            <div className="fixed inset-0 z-40" onClick={commit} aria-hidden="true" />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                commit();
              }}
              style={{ top: pos.top, right: pos.right }}
              className="fixed z-50 flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 p-2 shadow-xl"
            >
              <span className="text-xs font-medium text-slate-400">♩=</span>
              <input
                ref={inputRef}
                type="text"
                inputMode="numeric"
                maxLength={3}
                value={draft}
                onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setDraft(String(tempo));
                    setOpen(false);
                  }
                }}
                aria-label={t('Tempo in BPM')}
                className="h-9 w-16 rounded-md border border-slate-600 bg-slate-950 px-2 text-center text-sm font-semibold text-white outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                className="h-9 rounded-md bg-blue-600 px-2.5 text-xs font-semibold text-white active:bg-blue-700"
              >
                {t('OK')}
              </button>
            </form>
          </>,
          document.body,
        )}
    </>
  );
}

function PlayerBar() {
  const t = useT();
  const { title, tempo, bars } = useEditor(
    useShallow((s) => ({
      title: s.project.title,
      bars: s.project.measureCount,
      tempo: s.project.tempo,
    })),
  );
  const { transport, mode, metronome, paused } = useMixer(
    useShallow((s) => ({ transport: s.transport, mode: s.mode, metronome: s.metronome, paused: s.pausedSec !== null })),
  );
  const m = useMixer.getState();
  const stopped = transport === 'stopped';

  return (
    <header
      className="flex h-12 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-slate-800 bg-[#0F172A] px-2"
      style={{ paddingLeft: 'max(0.5rem, env(safe-area-inset-left))', paddingRight: 'max(0.5rem, env(safe-area-inset-right))' }}
    >
      <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="SSS" className="h-7 w-7 shrink-0 rounded-md" draggable={false} />
      <TeamName className="max-w-[9rem]" />
      <span className="min-w-0 max-w-[9rem] shrink truncate text-sm font-medium text-slate-100" title={title}>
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
      <PlayerTest />
      <StartBar bar={1} bars={bars} />
      <div className="mx-0.5 h-6 w-px shrink-0 bg-slate-700" />
      <div className="relative flex h-9 shrink-0 items-center gap-0.5 rounded-md border border-slate-700 bg-slate-900 px-2 text-xs font-medium text-slate-100">
        <span className="pointer-events-none select-none">{t(MODES.find((o) => o.id === mode)?.label ?? 'All')}</span>
        <span className="pointer-events-none select-none text-[10px] text-slate-400" aria-hidden="true">
          ▾
        </span>
        <select
          value={mode}
          onChange={(e) => m.setMode(e.target.value as PlaybackMode)}
          aria-label={t('Playback mode')}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        >
          {MODES.map((o) => (
            <option key={o.id} value={o.id}>
              {t(o.label)}
            </option>
          ))}
        </select>
      </div>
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
      <TempoControl tempo={tempo} />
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
  return <PartTest parts={parts} track={activeTrackId} onTrack={onTrack} records={records} onResult={add} compact buttonClass="h-9 w-9" />;
}

/** Section & loop range selector ("구간"): start bar, end bar, and repeat count. */
export function StartBar({ bar: _bar, bars }: { bar: number; bars?: number }) {
  const t = useT();
  const totalBars = useEditor((s) => bars ?? s.project.measureCount);
  const { loopStartBar, loopEndBar, loopRepeatCount } = useMixer(
    useShallow((s) => ({
      loopStartBar: s.loopStartBar,
      loopEndBar: s.loopEndBar,
      loopRepeatCount: s.loopRepeatCount,
    })),
  );
  const [open, setOpen] = useState(false);
  const [startDraft, setStartDraft] = useState('');
  const [endDraft, setEndDraft] = useState('');
  const [repeatDraft, setRepeatDraft] = useState(1);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 52, left: 8 });
  const btnRef = useRef<HTMLButtonElement>(null);

  const active = loopStartBar !== null || loopEndBar !== null || loopRepeatCount !== 1;

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      setPos({
        top: r.bottom + 6,
        left: Math.max(8, Math.min(window.innerWidth - 268, r.left)),
      });
    }
    setStartDraft(loopStartBar !== null ? String(loopStartBar) : '');
    setEndDraft(loopEndBar !== null ? String(loopEndBar) : '');
    setRepeatDraft(loopRepeatCount);
    setOpen(true);
  };

  const applyRange = (sVal: number | null, eVal: number | null, rep: number) => {
    let start = sVal !== null ? Math.max(1, Math.min(totalBars, sVal)) : null;
    let end = eVal !== null ? Math.max(1, Math.min(totalBars, eVal)) : null;
    if (start !== null && end !== null && start > end) end = start;
    useMixer.getState().setLoopRange(start, end, rep);
    const ed = useEditor.getState();
    ed.setCursor(ed.activeTrackId, (start ?? 1) - 1, 0);
    jumpToCursorBar();
    setOpen(false);
  };

  const commit = () => {
    const sNum = startDraft.trim() ? Number(startDraft) : null;
    const eNum = endDraft.trim() ? Number(endDraft) : null;
    applyRange(
      sNum !== null && Number.isFinite(sNum) ? Math.round(sNum) : null,
      eNum !== null && Number.isFinite(eNum) ? Math.round(eNum) : null,
      repeatDraft,
    );
  };

  const summary = `${loopStartBar ?? 1}~${loopEndBar ?? totalBars} (${loopRepeatCount === 0 ? '∞' : `${loopRepeatCount}`})`;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onMouseDown={keep}
        onClick={toggle}
        aria-expanded={open}
        aria-label={t('Loop section')}
        title={`${t('Loop section')}: ${summary}`}
        className={`flex h-9 shrink-0 items-center gap-0.5 rounded-md border px-2 text-xs font-medium transition-colors ${
          active || open
            ? 'border-blue-500 bg-slate-800 text-blue-300'
            : 'border-slate-700 bg-slate-900 text-slate-200 active:bg-slate-700'
        }`}
      >
        <span>{t('Section')}</span>
        <span className="text-[10px] text-slate-400" aria-hidden="true">
          ▾
        </span>
      </button>
      {open &&
        createPortal(
          <>
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                commit();
              }}
              style={{ top: pos.top, left: pos.left }}
              className="fixed z-50 w-64 space-y-2.5 rounded-lg border border-slate-700 bg-slate-900 p-3 text-xs text-slate-200 shadow-xl"
            >
              <div className="flex items-center justify-between gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={3}
                  value={startDraft}
                  onChange={(e) => setStartDraft(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder={t('Start')}
                  aria-label={t('Start')}
                  className="h-9 min-w-0 flex-1 rounded-md border border-slate-600 bg-slate-950 px-2 text-center text-sm text-white outline-none placeholder:text-slate-500 focus:border-blue-500"
                />
                <span className="text-slate-400">~</span>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={3}
                  value={endDraft}
                  onChange={(e) => setEndDraft(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder={t('End')}
                  aria-label={t('End')}
                  className="h-9 min-w-0 flex-1 rounded-md border border-slate-600 bg-slate-950 px-2 text-center text-sm text-white outline-none placeholder:text-slate-500 focus:border-blue-500"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>{t('Repeat')}</span>
                  <span className="font-mono text-slate-300">{repeatDraft === 0 ? '∞' : `${repeatDraft}`}</span>
                </div>
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 5, 0].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setRepeatDraft(n)}
                      className={`h-8 flex-1 rounded-md border text-xs font-medium ${
                        repeatDraft === n
                          ? 'border-blue-500 bg-blue-600/30 text-white'
                          : 'border-slate-700 bg-slate-950 text-slate-300 active:bg-slate-800'
                      }`}
                    >
                      {n === 0 ? '∞' : `${n}`}
                    </button>
                  ))}
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={2}
                    value={repeatDraft === 0 ? '' : String(repeatDraft)}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/[^0-9]/g, '');
                      if (!raw) setRepeatDraft(1);
                      else setRepeatDraft(Math.max(1, Math.min(99, Number(raw))));
                    }}
                    placeholder="N"
                    aria-label={t('Repeat')}
                    className="h-8 w-10 rounded-md border border-slate-600 bg-slate-950 px-1 text-center text-xs text-white outline-none focus:border-blue-500"
                  />
                </div>
              </div>
              <div className="flex gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => applyRange(null, null, 1)}
                  className="h-9 flex-1 rounded-md border border-slate-700 text-xs font-medium text-slate-300 active:bg-slate-800"
                >
                  {t('Reset')}
                </button>
                <button
                  type="submit"
                  className="h-9 flex-1 rounded-md bg-blue-600 text-xs font-semibold text-white active:bg-blue-700"
                >
                  {t('Apply')}
                </button>
              </div>
            </form>
          </>,
          document.body,
        )}
    </>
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
