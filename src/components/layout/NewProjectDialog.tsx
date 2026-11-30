import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../../store/projectStore';
import {
  createDefaultProject,
  createEnsembleProject,
  createSamulProject,
  DEFAULT_PRESETS,
  ENSEMBLE_TEMPLATES,
  numberedNames,
  SAMUL_FRAMES,
  VOICE_PRESETS,
} from '../../lib/factory';
import { useT } from '../../i18n';
import { CloseIcon } from '../icons';
import type { ProjectMode } from '../../types/score';

/** New project: a cappella (five voices), an instrumental ensemble from a line-up, or samulnori. */
export function NewProjectDialog({ onClose, initialMode, fromModeSwitch }: { onClose: () => void; initialMode?: ProjectMode; fromModeSwitch?: boolean }) {
  const t = useT();
  const current = useEditor((s) => s.project.mode ?? 'acappella');
  const [mode, setMode] = useState<ProjectMode>(initialMode ?? current);
  const [template, setTemplate] = useState(ENSEMBLE_TEMPLATES[0].id);
  const [frame, setFrame] = useState(SAMUL_FRAMES[0].id);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => panelRef.current?.focus(), []);

  const create = () => {
    const project =
      mode === 'orchestra'
        ? createEnsembleProject(template)
        : mode === 'samulnori'
          ? createSamulProject(frame)
          : createDefaultProject(8, false);
    useEditor.getState().loadProject(project, t('New project (Ctrl+Z to go back)'));
    onClose();
  };
  const isSamulSwitch = current === 'samulnori' || mode === 'samulnori';
  const keepScoreSwitch = () => {
    useEditor.getState().setMode(mode);
    onClose();
  };
  const tpl = ENSEMBLE_TEMPLATES.find((x) => x.id === template) ?? ENSEMBLE_TEMPLATES[0];
  const choice = (m: ProjectMode, title: string, note: string) => (
    <button
      type="button"
      onClick={() => setMode(m)}
      aria-pressed={mode === m}
      className={`min-w-0 rounded-lg border p-3 text-left ${
        mode === m ? 'border-blue-500 bg-blue-500/10' : 'border-slate-700 bg-slate-900 hover:border-slate-500'
      }`}
    >
      <div className="text-sm font-semibold text-slate-100">{t(title)}</div>
      <div className="mt-1 text-xs text-slate-400">{t(note)}</div>
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center whitespace-normal bg-black/60 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t('New project')}
        className="w-full max-w-2xl rounded-xl border border-slate-700 bg-[#0F172A] shadow-2xl outline-none"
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
          {fromModeSwitch && (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
              {t(
                isSamulSwitch
                  ? 'Samulnori uses a grid score with strokes instead of notes, so switching to or from it starts a new project. The current song can be brought back with Ctrl+Z after creating.'
                  : 'Switching modes starts a new project with the parts, clefs and sounds of that mode. The current song can be brought back with Ctrl+Z after creating.',
              )}
            </p>
          )}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {choice('acappella', 'A cappella', 'Soprano, alto, tenor, baritone and bass voices with lyrics')}
            {choice('orchestra', 'Instrumental ensemble (orchestra)', 'Instrument parts in score order, with their own clefs, ranges and sounds')}
            {choice('samulnori', 'Samulnori', 'Kkwaenggwari, jing, janggu and buk on a grid score with gueum syllables')}
          </div>
          {mode === 'acappella' && (
            <div className="space-y-1">
              <p className="text-xs leading-relaxed text-slate-400">
                {DEFAULT_PRESETS.map((p) => t(VOICE_PRESETS[p].name)).join(', ')}
              </p>
              <p className="text-xs text-slate-500">
                {t('Voices can be added, renamed or removed later.')}
              </p>
            </div>
          )}
          {mode === 'samulnori' && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs text-slate-400">
                {t('Row frame')}
                <select
                  value={frame}
                  onChange={(e) => setFrame(e.target.value)}
                  className="h-8 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-100 outline-none focus:border-blue-500"
                >
                  {SAMUL_FRAMES.map((x) => (
                    <option key={x.id} value={x.id}>
                      {t(x.name)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs leading-relaxed text-slate-400">
                {t('One row is one jangdan. A beat is a box; its cells are split by dotted lines. The frame can be changed later in the header.')}
              </p>
            </div>
          )}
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
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {fromModeSwitch && !isSamulSwitch && mode !== current && (
              <button
                type="button"
                onClick={keepScoreSwitch}
                className="mr-auto text-xs text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline"
              >
                {t('Keep current score (mode only)')}
              </button>
            )}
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
