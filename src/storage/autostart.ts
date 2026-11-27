import { useEditor } from '../store/projectStore';

/**
 * Startup hook for the team folder, kept tiny so the folder code loads only
 * when it is used: when this song was linked to a folder in this browser, the
 * folder store is loaded and syncs in the background, so a page refresh shows
 * the latest recordings without opening the dialog.
 */
export function resumeTeamFolderIfLinked(): void {
  try {
    const raw = JSON.parse(localStorage.getItem('acs.teamFolder.v1') ?? 'null') as { folders?: Record<string, unknown> } | null;
    const id = useEditor.getState().project.id;
    if (!raw?.folders || !raw.folders[id]) return;
  } catch {
    return;
  }
  void import('./folderStore').then((m) => m.useFolder.getState().resume());
}
