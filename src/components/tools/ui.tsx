import { useT } from '../../i18n';
import type { ReactNode } from 'react';

export const inputCls =
  'h-7 rounded border border-slate-700 bg-slate-900 px-1.5 text-xs text-slate-100 outline-none focus:border-blue-500 disabled:opacity-40';
export const btnCls =
  'h-7 rounded border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-200 hover:border-blue-500 disabled:opacity-40 disabled:hover:border-slate-700';
export const primaryCls =
  'h-8 rounded bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-400';

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  const t = useT();
  return (
    <section className="space-y-2 rounded-lg border border-slate-700/70 bg-slate-800/40 p-3">
      <div className="flex items-center justify-between">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t(title)}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  const t = useT();
  return (
    <label className="flex items-center gap-2 text-xs text-slate-300">
      <span className="w-20 shrink-0 text-[11px] text-slate-500">{t(label)}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
    </label>
  );
}

export function Progress({ value, label, tone = 'blue' }: { value: number; label: string; tone?: 'blue' | 'emerald' }) {
  const t = useT();
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[11px] text-slate-400">
        <span>{t(label)}</span>
        <span className="font-mono">{Math.round(value * 100)}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded bg-slate-900">
        <div
          className={`h-full ${tone === 'blue' ? 'bg-blue-500' : 'bg-emerald-500'} transition-[width] duration-150`}
          style={{ width: `${Math.round(value * 100)}%` }}
        />
      </div>
    </div>
  );
}

export function Note({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'error' | 'ok' }) {
  const cls = tone === 'error' ? 'text-red-300' : tone === 'ok' ? 'text-emerald-300' : 'text-slate-500';
  return <p className={`text-[11px] leading-snug ${cls}`}>{children}</p>;
}

export function Segment<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  const t = useT();
  return (
    <div role="radiogroup" aria-label={t(label)} className="flex h-7 rounded border border-slate-700 bg-slate-900 p-px">
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={`whitespace-nowrap rounded-sm px-2 text-[11px] ${
            value === o.id ? 'bg-slate-700 font-semibold text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          {t(o.label)}
        </button>
      ))}
    </div>
  );
}

/** Default singing range for a clef when a voice has none. */
export function rangeFor(range: { low: number; high: number } | null, clef: string): { low: number; high: number } {
  if (range) return range;
  if (clef === 'bass') return { low: 40, high: 62 };
  if (clef === 'bass_8vb') return { low: 28, high: 55 };
  if (clef === 'alto') return { low: 48, high: 76 };
  if (clef === 'treble_8vb') return { low: 48, high: 69 };
  return { low: 55, high: 79 };
}
