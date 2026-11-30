import { useEditor } from './projectStore';
import { createDefaultProject } from '../lib/factory';
import { downloadProject, parseProject, ProjectFileError } from '../lib/persistence';
import { t } from '../i18n';

/** Shared by the header buttons and keyboard shortcuts. */

export function saveProjectFile(): void {
  const { project, setStatus } = useEditor.getState();
  downloadProject(project);
  setStatus(t('Project file downloaded'), 'info');
}

const OPEN_ACCEPT = '.json,application/json,.mid,.midi,.musicxml,.xml,.mxl,audio/midi,audio/x-midi,.pdf,application/pdf';

function pickAnyFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = OPEN_ACCEPT;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

/**
 * Opens a project file (.acs.json) or imports a score file (MIDI / MusicXML).
 * Score files replace the current score as one undo step, like a project.
 */
export async function openProjectFile(): Promise<void> {
  const file = await pickAnyFile();
  if (file) await openFile(file);
}

/** Opens one file: a project (.acs.json) or a score to import (MIDI / MusicXML). */
export async function openFile(file: File): Promise<void> {
  const s = useEditor.getState();
  const name = file.name.toLowerCase();
  const isJson = name.endsWith('.json');
  try {
    if (!isJson) {
      // Loaded on demand so the MIDI / MusicXML code stays out of the start-up bundle.
      const { readScoreFile, applyScoreImport } = await import('../interop/scoreFiles');
      const imp = await readScoreFile(file);
      applyScoreImport(imp, file.name);
      if (imp.warnings.length) s.setStatus(`${t('Imported {file}', { file: file.name })}: ${imp.warnings.join(' / ')}`, 'info');
      return;
    }
    s.loadProject(parseProject(await file.text()), t('Opened {file} (Ctrl+Z to go back)', { file: file.name }));
  } catch (err) {
    const msg = err instanceof ProjectFileError || err instanceof Error ? t(err.message) : t('Could not read the file');
    s.setStatus(t('Open failed: {reason}', { reason: msg }));
  }
}

export function newProject(): void {
  useEditor.getState().loadProject(createDefaultProject(8, false), t('New project (Ctrl+Z to go back)'));
}
