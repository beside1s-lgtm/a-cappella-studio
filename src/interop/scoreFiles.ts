import { useEditor } from '../store/projectStore';
import { useMixer } from '../store/mixerStore';
import { engine } from '../audio/engine';
import type { ScoreProject } from '../types/score';
import { exportMidi, importMidi } from './midi';
import { exportMusicXml, importMusicXml, unpackMxl } from './musicxml';
import { importedToProject } from './scoreBuild';
import { safeName, saveBlob } from './download';
import { t as tr } from '../i18n';

/** MIDI / MusicXML file actions used by the Export and Share dialog. */

export function downloadMidi() {
  const p = useEditor.getState().project;
  saveBlob(new Blob([exportMidi(p) as Uint8Array<ArrayBuffer>], { type: 'audio/midi' }), `${safeName(p.title, 'arrangement')}.mid`);
}

export function downloadMusicXml() {
  const p = useEditor.getState().project;
  saveBlob(
    new Blob([exportMusicXml(p)], { type: 'application/vnd.recordare.musicxml+xml' }),
    `${safeName(p.title, 'arrangement')}.musicxml`,
  );
}

// PDF is accepted only so picking one explains how to convert it (no in-app music recognition).
export const SCORE_IMPORT_ACCEPT = '.mid,.midi,.musicxml,.xml,.mxl,audio/midi,audio/x-midi,.pdf,application/pdf';

export interface ScoreImport {
  project: ScoreProject;
  warnings: string[];
  format: 'MIDI' | 'MusicXML';
}

export async function readScoreFile(file: File): Promise<ScoreImport> {
  const name = file.name.toLowerCase();
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (name.endsWith('.pdf') || String.fromCharCode(...bytes.subarray(0, 4)) === '%PDF') {
    throw new Error(tr('A PDF cannot be opened directly. Convert it to MusicXML (.musicxml/.mxl) with MuseScore 4 or Audiveris, then import that file.'));
  }
  const isMidi = /\.(mid|midi)$/.test(name) || String.fromCharCode(...bytes.subarray(0, 4)) === 'MThd';
  if (isMidi) {
    const imported = importMidi(bytes, file.name);
    return { project: importedToProject(imported), warnings: imported.warnings, format: 'MIDI' };
  }
  const text = name.endsWith('.mxl') || (bytes[0] === 0x50 && bytes[1] === 0x4b) ? await unpackMxl(buf) : new TextDecoder().decode(bytes);
  const imported = importMusicXml(text, file.name);
  return { project: importedToProject(imported), warnings: imported.warnings, format: 'MusicXML' };
}

/** Replaces the score (undoable). Takes of voices that no longer exist are released by the mixer store. */
export function applyScoreImport(imp: ScoreImport, fileName: string) {
  if (useMixer.getState().transport !== 'stopped') engine.halt();
  useEditor.getState().loadProject(imp.project, tr('Imported {file} ({format}). Ctrl+Z goes back.', { file: fileName, format: imp.format }));
}
