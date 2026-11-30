import { memo } from 'react';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { useTools } from '../../store/toolsStore';
import { retryScore } from '../../dsp/takeProcessor';
import type { TakeScore } from '../../types/dsp';
import { btnCls, Note, Progress, Section } from './ui';
import { useT } from '../../i18n';

/** Grade colours shared by the panel, the badge and the staff tint. */
export function gradeTone(v01: number): 'good' | 'fair' | 'poor' {
  return v01 >= 0.85 ? 'good' : v01 >= 0.6 ? 'fair' : 'poor';
}
const TEXT = { good: 'text-emerald-300', fair: 'text-amber-300', poor: 'text-red-300' } as const;
const BAR = { good: 'bg-emerald-500', fair: 'bg-amber-500', poor: 'bg-red-500' } as const;

const pct = (v: number) => `${Math.round(v)}%`;

/**
 * Take grading: every recorded voice is compared with its own score notes,
 * from the bar where the take began to the end of the song.
 */
export function ScoringTool() {
  const tracks = useEditor((s) => s.project.tracks);
  const recordings = useMixer((s) => s.recordings);
  const show = useTools((s) => s.showScoreOnStaff);
  const withTakes = tracks.filter((tr) => recordings[tr.id]);
  const t = useT();

  return (
    <Section title="Scoring">
      {withTakes.length ? (
        <ul className="space-y-2">
          {withTakes.map((tr) => (
            <ScoreRow key={tr.id} trackId={tr.id} name={tr.name} />
          ))}
        </ul>
      ) : (
        <Note>{t('No takes yet. Record a voice and it is graded against the score here.')}</Note>
      )}
      <label className="flex items-center gap-2 text-xs text-slate-300">
        <input type="checkbox" checked={show} onChange={(e) => useTools.getState().setShowScoreOnStaff(e.target.checked)} />
        {t('Colour each bar of the score by its grade')}
      </label>
      <Note>
        {t(
          'Pitch counts as correct within 50 cents of the written note (an octave up or down also counts); onsets within 80 ms. Use headphones so the guide does not leak into the microphone.',
        )}
      </Note>
    </Section>
  );
}

const ScoreRow = memo(function ScoreRow({ trackId, name }: { trackId: string; name: string }) {
  const job = useTools((s) => s.scores[trackId]);
  const t = useT();
  return (
    <li className="space-y-1.5 rounded border border-slate-700/70 bg-slate-900/60 p-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-100">{name}</span>
        {job?.status === 'done' && (
          <span className={`font-mono text-sm font-bold ${TEXT[gradeTone(job.result.totalPct / 100)]}`}>{pct(job.result.totalPct)}</span>
        )}
      </div>
      {(!job || job.status === 'running') && <Progress value={job?.status === 'running' ? job.progress : 0} label="Scoring" />}
      {job?.status === 'done' && <Breakdown score={job.result} />}
      {job?.status === 'error' && (
        <div className="flex items-center gap-2">
          <Note tone="error">{t(job.error)}</Note>
          <button type="button" className={btnCls} onClick={() => retryScore(trackId)}>
            {t('Retry')}
          </button>
        </div>
      )}
    </li>
  );
});

function Breakdown({ score }: { score: TakeScore }) {
  const t = useT();
  const weak = Object.entries(score.measures)
    .filter(([, v]) => v < 0.6)
    .map(([m]) => Number(m) + 1)
    .sort((a, b) => a - b);
  const missed = score.notes.filter((n) => (n.pitch ?? n.timing) === 0).length;
  return (
    <div className="space-y-1">
      {score.pitchPct !== null && <Meter label="Pitch" value={score.pitchPct} />}
      <Meter label="Timing" value={score.timingPct} />
      <Note>
        {t('{n} notes graded', { n: score.notes.length })}
        {missed > 0 && t(', {m} not sung or far off', { m: missed })}
      </Note>
      {weak.length > 0 && (
        <Note>{t('Bars to practise: {bars}', { bars: weak.slice(0, 12).join(', ') + (weak.length > 12 ? ' …' : '') })}</Note>
      )}
    </div>
  );
}

function Meter({ label, value }: { label: string; value: number }) {
  const t = useT();
  const tone = gradeTone(value / 100);
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 text-[11px] text-slate-500">{t(label)}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded bg-slate-800">
        <div className={`h-full ${BAR[tone]}`} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </div>
      <span className="w-10 text-right font-mono text-[11px] text-slate-300">{pct(value)}</span>
    </div>
  );
}

/** Compact grade for toolbars (member practice screen). */
export function ScoreBadge({ trackId }: { trackId: string }) {
  const job = useTools((s) => s.scores[trackId]);
  const t = useT();
  if (!job) return null;
  if (job.status === 'running') {
    return <span className="text-xs text-slate-400">{t('Scoring {p}%', { p: Math.round(job.progress * 100) })}</span>;
  }
  if (job.status === 'error') return <span className="text-xs text-red-300">{t(job.error)}</span>;
  const r = job.result;
  return (
    <span
      className={`rounded-md border border-slate-700 px-2 py-1 text-xs font-semibold ${TEXT[gradeTone(r.totalPct / 100)]}`}
      title={t('Pitch {p}, timing {tm}', { p: r.pitchPct === null ? '-' : pct(r.pitchPct), tm: pct(r.timingPct) })}
    >
      {t('Score {s}', { s: pct(r.totalPct) })}
      {r.pitchPct !== null && (
        <span className="ml-1.5 font-normal text-slate-400">
          {t('Pitch {p}, timing {tm}', { p: pct(r.pitchPct), tm: pct(r.timingPct) })}
        </span>
      )}
    </span>
  );
}
