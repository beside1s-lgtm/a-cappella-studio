import { memo, useState } from 'react';
import { useEditor, countOutOfRange } from '../../store/projectStore';
import type { ClefType, VoiceTrack } from '../../types/score';
import { CLEF_OPTIONS, midiToName } from '../../lib/music';
import { ADDABLE_PRESETS, ORCHESTRA_ORDER, SAMUL_PARTS, VOICE_PRESETS } from '../../lib/factory';
import { isSamulPreset } from '../../samulnori/strokes';
import { GuideSoundPanel, VoiceInstrument, VoiceMixer } from './VoiceMixer';
import { ChevronDownIcon, ChevronUpIcon, GripIcon, PlusIcon, TrashIcon, WarningIcon } from '../icons';
import { useT } from '../../i18n';

const MIDI_OPTIONS = Array.from({ length: 96 - 28 + 1 }, (_, i) => 28 + i);

const selectCls =
  'h-7 rounded border border-slate-700 bg-slate-900 px-1 text-xs text-slate-200 outline-none focus:border-blue-500';

const iconBtn =
  'flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-700 hover:text-slate-100 disabled:opacity-30 disabled:hover:bg-transparent';

interface CardProps {
  track: VoiceTrack;
  index: number;
  total: number;
  active: boolean;
  dragOver: boolean;
  onDragStart: (id: string) => void;
  onDragOverCard: (index: number) => void;
  onDrop: (index: number) => void;
}

const TrackCard = memo(function TrackCard({
  track,
  index,
  total,
  active,
  dragOver,
  onDragStart,
  onDragOverCard,
  onDrop,
}: CardProps) {
  const a = useEditor.getState();
  const t = useT();
  const warnings = countOutOfRange(track);
  const range = track.range;

  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        onDragStart(track.id);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        onDragOverCard(index);
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDrop(index);
      }}
      onClick={() => a.setActiveTrack(track.id)}
      className={`group rounded-lg border p-2 transition-colors ${
        active ? 'border-blue-500 bg-slate-800' : 'border-slate-700/70 bg-slate-800/40 hover:bg-slate-800/70'
      } ${dragOver ? 'ring-2 ring-blue-400/60' : ''}`}
    >
      <div className="flex items-center gap-1">
        <span className="cursor-grab text-slate-500" title={t('Drag to reorder')}>
          <GripIcon size={14} />
        </span>
        <input
          value={track.name}
          onChange={(e) => a.renameTrack(track.id, e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onFocus={() => a.setActiveTrack(track.id)}
          aria-label={t('Voice name')}
          className="min-w-0 flex-1 rounded bg-transparent px-1 text-sm font-medium text-slate-100 outline-none focus:bg-slate-900"
        />
        {warnings > 0 && (
          <span
            className="flex items-center gap-1 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-300"
            title={t('{n} note(s) outside the recommended range', { n: warnings })}
          >
            <WarningIcon size={11} />
            {warnings}
          </span>
        )}
        <button
          type="button"
          className={iconBtn}
          disabled={index === 0}
          onClick={(e) => {
            e.stopPropagation();
            a.moveTrack(track.id, -1);
          }}
          aria-label={t('Move voice up')}
        >
          <ChevronUpIcon size={14} />
        </button>
        <button
          type="button"
          className={iconBtn}
          disabled={index === total - 1}
          onClick={(e) => {
            e.stopPropagation();
            a.moveTrack(track.id, 1);
          }}
          aria-label={t('Move voice down')}
        >
          <ChevronDownIcon size={14} />
        </button>
        <button
          type="button"
          className={`${iconBtn} hover:text-red-300`}
          disabled={total <= 1}
          onClick={(e) => {
            e.stopPropagation();
            if (window.confirm(t('Remove voice "{name}"? Its notes will be deleted.', { name: track.name }))) a.removeTrack(track.id);
          }}
          aria-label={t('Remove voice')}
        >
          <TrashIcon size={13} />
        </button>
      </div>

      <VoiceMixer trackId={track.id} />

      {active && isSamulPreset(track.preset) && (
        <p className="mt-2 pl-5 text-[11px] text-slate-500">{t('Built-in samulnori sound')}</p>
      )}
      {active && !isSamulPreset(track.preset) && (
      <div className="mt-2 grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1.5 pl-5" onClick={(e) => e.stopPropagation()}>
        <span className="text-[11px] text-slate-500">{t('Clef')}</span>
        <select
          value={track.clef}
          onChange={(e) => a.setTrackClef(track.id, e.target.value as ClefType)}
          className={selectCls}
        >
          {CLEF_OPTIONS.map((c) => (
            <option key={c.value} value={c.value}>
              {t(c.label)}
            </option>
          ))}
        </select>

        <span className="text-[11px] text-slate-500">{t('Range')}</span>
        <div className="flex items-center gap-1">
          {range ? (
            <>
              <select
                value={range.low}
                onChange={(e) =>
                  a.setTrackRange(track.id, { low: Number(e.target.value), high: Math.max(Number(e.target.value), range.high) })
                }
                className={selectCls}
                aria-label={t('Lowest recommended note')}
              >
                {MIDI_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {midiToName(m)}
                  </option>
                ))}
              </select>
              <span className="text-xs text-slate-500">{t('to')}</span>
              <select
                value={range.high}
                onChange={(e) =>
                  a.setTrackRange(track.id, { low: Math.min(Number(e.target.value), range.low), high: Number(e.target.value) })
                }
                className={selectCls}
                aria-label={t('Highest recommended note')}
              >
                {MIDI_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {midiToName(m)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="ml-auto text-[10px] text-slate-500 hover:text-slate-300"
                onClick={() => a.setTrackRange(track.id, null)}
              >
                {t('Off')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="text-xs text-blue-400 hover:text-blue-300"
              onClick={() => a.setTrackRange(track.id, { low: 55, high: 77 })}
            >
              {t('Set range')}
            </button>
          )}
        </div>

        <span className="text-[11px] text-slate-500">{t('Sound')}</span>
        <VoiceInstrument track={track} />
      </div>
      )}
    </li>
  );
});

function AddVoicePanel() {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const a = useEditor.getState();
  const t = useT();
  const orchestra = useEditor((s) => s.project.mode === 'orchestra');
  const samul = useEditor((s) => s.project.mode === 'samulnori');
  const addLabel = orchestra || samul ? t('Add part') : t('Add voice');
  const presets = samul ? SAMUL_PARTS : orchestra ? ORCHESTRA_ORDER : ADDABLE_PRESETS;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-600 text-sm text-slate-300 hover:border-blue-500 hover:text-blue-300"
      >
        <PlusIcon size={14} /> {addLabel}
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-2">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">{addLabel}</span>
        <button type="button" onClick={() => setOpen(false)} className="text-xs text-slate-500 hover:text-slate-300">
          {t('Close')}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-1">
        {presets.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => a.addPresetTrack(p)}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-left text-xs text-slate-200 hover:border-blue-500"
          >
            {t(VOICE_PRESETS[p].name)}
          </button>
        ))}
      </div>
      {!samul && <form
        className="mt-2 flex gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          a.addCustomTrack(custom);
          setCustom('');
        }}
      >
        <input
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          placeholder={orchestra ? t('Other instrument name') : t('Custom voice name')}
          className="h-7 min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 text-xs text-slate-100 outline-none focus:border-blue-500"
        />
        <button type="submit" className="h-7 rounded bg-blue-600 px-2 text-xs font-medium text-white hover:bg-blue-500">
          {t('Add')}
        </button>
      </form>}
    </div>
  );
}

export const VoiceSidebar = memo(function VoiceSidebar() {
  const tracks = useEditor((s) => s.project.tracks);
  const activeTrackId = useEditor((s) => s.activeTrackId);
  const orchestra = useEditor((s) => s.project.mode !== undefined && s.project.mode !== 'acappella');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const t = useT();

  const onDrop = (index: number) => {
    if (dragId) useEditor.getState().reorderTrack(dragId, index);
    setDragId(null);
    setOverIndex(null);
  };

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-slate-800 bg-[#0F172A]">
      <div className="flex h-10 items-center justify-between border-b border-slate-800 px-3">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">{orchestra ? t('Instrument parts') : t('Voices')}</span>
        <span className="text-xs text-slate-500">{tracks.length}</span>
      </div>
      <ul className="flex-1 space-y-2 overflow-y-auto p-2" onDragEnd={() => setOverIndex(null)}>
        {tracks.map((tr, i) => (
          <TrackCard
            key={tr.id}
            track={tr}
            index={i}
            total={tracks.length}
            active={tr.id === activeTrackId}
            dragOver={overIndex === i && dragId !== null && dragId !== tr.id}
            onDragStart={setDragId}
            onDragOverCard={setOverIndex}
            onDrop={onDrop}
          />
        ))}
      </ul>
      <div className="space-y-2 border-t border-slate-800 p-2">
        <GuideSoundPanel />
        <AddVoicePanel />
      </div>
    </aside>
  );
});
