import { memo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { DURATION_LABEL, DURATION_ORDER, eventTicks, pitchToName } from '../../lib/music';
import type { Alter } from '../../types/score';
import { KeyboardIcon, WarningIcon } from '../icons';
import { useT } from '../../i18n';
import { DynamicsMenu } from './DynamicsMenu';
import { DirectionsMenu } from './DirectionsMenu';
import { RepeatMenu } from './RepeatMenu';

const btn =
  'flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors';
const off = 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500';
const on = 'border-blue-500 bg-blue-600/20 text-blue-200';

/** Prevent toolbar clicks from stealing focus so keyboard entry keeps working. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-400">{children}</kbd>;
}

export const InputToolbar = memo(function InputToolbar() {
  const st = useEditor(
    useShallow((s) => {
      const track = s.project.tracks.find((t) => t.id === s.activeTrackId);
      const measure = track?.measures[s.cursor.measureIndex];
      const current = measure?.events[s.cursor.index - 1];
      let beatTicks = 0;
      if (measure) for (let i = 0; i < s.cursor.index; i++) beatTicks += eventTicks(measure.events[i]);
      return {
        trackName: track?.name ?? '',
        measureIndex: s.cursor.measureIndex,
        beat: beatTicks / 96 / (4 / s.project.timeSignature.beatValue) + 1,
        capacityBeats: s.project.timeSignature.beats,
        inputDuration: s.inputDuration,
        restMode: s.restMode,
        cursorPitch: pitchToName(s.cursorPitch),
        currentAlter: current?.kind === 'note' ? current.pitch?.alter ?? null : null,
        currentDots: current?.dots ?? 0,
        currentTie: !!current?.tieToNext,
        hasCurrent: !!current,
        hasSelection: !!s.selection,
        status: s.status,
        statusTone: s.statusTone,
      };
    }),
  );
  const a = useEditor.getState();
  const t = useT();
  const orchestra = useEditor((s) => s.project.mode === 'orchestra');

  const acc = (alter: Alter, label: string, key: string) => (
    <button
      type="button"
      onMouseDown={keepFocus}
      onClick={() => a.setAccidental(alter)}
      className={`${btn} ${st.currentAlter === alter && alter !== 0 ? on : off}`}
      title={`${t(label)} (${key})`}
    >
      {t(label)} <Kbd>{key.split(' ')[0]}</Kbd>
    </button>
  );

  return (
    <footer className="flex h-12 shrink-0 items-center gap-3 overflow-x-auto border-t border-slate-800 bg-[#1E293B] px-3">
      <div className="flex items-center gap-1" role="group" aria-label={t('Duration')}>
        {DURATION_ORDER.map((d, i) => (
          <button
            key={d}
            type="button"
            onMouseDown={keepFocus}
            onClick={() => (st.hasCurrent ? a.changeCurrentDuration(d) : a.setInputDuration(d))}
            className={`${btn} ${st.inputDuration === d ? on : off}`}
            title={t('{len} note (key {n})', { len: DURATION_LABEL[d], n: i + 1 })}
          >
            {DURATION_LABEL[d]}
            <Kbd>{i + 1}</Kbd>
          </button>
        ))}
      </div>

      <div className="h-6 w-px bg-slate-700" />

      <button
        type="button"
        onMouseDown={keepFocus}
        onClick={() => a.toggleRestMode()}
        className={`${btn} ${st.restMode ? on : off}`}
        title={t('Rest mode (R)')}
      >
        {t('Rest')} <Kbd>R</Kbd>
      </button>

      <div className="flex items-center gap-1" role="group" aria-label={t('Accidentals')}>
        {acc(1, 'Sharp', '+ / #')}
        {acc(-1, 'Flat', '- / b')}
        {acc(0, 'Natural', '= / n')}
      </div>

      <button
        type="button"
        onMouseDown={keepFocus}
        onClick={() => a.cycleDot()}
        className={`${btn} ${st.currentDots ? on : off}`}
        title={t('Dot (.)')}
      >
        {t('Dot')}
        {st.currentDots === 2 ? ' x2' : ''} <Kbd>.</Kbd>
      </button>
      <button
        type="button"
        onMouseDown={keepFocus}
        onClick={() => a.toggleTie()}
        className={`${btn} ${st.currentTie ? on : off}`}
        title={t('Tie to next note, or tie the notes selected by dragging (T)')}
      >
        {t('Tie')} <Kbd>T</Kbd>
      </button>
      <button
        type="button"
        onMouseDown={keepFocus}
        onClick={() => a.toggleSlur()}
        className={`${btn} ${st.hasSelection ? on : off}`}
        title={t('Slur the notes selected by dragging; press again to remove it (S)')}
      >
        {t('Slur')} <Kbd>S</Kbd>
      </button>
      <button
        type="button"
        onMouseDown={keepFocus}
        onClick={() => a.copySelection()}
        className={`${btn} ${st.hasSelection ? on : off}`}
        title={t('Copy the notes selected by dragging (Ctrl+C)')}
      >
        {t('Copy')} <Kbd>Ctrl+C</Kbd>
      </button>
      <button
        type="button"
        onMouseDown={keepFocus}
        onClick={() => a.pasteClipboard()}
        className={`${btn} ${off}`}
        title={t('Paste the copied notes at the cursor (Ctrl+V)')}
      >
        {t('Paste')} <Kbd>Ctrl+V</Kbd>
      </button>
      {/* Lyrics stay available in ensemble mode through the L key, for text cues. */}
      {!orchestra && <button
        type="button"
        onMouseDown={keepFocus}
        onClick={() => a.beginLyric()}
        className={`${btn} ${off}`}
        title={t('Edit lyric (L)')}
      >
        {t('Lyric')} <Kbd>L</Kbd>
      </button>}

      <DynamicsMenu />
      <RepeatMenu />
      <DirectionsMenu />

      <div className="ml-auto flex min-w-0 items-center gap-3 text-xs">
        <MixerMessage />
        {st.status && (
          <span
            className={`flex min-w-0 items-center gap-1 truncate ${
              st.statusTone === 'warning' ? 'text-red-300' : 'text-emerald-300'
            }`}
            title={st.status}
          >
            {st.statusTone === 'warning' && <WarningIcon size={13} />}
            <span className="truncate">{st.status}</span>
          </span>
        )}
        <span className="whitespace-nowrap text-slate-400">
          <span className="text-slate-200">{st.trackName}</span>
          {'  '}
          {t('Bar {bar} / Beat {beat} of {beats}', { bar: st.measureIndex + 1, beat: Number(st.beat.toFixed(2)), beats: st.capacityBeats })}
          {'  '}
          {t('Pitch')} <span className="font-mono text-slate-200">{st.restMode ? t('Rest') : st.cursorPitch}</span>
        </span>
        <span className="text-slate-500" title={t('Keyboard input active')}>
          <KeyboardIcon size={16} />
        </span>
      </div>
    </footer>
  );
});

/** Audio / recording errors (permissions, unsupported formats, bad SoundFont). */
export function MixerMessage() {
  const message = useMixer((s) => s.message);
  const t = useT();
  if (!message) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 text-red-300" title={message}>
      <WarningIcon size={13} />
      <span className="truncate">{message}</span>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => useMixer.getState().setMessage(null)}
        className="ml-1 text-slate-400 hover:text-slate-200"
      >
        {t('Dismiss')}
      </button>
    </span>
  );
}
