import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../../store/projectStore';
import { createDefaultProject, createEnsembleProject, ENSEMBLE_TEMPLATES, numberedNames, VOICE_PRESETS } from '../../lib/factory';
import { useT } from '../../i18n';
import { CloseIcon } from '../icons';
import type { ProjectMode } from '../../types/score';

/** New project: a cappella (five voices) or an instrumental ensemble from a line-up. */
export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const current = useEditor((s) => s.project.mode ?? 'acappella');
  const [mode, setMode] = useState<ProjectMode>(current);
  const [template, setTemplate] = useState(ENSEMBLE_TEMPLATES[0].id);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => panelRef.current?.focus(), []);

  const create = () => {
    const project = mode === 'orchestra' ? createEnsembleProject(template) : createDefaultProject(8, false);
    useEditor.getState().loadProject(project, t('New project (Ctrl+Z to go back)'));
    onClose();
  };
  const tpl = ENSEMBLE_TEMPLATES.find((x) => x.id === template) ?? ENSEMBLE_TEMPLATES[0];
  const choice = (m: ProjectMode, title: string, note: string) => (
    <button
      type="button"
      onClick={() => setMode(m)}
      aria-pressed={mode === m}
      className={`flex-1 rounded-lg border p-3 text-left ${
        mode === m ? 'border-blue-500 bg-blue-500/10' : 'border-slate-700 bg-slate-900 hover:border-slate-500'
      }`}
    >
      <div className="text-sm font-semibold text-slate-100">{t(title)}</div>
      <div className="mt-1 text-xs text-slate-400">{t(note)}</div>
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t('New project')}
        className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#0F172A] shadow-2xl outline-none"
      >
        <div className="flex h-12 items-center border-b border-slate-800 px-4">
          <h2 className="text-sm font-semibold text-slate-100">{t('New project')}</h2>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto flex h-7 w-7 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            aria-label={t('Close')}
          >
            <CloseIcon size={14} />
          </button>
        </div>
        <div className="space-y-3 p-4">
          <div className="flex gap-2">
            {choice('acappella', 'A cappella', 'Soprano, alto, tenor, baritone and bass voices with lyrics')}
            {choice('orchestra', 'Instrumental ensemble (orchestra)', 'Instrument parts in score order, with their own clefs, ranges and sounds')}
          </div>
          {mode === 'orchestra' && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs text-slate-400">
                {t('Line-up')}
                <select
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                  className="h-8 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-100 outline-none focus:border-blue-500"
                >
                  {ENSEMBLE_TEMPLATES.map((x) => (
                    <option key={x.id} value={x.id}>
                      {t(x.name)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs leading-relaxed text-slate-400">
                {numberedNames(tpl.parts, (p) => t(VOICE_PRESETS[p].name)).join(', ')}
              </p>
              <p className="text-xs text-slate-500">
                {t('Written at concert pitch. Parts can be added or removed later.')}
              </p>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-md border border-slate-700 px-3 text-xs text-slate-300 hover:bg-slate-800"
            >
              {t('Cancel')}
            </button>
            <button type="button" onClick={create} className="h-8 rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500">
              {t('Create')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
