import { memo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useMixer } from '../../store/mixerStore';
import { useEditor } from '../../store/projectStore';
import { engine } from '../../audio/engine';
import type { PlaybackMode, RecordingKind } from '../../types/playback';
import { MetronomeIcon, PauseIcon, PlayIcon, RecordIcon, StopIcon } from '../icons';
import { useT } from '../../i18n';

const MODES: { id: PlaybackMode; label: string; title: string }[] = [
  { id: 'all', label: 'All', title: 'All voices (per-voice Solo / Mute apply)' },
  { id: 'solo', label: 'Solo', title: 'Only the selected voice' },
  { id: 'practice', label: 'Practice', title: 'Everything except the selected voice' },
];

const KINDS: { id: RecordingKind; label: string }[] = [
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Video' },
];

const STATUS: Record<string, string> = {
  starting: 'Starting',
  countIn: 'Count-in',
  recording: 'Recording',
  saving: 'Saving take',
};

const keep = (e: React.MouseEvent) => e.preventDefault();

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: T;
  options: { id: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  label: string;
}) {
  const t = useT();
  return (
    <div role="radiogroup" aria-label={label} className="flex h-8 shrink-0 rounded-md border border-slate-700 bg-slate-900 p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          disabled={disabled}
          title={o.title ? t(o.title) : undefined}
          onMouseDown={keep}
          onClick={() => onChange(o.id)}
          className={`hdr-seg-btn whitespace-nowrap rounded text-xs transition-colors disabled:opacity-40 ${
            value === o.id ? 'bg-slate-700 font-semibold text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          {t(o.label)}
        </button>
      ))}
    </div>
  );
}

export function startPlayback() {
  const ed = useEditor.getState();
  void engine.play(ed.cursor.measureIndex);
}

export function startRecording() {
  const ed = useEditor.getState();
  void engine.record(ed.activeTrackId, ed.cursor.measureIndex);
}

/** Space: pause while playing, continue from the paused point otherwise. */
export function togglePause() {
  const transport = useMixer.getState().transport;
  if (transport === 'stopped') void engine.resume(useEditor.getState().cursor.measureIndex);
  else if (transport !== 'saving') engine.pause();
}

/** Enter: play again from the cursor bar, whatever the transport is doing. */
export function restartPlayback() {
  const transport = useMixer.getState().transport;
  if (transport === 'saving' || transport === 'starting') return;
  if (transport !== 'stopped') engine.halt();
  if (useMixer.getState().transport === 'stopped') startPlayback();
}

/**
 * Phone screen: a bar was tapped. While playing, play on from that bar; while paused,
 * drop the paused point so the next Play starts at that bar.
 */
export function jumpToCursorBar() {
  const s = useMixer.getState();
  if (s.transport === 'playing') restartPlayback();
  else if (s.transport === 'stopped' && s.pausedSec !== null) engine.halt();
}

/** Header transport. Subscribes only to transport-level mixer state. */
export const TransportControls = memo(function TransportControls() {
  const { transport, mode, metronome, recordKind, paused } = useMixer(
    useShallow((s) => ({
      transport: s.transport,
      mode: s.mode,
      metronome: s.metronome,
      recordKind: s.recordKind,
      paused: s.pausedSec !== null,
    })),
  );
  const m = useMixer.getState();
  const t = useT();
  const stopped = transport === 'stopped';
  const recordingLike = transport === 'countIn' || transport === 'recording';
  const btn =
    'flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 bg-slate-900 transition-colors disabled:opacity-35';

  return (
    <div className="hdr-fill flex flex-wrap items-center gap-1.5">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onMouseDown={keep}
          onClick={startPlayback}
          disabled={!stopped}
          className={`${btn} ${transport === 'playing' ? 'border-emerald-500 text-emerald-400' : 'text-slate-200 hover:bg-slate-800'}`}
          title={t('Play from the cursor bar (Enter)')}
          aria-label={t('Play')}
        >
          <PlayIcon size={14} />
        </button>
        <button
          type="button"
          onMouseDown={keep}
          onClick={togglePause}
          disabled={transport === 'saving' || transport === 'starting' || transport === 'countIn' || transport === 'recording'}
          className={`${btn} ${paused ? 'border-amber-500 text-amber-300' : 'text-slate-200'} hover:bg-slate-800`}
          title={paused ? t('Continue from the paused point (Space)') : t('Pause / continue (Space)')}
          aria-label={paused ? t('Continue') : t('Pause')}
          aria-pressed={paused}
        >
          {paused ? <PlayIcon size={14} /> : <PauseIcon size={14} />}
        </button>
        <button
          type="button"
          onMouseDown={keep}
          onClick={() => engine.halt()}
          disabled={(stopped && !paused) || transport === 'saving'}
          className={`${btn} text-slate-200 hover:bg-slate-800`}
          title={t('Stop')}
          aria-label={t('Stop')}
        >
          <StopIcon size={14} />
        </button>
        <button
          type="button"
          onMouseDown={keep}
          onClick={startRecording}
          disabled={!stopped}
          className={`${btn} ${recordingLike ? 'border-red-500 bg-red-500/20 text-red-400' : 'text-red-400 hover:bg-slate-800'}`}
          title={t('Record the selected voice from the cursor bar, with a one-bar count-in')}
          aria-label={t('Record')}
        >
          <RecordIcon size={14} className={transport === 'recording' ? 'animate-pulse' : undefined} />
        </button>
      </div>

      <Segmented label={t('Playback mode')} value={mode} options={MODES} onChange={(v) => m.setMode(v)} />

      <button
        type="button"
        onMouseDown={keep}
        onClick={() => m.toggleMetronome()}
        aria-pressed={metronome}
        className={`${btn} ${metronome ? 'border-blue-500 text-blue-300' : 'text-slate-400 hover:bg-slate-800'}`}
        title={t('Metronome during playback and recording (count-in always clicks)')}
        aria-label={t('Metronome')}
      >
        <MetronomeIcon size={14} />
      </button>

      {/* The take type cannot change mid-take, so its slot shows the transport status instead. */}
      {stopped || transport === 'playing' ? (
        <Segmented
          label={t('Take type')}
          value={recordKind}
          options={KINDS.map((k) => ({ ...k, title: k.id === 'audio' ? 'Record audio takes' : 'Record video takes' }))}
          onChange={(v) => m.setRecordKind(v)}
          disabled={!stopped}
        />
      ) : (
        <span
          className={`flex h-8 w-[104px] shrink-0 items-center whitespace-nowrap justify-center rounded-md border text-xs font-medium ${
            recordingLike ? 'border-red-500/60 text-red-400' : 'border-slate-700 text-slate-400'
          }`}
        >
          {t(STATUS[transport] ?? '')}
        </span>
      )}
    </div>
  );
});
