import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { KEY_OPTIONS } from '../../lib/music';
import type { KeySignature, ProjectMode, TimeSignature } from '../../types/score';
import {
  ChevronDownIcon,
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
import { SAMUL_FRAMES } from '../../lib/factory';
import { defaultGroups } from '../../samulnori/grid';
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
      maxLength={3}
      className={`${fieldCls} w-11 px-1 text-center`}
    />
  );
}

/**
 * Samulnori header fields: tempo in beats a minute (a beat is a box of two or
 * three cells; the project stores quarter notes) and the row frame.
 */
function SamulMeter({ tempo, timeSignature }: { tempo: number; timeSignature: TimeSignature }) {
  const t = useT();
  const a = useEditor.getState();
  const per = defaultGroups(timeSignature)[0] ?? 2;
  const frame = SAMUL_FRAMES.find((f) => f.ts.beats === timeSignature.beats && f.ts.beatValue === timeSignature.beatValue);
  return (
    <>
      <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-400" title={t('Beat tempo: beats a minute (one beat = one box)')}>
        <span className="hdr-label">{t('Beat tempo')}</span>
        <TempoField value={Math.round(tempo / (per / 2))} onCommit={(v) => a.setTempo(Math.round(v * (per / 2)))} />
      </label>
      <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-400" title={t('Row frame')}>
        <span className="hdr-label">{t('Row frame')}</span>
        <select
          value={frame?.id ?? ''}
          onChange={(e) => {
            const f = SAMUL_FRAMES.find((x) => x.id === e.target.value);
            if (f) a.setTimeSignature({ ...f.ts });
          }}
          className={`${fieldCls} max-w-[11rem]`}
        >
          {!frame && <option value="">{`${timeSignature.beats}/${timeSignature.beatValue}`}</option>}
          {SAMUL_FRAMES.map((f) => (
            <option key={f.id} value={f.id}>
              {t(f.name)}
            </option>
          ))}
        </select>
      </label>
    </>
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
    <div className="hdr-files flex flex-wrap items-center gap-1">
      <button type="button" onMouseDown={keep} onClick={() => setNewOpen(true)} className={toolBtn} title={t('New project')}>
        <FileIcon size={14} />
        <span className="hdr-new-label">New</span>
      </button>
      {newOpen && <NewProjectDialog onClose={() => setNewOpen(false)} />}
      <button type="button" onMouseDown={keep} onClick={openProjectFile} className={toolBtn} title={t('Open a project, MIDI or MusicXML file (Ctrl+O)')}>
        <FolderIcon size={14} />
        <span className="hdr-label">{t('Open')}</span>
      </button>
      <button type="button" onMouseDown={keep} onClick={saveProjectFile} className={toolBtn} title={t('Save project file (Ctrl+S)')} aria-label={t('Save')}>
        <DownloadIcon size={14} />
      </button>
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => setExportOpen(true)}
        className={toolBtn}
        title={t('Export stems (WAV), MIDI or MusicXML, and share project bundles')}
        aria-label={t('Export')}
      >
        <ShareIcon size={14} />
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
        <span className="hdr-label">{t('Team folder')}</span>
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
      {/* Only a failure is worth header space; normal autosave stays silent. */}
      {!autosaveOk && (
        <span
          className="ml-1 shrink-0 whitespace-nowrap text-[11px] text-red-300"
          title={t('Browser storage unavailable; use Save')}
        >
          {t('Autosave off')}
        </span>
      )}
    </div>
  );
});

/** Small inline flags (emoji flags render as letters on Windows). */
function FlagIcon({ lang }: { lang: Lang }) {
  if (lang === 'ko') {
    // Taegukgi, simplified: taegeuk plus solid trigram bars.
    const bars = (x: number, y: number, rot: number) => (
      <g transform={`translate(${x} ${y}) rotate(${rot})`} fill="#000">
        <rect x={-2.5} y={-2.2} width={5} height={1} />
        <rect x={-2.5} y={-0.5} width={5} height={1} />
        <rect x={-2.5} y={1.2} width={5} height={1} />
      </g>
    );
    return (
      <svg width="21" height="14" viewBox="0 0 30 20" aria-hidden="true" className="rounded-[2px]">
        <rect width="30" height="20" fill="#fff" />
        <circle cx="15" cy="10" r="5" fill="#0047A0" />
        <path d="M10 10 A5 5 0 0 1 20 10 A2.5 2.5 0 0 1 15 10 A2.5 2.5 0 0 0 10 10Z" fill="#CD2E3A" transform="rotate(33.7 15 10)" />
        {bars(6, 4.5, -56.3)}
        {bars(24, 15.5, -56.3)}
        {bars(24, 4.5, 56.3)}
        {bars(6, 15.5, 56.3)}
      </svg>
    );
  }
  // US flag, simplified: stripes plus a plain canton.
  return (
    <svg width="21" height="14" viewBox="0 0 30 20" aria-hidden="true" className="rounded-[2px]">
      <rect width="30" height="20" fill="#B22234" />
      {[1, 3, 5, 7, 9, 11].map((i) => (
        <rect key={i} y={(i * 20) / 13} width="30" height={20 / 13} fill="#fff" />
      ))}
      <rect width="12" height={(7 * 20) / 13} fill="#3C3B6E" />
    </svg>
  );
}

/**
 * Language dropdown: the button shows the current flag; the menu lists flag + name.
 * The menu is portaled with fixed positioning because the header clips overflow.
 */
function LanguageMenu({ lang }: { lang: Lang }) {
  const t = useT();
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const close = () => setPos(null);
  const toggle = () => {
    if (pos) return close();
    const r = btnRef.current!.getBoundingClientRect();
    setPos({ top: r.bottom + 4, right: window.innerWidth - r.right });
  };
  useEffect(() => {
    if (!pos) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !btnRef.current?.contains(target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        btnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [pos]);
  const current = LANGUAGES.find((l) => l.id === lang);
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={!!pos}
        aria-label={`${t('Language')}: ${current?.label ?? lang}`}
        title={t('Language')}
        className="hdr-lang flex h-8 shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
      >
        <FlagIcon lang={lang} />
        <ChevronDownIcon size={12} />
      </button>
      {pos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={t('Language')}
            style={{ top: pos.top, right: pos.right }}
            className="fixed z-50 min-w-[8rem] rounded-md border border-slate-700 bg-slate-900 p-1 shadow-lg"
          >
            {LANGUAGES.map((l) => (
              <button
                key={l.id}
                type="button"
                role="menuitemradio"
                aria-checked={lang === l.id}
                onClick={() => {
                  useLang.getState().setLang(l.id);
                  close();
                  btnRef.current?.focus();
                }}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${
                  lang === l.id ? 'bg-slate-700 text-white' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <FlagIcon lang={l.id} />
                {l.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

type HeaderRows = '1' | 'a' | 'b' | '3';
type HeaderLabels = 'full' | 'compact' | 'tight';

/**
 * Picks how the header's three groups (song + file, transport, song settings) fit:
 * keeps everything on one row first by stepping labels/padding down (full -> compact -> tight),
 * and only wraps into balanced rows ('a' = A | B C, 'b' = A B | C, else 3 rows) when even tight
 * single-row cannot fit. Measures natural widths ('m') and sets data-* directly on the header.
 */
function useBalancedRows(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const layout = () => {
      const groups = [...el.querySelectorAll<HTMLElement>(':scope > .hdr-group')];
      if (groups.length !== 3) {
        el.dataset.rows = '1';
        el.dataset.labels = 'compact';
        return;
      }
      const measure = (labels: HeaderLabels) => {
        el.dataset.rows = 'm';
        el.dataset.labels = labels;
        const cs = getComputedStyle(el);
        const gap = parseFloat(cs.columnGap) || 0;
        const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + 0.5;
        const sep = 2 * gap + 1; // a divider and the extra gap it brings
        const [wa, wb, wc] = groups.map((g) => g.getBoundingClientRect().width);
        return { wa, wb, wc, sep, room };
      };

      for (const labels of ['full', 'compact', 'tight'] as const) {
        const { wa, wb, wc, sep, room } = measure(labels);
        if (wa + wb + wc + 2 * sep <= room) {
          el.dataset.rows = '1';
          el.dataset.labels = labels;
          return;
        }
      }

      const { wa, wb, wc, sep, room } = measure('compact');
      const a = Math.max(wa, wb + wc + sep);
      const b = Math.max(wa + wb + sep, wc);
      const fitA = a <= room;
      const fitB = b <= room;
      const rows: HeaderRows = fitA && fitB ? (a <= b ? 'a' : 'b') : fitA ? 'a' : fitB ? 'b' : '3';
      el.dataset.rows = rows;
      el.dataset.labels = 'compact';
    };
    layout();
    // A timer, not requestAnimationFrame: rAF never fires while the window is hidden.
    let timer = 0;
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(layout, 0);
    };
    // Header size covers window/breakpoint changes; mutations cover text that changes widths (language, status).
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    const mo = new MutationObserver(schedule);
    mo.observe(el, { subtree: true, childList: true, characterData: true });
    return () => {
      clearTimeout(timer);
      ro.disconnect();
      mo.disconnect();
    };
  }, [ref]);
}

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
  const [modeSwitch, setModeSwitch] = useState<ProjectMode | null>(null);
  const headerRef = useRef<HTMLElement>(null);
  useBalancedRows(headerRef);

  return (
    // Never scrolls: keeps one row when possible, and splits into balanced rows only when narrow (see useBalancedRows).
    <header
      ref={headerRef}
      className="hdr flex min-h-14 shrink-0 flex-wrap items-center gap-y-1.5 overflow-hidden whitespace-nowrap border-b border-slate-800 bg-[#0F172A] py-[11px]"
    >
      <div className="hdr-group hdr-first">
      <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="SSS" title="School Score Studio" className="h-7 w-7 shrink-0 rounded-md" draggable={false} />

      <input
        value={title}
        onChange={(e) => a.setTitle(e.target.value)}
        aria-label={t('Song title')}
        title={title}
        className={`${fieldCls} hdr-title font-medium`}
      />
      <select
        value={mode}
        onChange={(e) => {
          const next = e.target.value as ProjectMode;
          // Samulnori stores strokes, not pitches: switching to or from it goes through a new project.
          if (next === 'samulnori' || mode === 'samulnori') setModeSwitch(next);
          else a.setMode(next);
        }}
        aria-label={t('Mode')}
        title={t('Mode: a cappella choir, instrumental ensemble or samulnori')}
        className={`${fieldCls} w-24 shrink-0 truncate`}
      >
        <option value="acappella">{t('A cappella')}</option>
        <option value="orchestra">{t('Instrumental ensemble')}</option>
        <option value="samulnori">{t('Samulnori')}</option>
      </select>
      {modeSwitch && <NewProjectDialog initialMode={modeSwitch} fromModeSwitch onClose={() => setModeSwitch(null)} />}

      <FileControls />
      </div>

      <div className="hdr-break hdr-break-1" />
      <div className="hdr-sep hdr-sep-1 h-6 w-px shrink-0 bg-slate-700" />
      <div className="hdr-group">
        <TransportControls />
      </div>
      <div className="hdr-break hdr-break-2" />
      <div className="hdr-sep hdr-sep-2 h-6 w-px shrink-0 bg-slate-700" />

      <div className="hdr-group hdr-last">

      {mode === 'samulnori' ? (
        <SamulMeter tempo={tempo} timeSignature={timeSignature} />
      ) : (
        <>
      <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-400" title={t('Tempo')}>
        <span className="hdr-label">{t('Tempo')}</span>
        <TempoField value={tempo} onCommit={(v) => a.setTempo(v)} />
      </label>

      <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-400" title={t('Time')}>
        <span className="hdr-label">{t('Time')}</span>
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

      <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-400" title={t('Key')}>
        <span className="hdr-label">{t('Key')}</span>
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
        </>
      )}

      <div className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-slate-400">
        <span className="hdr-label mr-1">{t('Bars')}</span>
        <button
          type="button"
          onClick={() => a.removeLastMeasure()}
          aria-label={t('Remove last bar')}
          className="flex h-8 w-6 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
        >
          <MinusIcon size={14} />
        </button>
        <span className="w-7 text-center text-sm text-slate-100">{measureCount}</span>
        <button
          type="button"
          onClick={() => a.addMeasure()}
          aria-label={t('Add bar')}
          className="flex h-8 w-6 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
        >
          <PlusIcon size={14} />
        </button>
      </div>

      <LanguageMenu lang={lang} />
      </div>
    </header>
  );
});
