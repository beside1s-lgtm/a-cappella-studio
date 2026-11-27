import { create } from 'zustand';
import {
  DEFAULT_MIX,
  SYNC_OFFSET_LIMIT_MS,
  type AudioSourceMode,
  type GuideSound,
  type PlaybackMode,
  type RecordingKind,
  type TrackMix,
  type TransportState,
  type VoiceRecording,
} from '../types/playback';
import { useEditor } from './projectStore';

/**
 * UI-facing playback state. The audio engine (src/audio) reads it and pushes
 * transport changes back, but never stores timing data here: the song clock
 * lives in the engine and is polled with requestAnimationFrame, so playback
 * does not re-render React every frame.
 */
interface MixerState {
  mixes: Record<string, TrackMix>;
  recordings: Record<string, VoiceRecording>;
  mode: PlaybackMode;
  metronome: boolean;
  recordKind: RecordingKind;
  transport: TransportState;
  /** Song position (s) where playback was paused; null when not paused. */
  pausedSec: number | null;
  recordingTrackId: string | null;
  /** Live camera stream while a video take is being recorded. */
  liveStream: MediaStream | null;
  guide: GuideSound;
  guideLoading: boolean;
  spotlightTrackId: string | null;
  message: string | null;

  setVolume: (trackId: string, volume: number) => void;
  toggleMute: (trackId: string) => void;
  toggleSolo: (trackId: string) => void;
  setSource: (trackId: string, source: AudioSourceMode) => void;
  setMode: (mode: PlaybackMode) => void;
  toggleMetronome: () => void;
  setRecordKind: (kind: RecordingKind) => void;
  setOffset: (trackId: string, offsetMs: number) => void;
  /** Stores a new take, revoking the previous take's object URL. */
  putRecording: (rec: VoiceRecording) => void;
  removeRecording: (trackId: string) => void;
  setSpotlight: (trackId: string | null) => void;
  setMessage: (message: string | null) => void;
}

export function mixOf(s: Pick<MixerState, 'mixes'>, trackId: string): TrackMix {
  return s.mixes[trackId] ?? DEFAULT_MIX;
}

function revoke(rec: VoiceRecording | undefined) {
  if (rec?.videoUrl) URL.revokeObjectURL(rec.videoUrl);
}

export const useMixer = create<MixerState>()((set, get) => {
  const patchMix = (trackId: string, patch: Partial<TrackMix>) =>
    set((s) => ({ mixes: { ...s.mixes, [trackId]: { ...mixOf(s, trackId), ...patch } } }));

  return {
    mixes: {},
    recordings: {},
    mode: 'all',
    metronome: false,
    recordKind: 'audio',
    transport: 'stopped',
    pausedSec: null,
    recordingTrackId: null,
    liveStream: null,
    guide: { kind: 'synth' },
    guideLoading: false,
    spotlightTrackId: null,
    message: null,

    setVolume: (trackId, volume) => patchMix(trackId, { volume: Math.max(0, Math.min(1, volume)) }),
    toggleMute: (trackId) => patchMix(trackId, { muted: !mixOf(get(), trackId).muted }),
    toggleSolo: (trackId) => patchMix(trackId, { solo: !mixOf(get(), trackId).solo }),
    setSource: (trackId, source) => {
      if (source === 'recording' && !get().recordings[trackId]) return;
      patchMix(trackId, { source });
    },
    setMode: (mode) => set({ mode }),
    toggleMetronome: () => set((s) => ({ metronome: !s.metronome })),
    setRecordKind: (recordKind) => set({ recordKind }),

    setOffset: (trackId, offsetMs) => {
      const rec = get().recordings[trackId];
      if (!rec) return;
      const clamped = Math.max(-SYNC_OFFSET_LIMIT_MS, Math.min(SYNC_OFFSET_LIMIT_MS, Math.round(offsetMs)));
      set((s) => ({ recordings: { ...s.recordings, [trackId]: { ...rec, offsetMs: clamped } } }));
    },

    putRecording: (rec) => {
      revoke(get().recordings[rec.trackId]);
      set((s) => ({ recordings: { ...s.recordings, [rec.trackId]: rec } }));
      patchMix(rec.trackId, { source: 'recording' });
    },

    removeRecording: (trackId) => {
      const s = get();
      revoke(s.recordings[trackId]);
      const recordings = { ...s.recordings };
      delete recordings[trackId];
      set({ recordings, spotlightTrackId: s.spotlightTrackId === trackId ? null : s.spotlightTrackId });
      patchMix(trackId, { source: 'midi' });
    },

    setSpotlight: (spotlightTrackId) => set({ spotlightTrackId }),
    setMessage: (message) => set({ message }),
  };
});

/**
 * When a voice is deleted from the score, release its take immediately
 * (object URL included) and drop its mixer settings.
 */
useEditor.subscribe((state, prev) => {
  if (state.project.tracks === prev.project.tracks) return;
  const alive = new Set(state.project.tracks.map((t) => t.id));
  const m = useMixer.getState();
  const goneRecs = Object.keys(m.recordings).filter((id) => !alive.has(id));
  const goneMixes = Object.keys(m.mixes).filter((id) => !alive.has(id));
  if (!goneRecs.length && !goneMixes.length) return;
  const recordings = { ...m.recordings };
  for (const id of goneRecs) {
    revoke(recordings[id]);
    delete recordings[id];
  }
  const mixes = { ...m.mixes };
  for (const id of goneMixes) delete mixes[id];
  useMixer.setState({
    recordings,
    mixes,
    spotlightTrackId: m.spotlightTrackId && alive.has(m.spotlightTrackId) ? m.spotlightTrackId : null,
  });
});

/**
 * Whether a voice is heard, given the playback mode and Solo / Mute buttons.
 * The voice being recorded is always silent so the singer is not doubled.
 */
export function isAudible(
  trackId: string,
  s: Pick<MixerState, 'mixes' | 'mode' | 'recordingTrackId'>,
  activeTrackId: string,
  trackIds: string[],
): boolean {
  if (s.recordingTrackId === trackId) return false;
  if (s.mode === 'solo') return trackId === activeTrackId;
  const anySolo = trackIds.some((id) => mixOf(s, id).solo);
  const mix = mixOf(s, trackId);
  const base = !mix.muted && (!anySolo || mix.solo);
  if (s.mode === 'practice') return base && trackId !== activeTrackId;
  return base;
}

if (import.meta.env.DEV) {
  (window as unknown as { __mixer: typeof useMixer }).__mixer = useMixer;
}
