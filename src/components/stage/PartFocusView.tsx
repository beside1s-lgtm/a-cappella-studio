import { useT } from '../../i18n';
import { useShallow } from 'zustand/react/shallow';
import { countOutOfRange, rangeLabel, useEditor } from '../../store/projectStore';
import { ScoreView } from '../score/ScoreView';
import { CLEF_OPTIONS } from '../../lib/music';

/** Large single-voice view of the selected voice; uses the same renderer and input. */
export function PartFocusView() {
  const tt = useT();
  const { tracks, activeTrackId } = useEditor(
    useShallow((s) => ({ tracks: s.project.tracks, activeTrackId: s.activeTrackId })),
  );
  const track = tracks.find((t) => t.id === activeTrackId);
  if (!track) return null;
  const warnings = countOutOfRange(track);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-slate-200 bg-[#FAF9F6] px-4 text-slate-700">
        <select
          value={track.id}
          onChange={(e) => useEditor.getState().setActiveTrack(e.target.value)}
          aria-label={tt('Voice to focus')}
          className="h-8 rounded-md border border-slate-300 bg-white px-2 text-sm font-semibold text-slate-900 outline-none focus:border-blue-500"
        >
          {tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <span className="text-xs text-slate-500">
          {tt(CLEF_OPTIONS.find((c) => c.value === track.clef)?.label ?? '')}
        </span>
        <span className="text-xs text-slate-500">
          {tt('Range {range}', { range: track.range ? rangeLabel(track.range) : tt('not set') })}
        </span>
        {warnings > 0 && (
          <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
            {tt('{n} note(s) out of range', { n: warnings })}
          </span>
        )}
        <span className="ml-auto text-xs text-slate-400">{tt('Alt+Up / Alt+Down to switch voice')}</span>
      </div>
      <div className="min-h-0 flex-1">
        <ScoreView onlyTrackId={track.id} scale={1.3} />
      </div>
    </div>
  );
}
