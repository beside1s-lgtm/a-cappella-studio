/**
 * Stage 2 playback / recording state.
 *
 * Deliberately separate from the score model (src/types/score.ts): nothing here
 * changes VoiceTrack, Measure or NoteEvent. Everything is keyed by VoiceTrack.id.
 * Recordings hold Blobs and object URLs, so they are runtime-only and are not
 * written to the project file or autosave.
 */

/** Which source a voice plays back from. */
export type AudioSourceMode = 'midi' | 'recording';

/**
 * all      - every voice, honouring per-voice Solo / Mute
 * solo     - only the selected (active) voice
 * practice - everything except the selected voice ("minus one")
 */
export type PlaybackMode = 'all' | 'solo' | 'practice';

export type RecordingKind = 'audio' | 'video';

export type TransportState = 'stopped' | 'starting' | 'countIn' | 'playing' | 'recording' | 'saving';

export interface TrackMix {
  /** 0..1 */
  volume: number;
  muted: boolean;
  solo: boolean;
  source: AudioSourceMode;
}

export const DEFAULT_MIX: TrackMix = { volume: 0.8, muted: false, solo: false, source: 'midi' };

export const SYNC_OFFSET_LIMIT_MS = 500;

export interface VoiceRecording {
  id: string;
  trackId: string;
  kind: RecordingKind;
  /** Audio-only take used for sample-accurate playback through Web Audio. */
  audioBlob: Blob;
  audioMimeType: string;
  /** Present for video takes; shown muted in the choir grid. */
  videoBlob?: Blob;
  videoMimeType?: string;
  /** Object URL for videoBlob. Must be revoked when the take is replaced or removed. */
  videoUrl?: string;
  durationSec: number;
  /** Song time (seconds) that corresponds to t = 0 of the take. Negative when it began in the count-in. */
  startSongSec: number;
  /** Measured device round-trip latency, subtracted automatically. */
  latencyMs: number;
  /** User sync offset, -500..+500 ms. Positive plays the take later. */
  offsetMs: number;
  createdAt: number;
  /** Shown in the take list instead of the number, e.g. the team member who sent it. */
  label?: string;
  /** Where the take came from (e.g. "submission:<memberId>"); a new take with the same origin replaces the old one. */
  origin?: string;
}

/** Takes kept per voice (the one in use plus earlier ones). Older ones are dropped beyond this. */
export const MAX_TAKES_PER_VOICE = 10;

/** Song time at which the take's t = 0 is heard. */
export function recordingAlignSec(r: Pick<VoiceRecording, 'startSongSec' | 'latencyMs' | 'offsetMs'>): number {
  return r.startSongSec - r.latencyMs / 1000 + r.offsetMs / 1000;
}

export interface SoundFontPresetInfo {
  index: number;
  name: string;
  bank: number;
  program: number;
}

export type GuideSound =
  | { kind: 'synth' }
  | { kind: 'soundfont'; name: string; presets: SoundFontPresetInfo[]; presetIndex: number };
