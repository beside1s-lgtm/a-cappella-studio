/**
 * Corrected take audio, derived from the original (which is never modified).
 * Keyed by track; `recordingId` ties an entry to one specific take so a
 * re-recorded voice never plays a stale correction.
 */
export interface ProcessedTake {
  recordingId: string;
  key: string;
  buffer: AudioBuffer;
}

const cache = new Map<string, ProcessedTake>();
const listeners = new Set<(trackId: string) => void>();

export const processedCache = {
  get(trackId: string): ProcessedTake | undefined {
    return cache.get(trackId);
  },
  set(trackId: string, entry: ProcessedTake) {
    cache.set(trackId, entry);
    listeners.forEach((l) => l(trackId));
  },
  delete(trackId: string) {
    if (cache.delete(trackId)) listeners.forEach((l) => l(trackId));
  },
  keys(): string[] {
    return [...cache.keys()];
  },
  subscribe(fn: (trackId: string) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
