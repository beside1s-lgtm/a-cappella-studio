import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useT } from '../../i18n';
import { btnCls, Note } from '../tools/ui';

const fieldCls =
  'h-8 min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-100 outline-none focus:border-blue-500';

/** Credits printed under the title, and the button that opens the print dialog. */
export function PrintScorePanel({ disabled, run }: { disabled: boolean; run: (fn: () => Promise<string[] | void>) => void }) {
  const t = useT();
  const { composer, arranger } = useEditor(useShallow((s) => ({ composer: s.project.composer, arranger: s.project.arranger ?? '' })));
  const a = useEditor.getState();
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
      <button
        type="button"
        className={btnCls}
        disabled={disabled}
        onClick={() =>
          run(async () => {
            const { printScore } = await import('../../print/printScore');
            const pages = await printScore(useEditor.getState().project);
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
