import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useT } from '../../i18n';
import { btnCls, Note } from '../tools/ui';
import { useSamul } from '../../samulnori/samulStore';
import type { SamulOrder } from '../../samulnori/render';

const fieldCls =
  'h-8 min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-100 outline-none focus:border-blue-500';

/** Credits printed under the title, and the button that opens the print dialog. */
export function PrintScorePanel({ disabled, run }: { disabled: boolean; run: (fn: () => Promise<string[] | void>) => void }) {
  const t = useT();
  const { composer, arranger } = useEditor(useShallow((s) => ({ composer: s.project.composer, arranger: s.project.arranger ?? '' })));
  const a = useEditor.getState();
  const samul = useEditor((s) => s.project.mode === 'samulnori');
  const order = useSamul((s) => s.order);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <label className="flex min-w-[12rem] flex-1 items-center gap-2 text-xs text-slate-400">
          {t('Composer')}
          <input value={composer} onChange={(e) => a.setComposer(e.target.value)} className={fieldCls} />
        </label>
        <label className="flex min-w-[12rem] flex-1 items-center gap-2 text-xs text-slate-400">
          {t('Arranger')}
          <input value={arranger} onChange={(e) => a.setArranger(e.target.value)} className={fieldCls} />
        </label>
      </div>
      {samul && (
        <label className="flex items-center gap-2 text-xs text-slate-400">
          {t('Layout')}
          <select
            value={order}
            onChange={(e) => useSamul.getState().setOrder(e.target.value as SamulOrder)}
            className="h-8 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-100 outline-none focus:border-blue-500"
          >
            <option value="instrument">{t('By instrument (each instrument written out, as in practice books)')}</option>
            <option value="jangdan">{t('By jangdan row (all instruments under each other)')}</option>
          </select>
        </label>
      )}
      <button
        type="button"
        className={btnCls}
        disabled={disabled}
        onClick={() =>
          run(async () => {
            const { printScore } = await import('../../print/printScore');
            const pages = await printScore(useEditor.getState().project, useSamul.getState().order, useSamul.getState().notation);
            return [t('Prepared {n} page(s) for printing', { n: pages })];
          })
        }
      >
        {t('Print or save as PDF')}
      </button>
      <Note>{t('A4, 1.5 cm margins. In the print window choose "Save as PDF" as the printer to get a PDF file.')}</Note>
    </div>
  );
}
