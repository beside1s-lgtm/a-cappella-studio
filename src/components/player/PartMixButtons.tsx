import { useShallow } from 'zustand/react/shallow';
import { mixOf, useMixer } from '../../store/mixerStore';
import { useEditor } from '../../store/projectStore';
import { useT } from '../../i18n';

/** Width the S / M pair takes beside a part name on the phone screen. */
export const MIX_BUTTONS_W = 50;

/**
 * Phone screen: Solo / Mute for one part, shown beside its name in the score's
 * pinned left column. Stops the tap from reaching the score underneath.
 */
export function PartMixButtons({ trackId, name }: { trackId: string; name: string }) {
  const t = useT();
  const { solo, muted } = useMixer(useShallow((s) => ({ solo: mixOf(s, trackId).solo, muted: mixOf(s, trackId).muted })));
  const m = useMixer.getState();
  const cls = (on: boolean, onCls: string) =>
    `flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded text-[11px] font-bold ${
      on ? onCls : 'border border-slate-300 bg-white text-slate-500'
    }`;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <span className="flex shrink-0 gap-1" onMouseDown={stop} onPointerDown={stop}>
      <button
        type="button"
        onClick={() => m.toggleSolo(trackId)}
        aria-pressed={solo}
        aria-label={`${name} ${t('Solo')}`}
        className={cls(solo, 'bg-amber-400 text-slate-900')}
      >
        S
      </button>
      <button
        type="button"
        onClick={() => m.toggleMute(trackId)}
        aria-pressed={muted}
        aria-label={`${name} ${t('Mute')}`}
        className={cls(muted, 'bg-red-500 text-white')}
      >
        M
      </button>
    </span>
  );
}

/** Whether a part is silenced by its own Solo / Mute buttons (dims its name). */
export function usePartSilenced(trackId: string, trackIds: string[]): boolean {
  return useMixer((s) => {
    const mix = mixOf(s, trackId);
    const anySolo = trackIds.some((id) => mixOf(s, id).solo);
    return mix.muted || (anySolo && !mix.solo);
  });
}

/** Phone screen: part name plus its Solo / Mute buttons, for the pinned left column. */
export function PlayerPartLabel({
  trackId,
  name,
  active,
  trackIds,
  className = '',
}: {
  trackId: string;
  name: string;
  active: boolean;
  trackIds: string[];
  className?: string;
}) {
  const silenced = usePartSilenced(trackId, trackIds);
  return (
    <span className={`flex w-full min-w-0 items-center justify-end gap-1 ${className}`}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          useEditor.getState().setActiveTrack(trackId);
        }}
        aria-pressed={active}
        className={`min-w-0 flex-1 truncate text-right transition-colors active:opacity-70 ${
          active ? 'font-bold text-blue-600' : silenced ? 'text-slate-300' : 'text-slate-600 hover:text-slate-900'
        }`}
        title={name}
      >
        {name}
      </button>
      <PartMixButtons trackId={trackId} name={name} />
    </span>
  );
}
