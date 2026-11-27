import { openFile } from './store/fileActions';

/**
 * Desktop install (installable web app).
 * - Production builds register sw.js (written by the build, see vite.config.ts)
 *   so the installed app opens without a network connection. Development
 *   never registers it: a cached dev bundle would hide code changes.
 * - When the installed app is used to open a file (file_handlers in
 *   manifest.webmanifest: .acs.json, MIDI, MusicXML), the file is opened as if
 *   picked with the Open button.
 */

interface LaunchParams {
  files?: { getFile(): Promise<File> }[];
}
declare global {
  interface Window {
    launchQueue?: { setConsumer(consumer: (params: LaunchParams) => void): void };
  }
}

export function setUpInstalledApp(): void {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((err) => {
        console.warn('Offline cache unavailable', err);
      });
    });
  }

  window.launchQueue?.setConsumer(async (params) => {
    const handle = params.files?.[0];
    if (!handle) return;
    await openFile(await handle.getFile());
  });
}
