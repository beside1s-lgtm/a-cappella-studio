import { useT } from '../../i18n';
import { useState } from 'react';
import { MelodyTool } from './MelodyTool';
import { HarmonyTool } from './HarmonyTool';
import { CorrectionTool } from './CorrectionTool';
import { CheckTool } from './CheckTool';
import { CloseIcon } from '../icons';

type Tab = 'melody' | 'harmony' | 'check' | 'correct';

const TABS: { id: Tab; label: string }[] = [
  { id: 'melody', label: 'MP3 Melody' },
  { id: 'harmony', label: 'Harmony' },
  { id: 'check', label: 'Harmony check' },
  { id: 'correct', label: 'Correction' },
];

/**
 * Right-hand drawer for stage 3 tools. Tabs stay mounted once visited so an
 * analysis in progress or a loaded file survives switching tabs.
 */
export function ToolsPanel({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('melody');
  const tt = useT();
  const [visited, setVisited] = useState<Set<Tab>>(new Set(['melody']));
  const open = (t: Tab) => {
    setTab(t);
    setVisited((v) => new Set(v).add(t));
  };
  return (
    <aside className="flex w-[360px] shrink-0 flex-col border-l border-slate-800 bg-[#0F172A]" aria-label={tt('Arrange tools')}>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-slate-800 px-2" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => open(t.id)}
            className={`h-7 rounded px-2.5 text-xs ${
              tab === t.id ? 'bg-slate-700 font-semibold text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {tt(t.label)}
          </button>
        ))}
        <button
          type="button"
          onClick={onClose}
          className="ml-auto flex h-7 w-7 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          aria-label={tt('Close tools')}
        >
          <CloseIcon size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {visited.has('melody') && (
          <div hidden={tab !== 'melody'}>
            <MelodyTool />
          </div>
        )}
        {visited.has('harmony') && (
          <div hidden={tab !== 'harmony'}>
            <HarmonyTool />
          </div>
        )}
        {visited.has('check') && (
          <div hidden={tab !== 'check'}>
            <CheckTool />
          </div>
        )}
        {visited.has('correct') && (
          <div hidden={tab !== 'correct'}>
            <CorrectionTool />
          </div>
        )}
      </div>
    </aside>
  );
}
