import { memo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { correctionOf, useTools } from '../../store/toolsStore';
import { levelGainDb } from '../../types/dsp';
import { retryCorrection } from '../../dsp/takeProcessor';
import { btnCls, Note, Progress, Section } from './ui';
import { ScoringTool } from './ScoringTool';
import { useT } from '../../i18n';

const fmtDb = (v: number) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1)}` : '-inf');

/**
 * Take correction. Everything here is derived from the original take, which
 * is kept untouched: switching a voice back to Original, or moving a slider,
 * re-renders from the original.
 */
export function CorrectionTool() {
  const level = useTools((s) => s.level);
  const setLevel = useTools.getState().setLevel;
  const tracks = useEditor((s) => s.project.tracks);
  const recordings = useMixer((s) => s.recordings);
  const withTakes = tracks.filter((tr) => recordings[tr.id]);
  const t = useT();

  return (
    <div className="space-y-3">
      <ScoringTool />
      <Section title="Level matching">
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={level.autoLevel} onChange={(e) => setLevel({ autoLevel: e.target.checked })} />
          {t('Match every take to a target loudness')}
        </label>
        <div className="flex items-center gap-2">
          <span className="w-20 text-[11px] text-slate-500">{t('Target')}</span>
          <input
            type="range"
            min={-24}
            max={-10}
            step={1}
            value={level.targetDbfs}
            disabled={!level.autoLevel}
            onChange={(e) => setLevel({ targetDbfs: Number(e.target.value) })}
            className="h-1 flex-1 accent-blue-500"
            aria-label={t('Target level in dBFS')}
          />
          <span className="w-16 text-right font-mono text-[11px] text-slate-300">{level.targetDbfs} dBFS</span>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={level.limiter} onChange={(e) => setLevel({ limiter: e.target.checked })} />
          {t('Output limiter (prevents clipping)')}
        </label>
        <Note>{t('Loudness is measured on the sung parts only (pauses are ignored). Gain is limited to 18 dB either way.')}</Note>
      </Section>

      <Section title="Pitch and timing">
        {withTakes.length ? (
          <ul className="space-y-2">
            {withTakes.map((tr) => (
              <TakeRow key={tr.id} trackId={tr.id} name={tr.name} />
            ))}
          </ul>
        ) : (
          <Note>{t('No takes yet. Record a voice, then its correction controls appear here.')}</Note>
        )}
        <Note>
          {t(
            "Correction follows each voice's own score notes. The original recording is kept, so Original or 0% always restores it.",
          )}
        </Note>
      </Section>
    </div>
  );
}

const TakeRow = memo(function TakeRow({ trackId, name }: { trackId: string; name: string }) {
  const { settings, job, lv, level } = useTools(
    useShallow((s) => ({
      settings: correctionOf(s, trackId),
      job: s.jobs[trackId],
      lv: s.levels[trackId],
      level: s.level,
    })),
  );
  const recId = useMixer((s) => s.recordings[trackId]?.id);
  const t = useT();
  const set = (patch: Parameters<ReturnType<typeof useTools.getState>['setCorrection']>[1]) =>
    useTools.getState().setCorrection(trackId, patch);
  const measured = lv && lv.recordingId === recId ? lv : null;

  return (
    <li className="space-y-1.5 rounded border border-slate-700/70 bg-slate-900/60 p-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-100">{name}</span>
        <div role="radiogroup" aria-label={t('{name} correction', { name })} className="flex h-6 rounded border border-slate-700 bg-slate-900 p-px">
          {[
            { on: false, label: 'Original' },
            { on: true, label: 'Corrected' },
          ].map((o) => (
            <button
              key={o.label}
              type="button"
              role="radio"
              aria-checked={settings.enabled === o.on}
              onClick={() => set({ enabled: o.on })}
              className={`rounded-sm px-1.5 text-[10px] font-semibold ${
                settings.enabled === o.on ? 'bg-slate-700 text-white' : 'text-slate-400'
              }`}
            >
              {t(o.label)}
            </button>
          ))}
        </div>
      </div>
      <div className="text-[11px] text-slate-400">
        {measured ? (
          <>
            {t('Level {rms} dBFS, peak {peak}', { rms: fmtDb(measured.activeRmsDb), peak: fmtDb(measured.peakDb) })}
            {level.autoLevel && (
              <span className="text-slate-200">{t(', gain {db} dB', { db: fmtDb(levelGainDb(measured, level.targetDbfs)) })}</span>
            )}
          </>
        ) : (
          t('Measuring level')
        )}
      </div>
      <Strength label="Pitch" value={settings.pitchStrength} disabled={!settings.enabled} onChange={(v) => set({ pitchStrength: v })} />
      <Strength label="Timing" value={settings.timingStrength} disabled={!settings.enabled} onChange={(v) => set({ timingStrength: v })} />
      {settings.enabled && job?.status === 'running' && <Progress value={job.progress} label="Correcting" tone="emerald" />}
      {settings.enabled && job?.status === 'done' && job.stats && (
        <Note tone="ok">
          {t('{p} of {n} notes retuned (average error {c} cents), {o} onsets moved (average {ms} ms).', {
            p: job.stats.pitchCorrected,
            n: job.stats.notes,
            c: job.stats.meanPitchErrorCents,
            o: job.stats.timingCorrected,
            ms: job.stats.meanTimingErrorMs,
          })}
        </Note>
      )}
      {settings.enabled && job?.status === 'error' && (
        <div className="flex items-center gap-2">
          <Note tone="error">{t(job.error ?? '')}</Note>
          <button type="button" className={btnCls} onClick={() => retryCorrection(trackId)}>
            {t('Retry')}
          </button>
        </div>
      )}
    </li>
  );
});

function Strength({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onChange: (v: number) => void;
}) {
  const t = useT();
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 text-[11px] text-slate-500">{t(label)}</span>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={Math.round(value * 100)}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value) / 100)}
        onDoubleClick={() => onChange(0.3)}
        className="h-1 flex-1 accent-emerald-500 disabled:opacity-40"
        aria-label={t('{label} correction strength', { label: t(label) })}
        title={t('Double-click for the default (30%)')}
      />
      <span className="w-10 text-right font-mono text-[11px] text-slate-300">{Math.round(value * 100)}%</span>
    </div>
  );
}
