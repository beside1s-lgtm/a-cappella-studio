import { memo, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { mixOf, takesOf, useMixer } from '../../store/mixerStore';
import { MAX_TAKES_PER_VOICE, SYNC_OFFSET_LIMIT_MS, type VoiceRecording } from '../../types/playback';
import { BUILTIN_SOUNDFONT_NAME, engine } from '../../audio/engine';
import { TrashIcon } from '../icons';
import { useT } from '../../i18n';
import { useEditor } from '../../store/projectStore';
import { AUTO_INSTRUMENT, COMMON_INSTRUMENTS, commonInstrumentName, instrumentOf } from '../../lib/instruments';
import { presetForProgram } from '../../audio/soundfont';
import type { VoiceTrack } from '../../types/score';

const keep = (e: React.MouseEvent) => e.preventDefault();

function formatSec(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Per-voice mixer strip. Subscribes only to this voice's mix and take, so
 * dragging a slider re-renders one strip, not the sidebar or the score.
 */
export const VoiceMixer = memo(function VoiceMixer({ trackId }: { trackId: string }) {
  const { mix, rec, others, recordingThis } = useMixer(
    useShallow((s) => ({
      mix: mixOf(s, trackId),
      rec: s.recordings[trackId],
      others: s.otherTakes[trackId],
      recordingThis: s.recordingTrackId === trackId,
    })),
  );
  const m = useMixer.getState();
  const t = useT();
  const toggle = (on: boolean, onCls: string) =>
    `h-6 w-6 rounded text-[11px] font-bold transition-colors ${on ? onCls : 'bg-slate-900 text-slate-400 hover:text-slate-200'}`;

  return (
    <div className="mt-2 space-y-1.5 pl-5" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onMouseDown={keep}
          onClick={() => m.toggleSolo(trackId)}
          aria-pressed={mix.solo}
          title={t('Solo')}
          className={toggle(mix.solo, 'bg-amber-400 text-slate-900')}
        >
          S
        </button>
        <button
          type="button"
          onMouseDown={keep}
          onClick={() => m.toggleMute(trackId)}
          aria-pressed={mix.muted}
          title={t('Mute')}
          className={toggle(mix.muted, 'bg-red-500 text-white')}
        >
          M
        </button>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(mix.volume * 100)}
          onChange={(e) => m.setVolume(trackId, Number(e.target.value) / 100)}
          aria-label={t('Volume')}
          title={t('Volume {n}%', { n: Math.round(mix.volume * 100) })}
          className="h-1 min-w-0 flex-1 cursor-pointer accent-blue-500"
        />
        <div className="flex h-6 rounded border border-slate-700 bg-slate-900 p-px" role="radiogroup" aria-label={t('Playback source')}>
          {(['midi', 'recording'] as const).map((src) => (
            <button
              key={src}
              type="button"
              role="radio"
              aria-checked={mix.source === src}
              disabled={src === 'recording' && !rec}
              onMouseDown={keep}
              onClick={() => m.setSource(trackId, src)}
              title={src === 'midi' ? t('Play the MIDI guide') : rec ? t('Play my take') : t('No take recorded yet')}
              className={`rounded-sm px-1.5 text-[10px] font-semibold disabled:opacity-30 ${
                mix.source === src ? 'bg-slate-700 text-white' : 'text-slate-400'
              }`}
            >
              {src === 'midi' ? 'MIDI' : 'TAKE'}
            </button>
          ))}
        </div>
      </div>

      {recordingThis && <div className="text-[11px] font-semibold text-red-400">{t('Recording this voice')}</div>}

      {rec && !recordingThis && (
        <div className="rounded border border-slate-700/70 bg-slate-900/60 px-2 py-1.5">
          <div className="flex items-center justify-between gap-1.5 text-[11px] text-slate-400">
            {others?.length ? (
              <TakePicker trackId={trackId} rec={rec} others={others} />
            ) : (
              <span>
                {t(rec.kind === 'video' ? 'Video take, {len}' : 'Audio take, {len}', { len: formatSec(rec.durationSec) })}
              </span>
            )}
            <button
              type="button"
              onMouseDown={keep}
              onClick={() => {
                if (window.confirm(t('Delete this take?'))) m.removeRecording(trackId);
              }}
              className="text-slate-500 hover:text-red-300"
              title={t('Delete take')}
              aria-label={t('Delete take')}
            >
              <TrashIcon size={12} />
            </button>
          </div>
          <OffsetSlider trackId={trackId} value={rec.offsetMs} />
        </div>
      )}
    </div>
  );
});

function clock(ms: number) {
  const d = new Date(ms);
  return `${d.getHours()}:${d.getMinutes().toString().padStart(2, '0')}`;
}

/**
 * Chooses which kept take of the voice plays. Changing it during playback
 * switches at once, so takes can be compared while the song runs.
 */
export function TakePicker({
  trackId,
  rec,
  others,
  className = 'h-6 min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1 text-[11px] text-slate-200',
}: {
  trackId: string;
  rec: VoiceRecording;
  others: VoiceRecording[];
  className?: string;
}) {
  const t = useT();
  const takes = takesOf({ recordings: { [trackId]: rec }, otherTakes: { [trackId]: others } }, trackId);
  const nameOf = (r: VoiceRecording, n: number) =>
    t('{name} ({time}, {len})', {
      name: r.label ?? t('Take {n}', { n }),
      time: clock(r.createdAt),
      len: formatSec(r.durationSec),
    });
  return (
    <select
      value={rec.id}
      onChange={(e) => useMixer.getState().chooseTake(trackId, e.target.value)}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label={t('Take to play')}
      title={t('Takes of this voice are kept (up to {max}). Choose one to play; the oldest is removed beyond that.', { max: MAX_TAKES_PER_VOICE })}
      className={className}
    >
      {takes.map(({ rec: r }, k) => (
        <option key={r.id} value={r.id}>
          {nameOf(r, k + 1)}
        </option>
      ))}
    </select>
  );
}

/**
 * Sync offset. Commits are debounced so dragging during playback restarts the
 * take a few times per second at most rather than on every pixel.
 */
function OffsetSlider({ trackId, value }: { trackId: string; value: number }) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const commit = (v: number) => {
    setDraft(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => useMixer.getState().setOffset(trackId, v), 120);
  };
  return (
    <div className="mt-1 flex items-center gap-1.5">
      <span className="text-[10px] text-slate-500">{t('Sync')}</span>
      <input
        type="range"
        min={-SYNC_OFFSET_LIMIT_MS}
        max={SYNC_OFFSET_LIMIT_MS}
        step={5}
        value={draft}
        onChange={(e) => commit(Number(e.target.value))}
        onDoubleClick={() => commit(0)}
        aria-label={t('Sync offset in milliseconds')}
        title={t('Positive plays the take later. Double-click to reset.')}
        className="h-1 min-w-0 flex-1 cursor-pointer accent-emerald-500"
      />
      <span className="w-14 text-right font-mono text-[10px] text-slate-300">
        {draft > 0 ? '+' : ''}
        {draft} ms
      </span>
    </div>
  );
}

const pickCls = 'h-6 min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1 text-xs text-slate-200';

/**
 * Instrument list: "automatic" (shown with what it resolves to), the common
 * instruments, and any other General MIDI number (typed).
 */
function InstrumentPicker({
  value,
  autoProgram,
  onChange,
  label,
  allowMixed = false,
}: {
  value: number | 'auto' | 'mixed';
  autoProgram: number | null;
  onChange: (v: number | null) => void;
  label: string;
  allowMixed?: boolean;
}) {
  const t = useT();
  const isOther = typeof value === 'number' && !commonInstrumentName(value);
  const [typing, setTyping] = useState(false);
  const nameOf = (p: number) => (commonInstrumentName(p) ? t(commonInstrumentName(p)!) : t('Instrument {n}', { n: p + 1 }));
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <select
        value={typing || isOther ? 'other' : String(value)}
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'other') return setTyping(true);
          setTyping(false);
          if (v === 'mixed') return;
          onChange(v === 'auto' ? null : Number(v));
        }}
        aria-label={t(label)}
        className={pickCls}
      >
        {allowMixed && value === 'mixed' && <option value="mixed">{t('Different per voice')}</option>}
        <option value="auto">
          {autoProgram === null ? t('Automatic per voice') : t('Automatic ({name})', { name: nameOf(autoProgram) })}
        </option>
        {COMMON_INSTRUMENTS.map((i) => (
          <option key={i.program} value={i.program}>
            {t(i.name)}
          </option>
        ))}
        <option value="other">{isOther ? nameOf(value as number) : t('Other number...')}</option>
      </select>
      {(typing || isOther) && (
        <input
          type="number"
          min={1}
          max={128}
          defaultValue={typeof value === 'number' ? value + 1 : ''}
          onBlur={(e) => {
            const n = Math.round(Number(e.target.value));
            if (n >= 1 && n <= 128) onChange(n - 1);
            setTyping(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            e.stopPropagation();
          }}
          aria-label={t('General MIDI instrument number (1-128)')}
          title={t('General MIDI instrument number (1-128)')}
          className="h-6 w-14 rounded border border-slate-700 bg-slate-900 px-1 text-xs text-slate-200"
        />
      )}
    </div>
  );
}

/** Guide sound of one voice (MIDI playback). Percussion voices always use the drum sounds. */
export function VoiceInstrument({ track }: { track: VoiceTrack }) {
  const t = useT();
  const guide = useMixer((s) => s.guide);
  if (track.clef === 'percussion') return <span className="text-xs text-slate-500">{t('Drum sounds')}</span>;
  const program = instrumentOf(track);
  const missing =
    guide.kind === 'soundfont' && presetForProgram(guide.presets, program, -1) < 0
      ? guide.presets.find((p) => p.index === guide.presetIndex)?.name
      : null;
  return (
    <div className="min-w-0">
      <InstrumentPicker
        value={track.instrument ?? 'auto'}
        autoProgram={AUTO_INSTRUMENT[track.preset] ?? 52}
        onChange={(v) => useEditor.getState().setTrackInstrument(track.id, v)}
        label="Guide sound"
      />
      {missing && <p className="mt-0.5 text-[10px] text-amber-300/80">{t('Not in this SoundFont: plays {name} instead', { name: missing })}</p>}
    </div>
  );
}

/** Guide sound selection: built-in synth or a user SoundFont (.sf2 / .sf3). */
export function GuideSoundPanel() {
  const { guide, loading, transport } = useMixer(
    useShallow((s) => ({ guide: s.guide, loading: s.guideLoading, transport: s.transport })),
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const t = useT();
  const busy = loading || transport !== 'stopped';
  const pitched = useEditor(useShallow((s) => s.project.tracks.filter((tr) => tr.clef !== 'percussion').map((tr) => tr.instrument ?? -1)));
  const allValue: number | 'auto' | 'mixed' = pitched.every((p) => p === pitched[0])
    ? pitched[0] === undefined || pitched[0] === -1
      ? 'auto'
      : pitched[0]
    : 'mixed';
  return (
    <div className="rounded-lg border border-slate-700/70 bg-slate-800/40 p-2">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t('MIDI guide sound')}</span>
        {loading && <span className="text-[11px] text-slate-500">{t('Loading')}</span>}
      </div>
      <div className="flex items-center gap-1">
        {guide.kind === 'soundfont' ? (
          <select
            value={guide.presetIndex}
            disabled={busy}
            onChange={(e) => void engine.setPreset(Number(e.target.value))}
            aria-label={t('SoundFont preset')}
            className="h-7 min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1 text-xs text-slate-200"
            title={`${guide.name} - ${t('Used for voices whose instrument this SoundFont does not have')}`}
          >
            {guide.presets.map((p) => (
              <option key={p.index} value={p.index}>
                {p.bank}:{p.program} {p.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="flex-1 text-xs text-slate-300">{t('Built-in synth')}</span>
        )}
        {(guide.kind === 'synth' || guide.name !== BUILTIN_SOUNDFONT_NAME) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void engine.loadBuiltInSoundFont()}
            className="h-7 rounded border border-slate-700 bg-slate-900 px-2 text-xs text-slate-200 hover:border-blue-500 disabled:opacity-40"
            title={t('Real instrument sounds (GeneralUser GS, about 31 MB, downloaded once)')}
          >
            {t('Default sounds')}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className="h-7 rounded border border-slate-700 bg-slate-900 px-2 text-xs text-slate-200 hover:border-blue-500 disabled:opacity-40"
          title={t('Load a SoundFont (.sf2 or .sf3)')}
        >
          {guide.kind === 'soundfont' ? t('Change') : t('Load SF2/SF3')}
        </button>
        {guide.kind === 'soundfont' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => engine.useBuiltInSynth()}
            className="h-7 rounded px-1.5 text-xs text-slate-400 hover:text-slate-200 disabled:opacity-40"
            title={t('Back to the built-in synth')}
          >
            {t('Synth')}
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept=".sf2,.sf3"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void engine.loadSoundFont(f);
          }}
        />
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <span className="text-[11px] text-slate-500">{t('All voices')}</span>
        <InstrumentPicker
          value={allValue}
          autoProgram={null}
          onChange={(v) => useEditor.getState().setAllInstruments(v)}
          label="Guide sound for all voices"
          allowMixed
        />
      </div>
    </div>
  );
}
