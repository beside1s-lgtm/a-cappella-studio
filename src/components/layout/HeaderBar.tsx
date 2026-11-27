import { lazy, memo, Suspense, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { KEY_OPTIONS } from '../../lib/music';
import type { KeySignature, ProjectMode, TimeSignature } from '../../types/score';
import {
  CloudIcon,
  DownloadIcon,
  FileIcon,
  FolderIcon,
  MinusIcon,
  PlusIcon,
  RedoIcon,
  ShareIcon,
  UndoIcon,
} from '../icons';
import { openProjectFile, saveProjectFile } from '../../store/fileActions';
import { NewProjectDialog } from './NewProjectDialog';
import { TransportControls } from './TransportControls';
import { LANGUAGES, useLang, useT, type Lang } from '../../i18n';
import { inviteFromLocation } from '../../storage/folderLink';
import { resumeTeamFolderIfLinked } from '../../storage/autostart';

// Export code (encoders, MIDI / MusicXML, bundles) loads on first use.
const ExportDialog = lazy(() => import('../export/ExportDialog').then((m) => ({ default: m.ExportDialog })));
// Team folder (shared Drive folder per song) also loads on first use.
const TeamFolderDialog = lazy(() => import('../team/TeamFolderDialog').then((m) => ({ default: m.TeamFolderDialog })));

const TIME_OPTIONS: TimeSignature[] = [
  { beats: 2, beatValue: 4 },
  { beats: 3, beatValue: 4 },
  { beats: 4, beatValue: 4 },
  { beats: 5, beatValue: 4 },
  { beats: 6, beatValue: 8 },
  { beats: 9, beatValue: 8 },
  { beats: 12, beatValue: 8 },
  { beats: 2, beatValue: 2 },
];

const fieldCls =
  'h-8 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm text-slate-100 outline-none focus:border-blue-500';

function TempoField({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const t = useT();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && n > 0) onCommit(n);
    else setDraft(String(value));
  };
  return (
    <input
      inputMode="numeric"
      value={draft}
      onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      aria-label={t('Tempo in BPM')}
      className={`${fieldCls} w-16`}
    />
  );
}

const toolBtn =
  'flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2 text-xs text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-35 disabled:hover:bg-slate-900';

/** File and history controls. Subscribes only to history lengths and autosave state. */
const FileControls = memo(function FileControls() {
  const { canUndo, canRedo, autosaveOk } = useEditor(
    useShallow((s) => ({ canUndo: s.past.length > 0, canRedo: s.future.length > 0, autosaveOk: s.autosaveOk })),
  );
  const a = useEditor.getState();
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const t = useT();
  const [exportOpen, setExportOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [team, setTeam] = useState<{ invite: string } | null>(null);
  useEffect(() => {
    // An invite link (#team=...) opens the team folder dialog; otherwise a linked song syncs quietly.
    const invite = inviteFromLocation();
    if (invite) {
      history.replaceState(null, '', location.pathname + location.search);
      setTeam({ invite });
    } else resumeTeamFolderIfLinked();
  }, []);
  return (
    <div className="flex items-center gap-1">
      <button type="button" onMouseDown={keep} onClick={() => setNewOpen(true)} className={toolBtn} title={t('New project')}>
        <FileIcon size={14} />
        <span className="hidden 2xl:inline">{t('New')}</span>
      </button>
      {newOpen && <NewProjectDialog onClose={() => setNewOpen(false)} />}
      <button type="button" onMouseDown={keep} onClick={openProjectFile} className={toolBtn} title={t('Open a project, MIDI or MusicXML file (Ctrl+O)')}>
        <FolderIcon size={14} />
        <span className="hidden 2xl:inline">{t('Open')}</span>
      </button>
      <button type="button" onMouseDown={keep} onClick={saveProjectFile} className={toolBtn} title={t('Save project file (Ctrl+S)')}>
        <DownloadIcon size={14} />
        <span className="hidden 2xl:inline">{t('Save')}</span>
      </button>
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => setExportOpen(true)}
        className={toolBtn}
        title={t('Export stems (WAV), MIDI or MusicXML, and share project bundles')}
      >
        <ShareIcon size={14} />
        <span className="hidden xl:inline">{t('Export')}</span>
      </button>
      {exportOpen && (
        <Suspense fallback={null}>
          <ExportDialog onClose={() => setExportOpen(false)} />
        </Suspense>
      )}
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => setTeam({ invite: '' })}
        className={toolBtn}
        title={t('Team folder: share recordings per voice through a Drive folder')}
      >
        <CloudIcon size={14} />
        <span className="hidden xl:inline">{t('Team folder')}</span>
      </button>
      {team && (
        <Suspense fallback={null}>
          <TeamFolderDialog initialInput={team.invite} onClose={() => setTeam(null)} />
        </Suspense>
      )}
      <div className="mx-1 h-6 w-px bg-slate-700" />
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => a.undo()}
        disabled={!canUndo}
        className={toolBtn}
        title={t('Undo (Ctrl+Z)')}
        aria-label={t('Undo')}
      >
        <UndoIcon size={14} />
      </button>
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => a.redo()}
        disabled={!canRedo}
        className={toolBtn}
        title={t('Redo (Ctrl+Y or Ctrl+Shift+Z)')}
        aria-label={t('Redo')}
      >
        <RedoIcon size={14} />
      </button>
      <span
        className={`ml-1 hidden text-[11px] 2xl:inline ${autosaveOk ? 'text-slate-500' : 'text-red-300'}`}
        title={autosaveOk ? t('Changes are saved in this browser automatically') : t('Browser storage unavailable; use Save')}
      >
        {autosaveOk ? t('Autosaved') : t('Autosave off')}
      </span>
    </div>
  );
});

export const HeaderBar = memo(function HeaderBar() {
  const { title, mode, tempo, timeSignature, keySignature, measureCount } = useEditor(
    useShallow((s) => ({
      title: s.project.title,
      mode: s.project.mode ?? 'acappella',
      tempo: s.project.tempo,
      timeSignature: s.project.timeSignature,
      keySignature: s.project.keySignature,
      measureCount: s.project.measureCount,
    })),
  );
  const a = useEditor.getState();
  const t = useT();
  const lang = useLang((s) => s.lang);

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 overflow-x-auto border-b border-slate-800 bg-[#0F172A] px-4">
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded bg-blue-600 text-xs font-bold text-white">AC</div>
        <span className="hidden text-sm font-semibold tracking-wide text-slate-200 2xl:inline">A Cappella Studio</span>
      </div>

      <input
        value={title}
        onChange={(e) => a.setTitle(e.target.value)}
        aria-label={t('Song title')}
        className={`${fieldCls} w-44 shrink-0 font-medium`}
      />
      <select
        value={mode}
        onChange={(e) => a.setMode(e.target.value as ProjectMode)}
        aria-label={t('Mode')}
        title={t('Mode: a cappella choir or instrumental ensemble (part list, wording and printed score layout)')}
        className={`${fieldCls} shrink-0`}
      >
        <option value="acappella">{t('A cappella')}</option>
        <option value="orchestra">{t('Instrumental ensemble')}</option>
      </select>

      <FileControls />

      <div className="h-6 w-px shrink-0 bg-slate-700" />
      <TransportControls />
      <div className="h-6 w-px shrink-0 bg-slate-700" />

      <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-400">
        {t('Tempo')}
        <TempoField value={tempo} onCommit={(v) => a.setTempo(v)} />
      </label>

      <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-400">
        {t('Time')}
        <select
          value={`${timeSignature.beats}/${timeSignature.beatValue}`}
          onChange={(e) => {
            const [b, v] = e.target.value.split('/').map(Number);
            a.setTimeSignature({ beats: b, beatValue: v as TimeSignature['beatValue'] });
          }}
          className={fieldCls}
        >
          {TIME_OPTIONS.map((ts) => (
            <option key={`${ts.beats}/${ts.beatValue}`} value={`${ts.beats}/${ts.beatValue}`}>
              {ts.beats}/{ts.beatValue}
            </option>
          ))}
        </select>
      </label>

      <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-400">
        {t('Key')}
        <select
          value={keySignature}
          onChange={(e) => a.setKeySignature(e.target.value as KeySignature)}
          className={fieldCls}
        >
          {KEY_OPTIONS.map((k) => (
            <option key={k} value={k}>
              {t('{key} major', { key: k })}
            </option>
          ))}
        </select>
      </label>

      <div className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-slate-400">
        <span className="mr-1">{t('Bars')}</span>
        <button
          type="button"
          onClick={() => a.removeLastMeasure()}
          aria-label={t('Remove last bar')}
          className="flex h-8 w-7 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
        >
          <MinusIcon size={14} />
        </button>
        <span className="w-8 text-center text-sm text-slate-100">{measureCount}</span>
        <button
          type="button"
          onClick={() => a.addMeasure()}
          aria-label={t('Add bar')}
          className="flex h-8 w-7 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
        >
          <PlusIcon size={14} />
        </button>
      </div>

      <select
        value={lang}
        onChange={(e) => useLang.getState().setLang(e.target.value as Lang)}
        aria-label={t('Language')}
        title={t('Language')}
        className={`${fieldCls} ml-auto shrink-0`}
      >
        {LANGUAGES.map((l) => (
          <option key={l.id} value={l.id}>
            {l.label}
          </option>
        ))}
      </select>
    </header>
  );
});
