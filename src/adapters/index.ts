/**
 * Stage 4 module boundary.
 *
 * Stage 2 (playback, overdub recording, choir grid) lives in src/audio with UI
 * state in src/store/mixerStore.ts. Stage 3 (MP3 melody extraction, harmony,
 * level matching and pitch / timing correction) lives in src/dsp,
 * src/harmony and src/arrange with UI state in src/store/toolsStore.ts.
 * Their placeholder adapters were removed. The export contract below remains
 * for stage 4 and must be plugged in without touching the score model.
 */

/** Decoded take handed to the export stage. */
export interface RecordingTake {
  id: string;
  trackId: string;
  startedAt: number;
  durationMs: number;
  sampleRate: number;
  /**
   * Raw PCM channels. Stage 2 takes decode into this shape from
   * VoiceRecording.audioBlob; stage 3 corrected audio comes from
   * dsp/processedCache (same take id).
   */
  channels: Float32Array[];
}

/* Stage 4: export ------------------------------------------------------ */

export interface WavEncoderAdapter {
  readonly available: boolean;
  encode(take: RecordingTake, bitDepth: 16 | 24 | 32): Promise<Blob>;
}

export const wavEncoder: WavEncoderAdapter = {
  available: false,
  encode: async () => {
    throw new Error('WavEncoderAdapter is not implemented yet (planned for stage 4).');
  },
};
