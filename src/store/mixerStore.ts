import { create } from 'zustand';
import {
  DEFAULT_MIX,
  MAX_TAKES_PER_VOICE,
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
  /** The take each voice plays (one per voice). */
  recordings: Record<string, VoiceRecording>;
  /** Earlier takes of each voice kept for choosing, oldest first. Never includes the one in use. */
  otherTakes: Record<string, VoiceRecording[]>;
  mode: PlaybackMode;
  metronome: boolean;
  loopStartBar: number | null;
  loopEndBar: number | null;
  loopRepeatCount: number;
  /** Extra microphone/Bluetooth latency compensation in ms (0..300) for live & take grading. */
  liveSyncOffsetMs: number;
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
  setLoopRange: (startBar: number | null, endBar: number | null, repeatCount: number) => void;
  setLiveSyncOffsetMs: (ms: number, deviceKey?: string) => void;
  applyDeviceSyncOffset: (deviceKey: string) => void;
  setRecordKind: (kind: RecordingKind) => void;
  setOffset: (trackId: string, offsetMs: number) => void;
  /**
   * Stores a new take and makes it the one in use. The previous take is kept
   * in otherTakes (unless it has the same origin, then it is replaced).
   */
  putRecording: (rec: VoiceRecording) => void;
  /** Uses another kept take of the voice. */
  chooseTake: (trackId: string, takeId: string) => void;
  /** Deletes one take; deleting the one in use switches to the newest remaining take. */
  removeTake: (trackId: string, takeId: string) => void;
  /** Deletes the take in use (the newest remaining take takes over). */
  removeRecording: (trackId: string) => void;
  /** Deletes every take of every voice. */
  clearTakes: () => void;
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
    otherTakes: {},
    mode: 'all',
    metronome: false,
    loopStartBar: null,
    loopEndBar: null,
    loopRepeatCount: 1,
    liveSyncOffsetMs: (() => {
      try {
        const v = Number(localStorage.getItem('sss.liveSyncOffsetMs'));
        return Number.isFinite(v) ? Math.max(-200, Math.min(500, Math.round(v))) : 0;
      } catch {
        return 0;
      }
    })(),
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
    setLoopRange: (loopStartBar, loopEndBar, loopRepeatCount) =>
      set({
        loopStartBar,
        loopEndBar,
        loopRepeatCount: loopRepeatCount === 0 ? 0 : Math.max(1, Math.min(99, Math.round(loopRepeatCount))),
      }),
    setLiveSyncOffsetMs: (ms, deviceKey) => {
      const clamped = Math.max(-200, Math.min(500, Math.round(ms)));
      try {
        localStorage.setItem('sss.liveSyncOffsetMs', String(clamped));
        if (deviceKey) {
          const map = JSON.parse(localStorage.getItem('sss.liveSyncByDevice.v1') ?? '{}') as Record<string, number>;
          map[deviceKey] = clamped;
          localStorage.setItem('sss.liveSyncByDevice.v1', JSON.stringify(map));
        }
      } catch {
        /* ignore */
      }
      set({ liveSyncOffsetMs: clamped });
    },
    applyDeviceSyncOffset: (deviceKey) => {
      try {
        const map = JSON.parse(localStorage.getItem('sss.liveSyncByDevice.v1') ?? '{}') as Record<string, number>;
        const saved = map[deviceKey];
        if (typeof saved === 'number' && Number.isFinite(saved)) {
          const clamped = Math.max(-200, Math.min(500, Math.round(saved)));
          localStorage.setItem('sss.liveSyncOffsetMs', String(clamped));
          set({ liveSyncOffsetMs: clamped });
        }
      } catch {
        /* ignore */
      }
    },
    setRecordKind: (recordKind) => set({ recordKind }),

    setOffset: (trackId, offsetMs) => {
      const rec = get().recordings[trackId];
      if (!rec) return;
      const clamped = Math.max(-SYNC_OFFSET_LIMIT_MS, Math.min(SYNC_OFFSET_LIMIT_MS, Math.round(offsetMs)));
      set((s) => ({ recordings: { ...s.recordings, [trackId]: { ...rec, offsetMs: clamped } } }));
    },

    putRecording: (rec) => {
      const s = get();
      const id = rec.trackId;
      const prev = s.recordings[id];
      const same = (r: VoiceRecording) => !!rec.origin && r.origin === rec.origin;
      let others = s.otherTakes[id] ?? [];
      others.filter(same).forEach(revoke);
      others = others.filter((r) => !same(r));
      if (prev) {
        if (same(prev)) revoke(prev);
        else others = [...others, prev].sort((a, b) => a.createdAt - b.createdAt);
      }
      while (others.length > MAX_TAKES_PER_VOICE - 1) revoke(others.shift());
      set({ recordings: { ...s.recordings, [id]: rec }, otherTakes: { ...s.otherTakes, [id]: others } });
      patchMix(id, { source: 'recording' });
    },

    chooseTake: (trackId, takeId) => {
      const s = get();
      const others = s.otherTakes[trackId] ?? [];
      const next = others.find((r) => r.id === takeId);
      if (!next) return;
      const prev = s.recordings[trackId];
      const rest = others.filter((r) => r !== next);
      if (prev) rest.push(prev);
      rest.sort((a, b) => a.createdAt - b.createdAt);
      set({ recordings: { ...s.recordings, [trackId]: next }, otherTakes: { ...s.otherTakes, [trackId]: rest } });
      patchMix(trackId, { source: 'recording' });
    },

    removeTake: (trackId, takeId) => {
      const s = get();
      const others = s.otherTakes[trackId] ?? [];
      const gone = others.find((r) => r.id === takeId);
      if (gone) {
        revoke(gone);
        set({ otherTakes: { ...s.otherTakes, [trackId]: others.filter((r) => r !== gone) } });
      } else if (s.recordings[trackId]?.id === takeId) {
        get().removeRecording(trackId);
      }
    },

    removeRecording: (trackId) => {
      const s = get();
      revoke(s.recordings[trackId]);
      const recordings = { ...s.recordings };
      const others = [...(s.otherTakes[trackId] ?? [])];
      const next = others.pop();
      if (next) recordings[trackId] = next;
      else delete recordings[trackId];
      set({
        recordings,
        otherTakes: { ...s.otherTakes, [trackId]: others },
        spotlightTrackId: s.spotlightTrackId === trackId && !next ? null : s.spotlightTrackId,
      });
      if (!next) patchMix(trackId, { source: 'midi' });
    },

    clearTakes: () => {
      const s = get();
      for (const r of Object.values(s.recordings)) revoke(r);
      for (const list of Object.values(s.otherTakes)) for (const r of list) revoke(r);
      const mixes = Object.fromEntries(Object.entries(s.mixes).map(([k, v]) => [k, { ...v, source: 'midi' as const }]));
      set({ recordings: {}, otherTakes: {}, mixes, spotlightTrackId: null });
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
  const goneOthers = Object.keys(m.otherTakes).filter((id) => !alive.has(id));
  const goneMixes = Object.keys(m.mixes).filter((id) => !alive.has(id));
  if (!goneRecs.length && !goneOthers.length && !goneMixes.length) return;
  const recordings = { ...m.recordings };
  for (const id of goneRecs) {
    revoke(recordings[id]);
    delete recordings[id];
  }
  const otherTakes = { ...m.otherTakes };
  for (const id of goneOthers) {
    for (const r of otherTakes[id]) revoke(r);
    delete otherTakes[id];
  }
  const mixes = { ...m.mixes };
  for (const id of goneMixes) delete mixes[id];
  useMixer.setState({
    recordings,
    otherTakes,
    mixes,
    spotlightTrackId: m.spotlightTrackId && alive.has(m.spotlightTrackId) ? m.spotlightTrackId : null,
  });
});

/**
 * Whether a voice is heard, given the playback mode and Solo / Mute buttons.
 * The voice being recorded is always silent so the singer is not doubled.
 */
/** Every take of a voice, oldest first, with the one in use marked. */
export function takesOf(
  s: Pick<MixerState, 'recordings' | 'otherTakes'>,
  trackId: string,
): { rec: VoiceRecording; inUse: boolean }[] {
  const cur = s.recordings[trackId];
  const all = [...(s.otherTakes[trackId] ?? []).map((rec) => ({ rec, inUse: false }))];
  if (cur) all.push({ rec: cur, inUse: true });
  return all.sort((a, b) => a.rec.createdAt - b.rec.createdAt);
}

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
