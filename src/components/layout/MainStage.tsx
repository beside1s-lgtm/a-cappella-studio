import { useT } from '../../i18n';
import { memo, useState } from 'react';
import { useEditor, type StageView } from '../../store/projectStore';
import { ScoreView } from '../score/ScoreView';
import { PartFocusView } from '../stage/PartFocusView';
import { ChoirGridView } from '../stage/ChoirGridView';
import { ToolsPanel } from '../tools/ToolsPanel';
import { SlidersIcon } from '../icons';
import { SamulScoreView } from '../samulnori/SamulScoreView';

const TABS: { id: StageView; label: string }[] = [
  { id: 'editor', label: 'Score Editor' },
  { id: 'part', label: 'Part Focus' },
  { id: 'grid', label: 'Choir Grid' },
];

export const MainStage = memo(function MainStage() {
  const view = useEditor((s) => s.view);
  // Samulnori has its own grid score only; part focus, choir grid and arrange tools are for staff notation.
  const samul = useEditor((s) => s.project.mode === 'samulnori');
  const setView = useEditor.getState().setView;
  const t = useT();
  const [toolsOpen, setToolsOpen] = useState(false);
  // Mounted on first open and then only hidden, so work in progress survives closing.
  const [toolsMounted, setToolsMounted] = useState(false);

  return (
    <div className="flex min-w-0 flex-1">
    <main className="flex min-w-0 flex-1 flex-col bg-[#0F172A]">
      <div className="flex h-10 shrink-0 items-end gap-1 border-b border-slate-800 px-3" role="tablist">
        {(samul ? TABS.slice(0, 1) : TABS).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id || samul}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setView(tab.id)}
            className={`h-8 shrink-0 whitespace-nowrap rounded-t-md px-4 text-sm transition-colors ${
              view === tab.id || samul
                ? 'bg-[#FAF9F6] font-semibold text-slate-900'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            {t(tab.label)}
          </button>
        ))}
        {!samul && <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setToolsMounted(true);
            setToolsOpen((o) => !o);
          }}
          aria-pressed={toolsOpen}
          className={`mb-1 ml-auto flex h-7 shrink-0 items-center whitespace-nowrap gap-1.5 rounded-md border px-2.5 text-xs ${
            toolsOpen ? 'border-blue-500 text-blue-200' : 'border-slate-700 text-slate-300 hover:bg-slate-800'
          }`}
          title={t('MP3 melody extraction, automatic harmony and take correction')}
        >
          <SlidersIcon size={13} />
          {t('Arrange tools')}
        </button>}
      </div>
      <div className="min-h-0 flex-1">
        {samul ? (
          <SamulScoreView />
        ) : (
          <>
            {view === 'editor' && <ScoreView scale={0.9} />}
            {view === 'part' && <PartFocusView />}
            {view === 'grid' && <ChoirGridView />}
          </>
        )}
      </div>
    </main>
    {toolsMounted && !samul && (
      <div className={toolsOpen ? 'flex' : 'hidden'}>
        <ToolsPanel onClose={() => setToolsOpen(false)} />
      </div>
    )}
    </div>
  );
});
