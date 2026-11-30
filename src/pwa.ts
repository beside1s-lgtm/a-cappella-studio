import { openFile } from './store/fileActions';
import { useMixer } from './store/mixerStore';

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
    let reloading = false;
    let prevController = navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      const had = !!prevController;
      prevController = navigator.serviceWorker.controller;
      if (!had || reloading) return;
      // Avoid interrupting active playback or recording; the new worker takes over on the next reload.
      if (useMixer.getState().transport !== 'stopped') return;
      reloading = true;
      location.reload();
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' })
        .then((reg) => {
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') void reg.update();
          });
        })
        .catch((err) => {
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
