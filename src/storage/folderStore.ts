import { create } from 'zustand';
import { useEditor } from '../store/projectStore';
import { useMixer } from '../store/mixerStore';
import { parseProject, serializeProject } from '../lib/persistence';
import { uid } from '../lib/factory';
import { SYNC_OFFSET_LIMIT_MS, type VoiceRecording } from '../types/playback';
import { t as tr } from '../i18n';
import { BRIDGE_MAX_UPLOAD_BYTES, BridgeAdapter } from './bridgeAdapter';
import { LocalBundleAdapter } from './localAdapter';
import { parseFolderInput } from './folderLink';
import {
  StorageError,
  type DriveFolderConfig,
  type FolderManifest,
  type SharedPartSlot,
  type StorageAdapter,
  type StorageErrorCode,
} from './types';

/**
 * Team folder state and sync. Talks to folders only through a StorageAdapter
 * and to the session only through public store actions (loadProject,
 * putRecording, removeRecording). It never touches the audio engine's timing
 * loop; the dialog starts recordings through the normal engine API.
 *
 * Sync rule: a slot is downloaded only when its revision or file differs from
 * what this browser last applied, so a refresh with nothing new transfers
 * nothing but the manifest.
 */

const STORE_KEY = 'acs.teamFolder.v1';

interface Saved {
  /** Folder per song (ScoreProject.id). */
  folders: Record<string, DriveFolderConfig>;
  /** My part per song. */
  myParts: Record<string, string>;
  bridgeUrl: string;
  teamKey: string;
  nickname: string;
}

function loadSaved(): Saved {
  const empty: Saved = { folders: {}, myParts: {}, bridgeUrl: '', teamKey: '', nickname: '' };
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<Saved> | null;
    if (!raw || typeof raw !== 'object') return empty;
    return {
      folders: typeof raw.folders === 'object' && raw.folders ? raw.folders : {},
      myParts: typeof raw.myParts === 'object' && raw.myParts ? raw.myParts : {},
      bridgeUrl: typeof raw.bridgeUrl === 'string' ? raw.bridgeUrl : '',
      teamKey: typeof raw.teamKey === 'string' ? raw.teamKey : '',
      nickname: typeof raw.nickname === 'string' ? raw.nickname : '',
    };
  } catch {
    return empty;
  }
}

function persist(patch: (s: Saved) => void) {
  const s = loadSaved();
  patch(s);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    /* storage blocked: settings last for this tab only */
  }
}

export interface SlotTransfer {
  dir: 'up' | 'down';
  value: number;
}

export interface FolderFailure {
  code: StorageErrorCode;
  detail: string;
  /** What a retry repeats. */
  retry: { kind: 'connect' } | { kind: 'download'; trackId: string } | { kind: 'upload'; trackId: string } | { kind: 'project' };
}

interface Applied {
  revision: number;
  fileId: string;
  /** Mixer take id created from this slot (or the take that was uploaded). */
  takeId: string;
}

/**
 * needScore  - the folder holds a different song; load its score to continue
 * emptyFolder - the folder has no score yet; put this song in it
 */
export type ScoreState = 'ok' | 'needScore' | 'emptyFolder';

interface FolderState {
  config: DriveFolderConfig | null;
  status: 'idle' | 'connecting' | 'syncing' | 'ready';
  folderName: string;
  manifest: FolderManifest | null;
  scoreState: ScoreState;
  failure: FolderFailure | null;
  /** Per-voice failures (download or upload), each with its own retry. */
  slotFailures: Record<string, FolderFailure>;
  transfers: Record<string, SlotTransfer>;
  /** Per-voice notices after an upload (video_skipped: sent as audio only). */
  notes: Record<string, 'video_skipped' | null>;
  applied: Record<string, Applied>;
  /** Folder voices that matched no voice of this song (local bundles). */
  unmatched: number;
  lastSyncAt: number | null;
  bridgeUrl: string;
  teamKey: string;
  nickname: string;
  myTrackId: string | null;

  setNickname: (name: string) => void;
  setMyTrack: (trackId: string) => void;
  setBridge: (url: string, key?: string) => void;
  connect: (input: string) => Promise<void>;
  openLocalBundle: (file: File) => Promise<void>;
  refresh: () => Promise<void>;
  loadFolderScore: () => Promise<void>;
  pushScore: () => Promise<void>;
  upload: (trackId: string) => Promise<void>;
  retry: (f: FolderFailure) => Promise<void>;
  disconnect: () => void;
  /** Reconnects to the folder saved for the current song, if any. */
  resume: () => Promise<void>;
}

let adapter: StorageAdapter | null = null;
/** Aborts in-flight reads when the folder changes. */
let reads: AbortController | null = null;
/** What each folder delivered, kept after Disconnect so reconnecting does not mistake those takes for new ones. */
const appliedByFolder = new Map<string, Record<string, Applied>>();

const saved = loadSaved();

function toFailure(err: unknown, retry: FolderFailure['retry']): FolderFailure {
  if (err instanceof StorageError) return { code: err.code, detail: err.message, retry };
  return { code: 'network', detail: (err as Error)?.message ?? String(err), retry };
}

function findTrackId(slot: SharedPartSlot): string | null {
  const tracks = useEditor.getState().project.tracks;
  if (tracks.some((t) => t.id === slot.trackId)) return slot.trackId;
  // Local bundles from another copy of the song: match by voice name.
  const name = slot.voiceName.trim().toLowerCase();
  if (!name) return null;
  return tracks.find((t) => t.name.trim().toLowerCase() === name)?.id ?? null;
}

const mediaExt = (mime: string) =>
  /webm/.test(mime) ? 'webm' : /ogg/.test(mime) ? 'ogg' : /mp4|m4a|aac/.test(mime) ? 'mp4' : /wav/.test(mime) ? 'wav' : 'bin';

export const useFolder = create<FolderState>()((set, get) => {
  const setTransfer = (trackId: string, t: SlotTransfer | null) =>
    set((s) => {
      const transfers = { ...s.transfers };
      if (t) transfers[trackId] = t;
      else delete transfers[trackId];
      return { transfers };
    });
  const setSlotFailure = (trackId: string, f: FolderFailure | null) =>
    set((s) => {
      const slotFailures = { ...s.slotFailures };
      if (f) slotFailures[trackId] = f;
      else delete slotFailures[trackId];
      return { slotFailures };
    });

  /** Removes takes that came from the folder and are still unchanged (folder switch). */
  const releaseFolderTakes = () => {
    const m = useMixer.getState();
    for (const [trackId, a] of Object.entries(get().applied)) {
      if (m.recordings[trackId]?.id === a.takeId) useMixer.getState().removeRecording(trackId);
    }
    set({ applied: {}, transfers: {}, slotFailures: {} });
  };

  const scoreStateFor = (manifest: FolderManifest): ScoreState => {
    const p = manifest.project;
    if (!p) return 'emptyFolder';
    const project = useEditor.getState().project;
    if (p.projectId && p.projectId !== project.id) {
      // A local bundle of the same song saved elsewhere still matches by voice names.
      if (get().config?.provider === 'local' && Object.values(manifest.slots).some((s) => findTrackId(s))) return 'ok';
      return 'needScore';
    }
    return 'ok';
  };

  const downloadSlot = async (slot: SharedPartSlot, signal: AbortSignal) => {
    const trackId = findTrackId(slot);
    if (!trackId || !adapter) return;
    setSlotFailure(slot.trackId, null);
    const total = slot.audio.size + (slot.video?.size ?? 0) || 1;
    const audioShare = slot.video ? (slot.audio.size || 1) / total : 1;
    setTransfer(trackId, { dir: 'down', value: 0 });
    try {
      const audioBlob = await adapter.readFile(slot.audio, (p) => setTransfer(trackId, { dir: 'down', value: p * audioShare }), signal);
      let videoBlob: Blob | undefined;
      if (slot.video) {
        videoBlob = await adapter.readFile(
          slot.video,
          (p) => setTransfer(trackId, { dir: 'down', value: audioShare + p * (1 - audioShare) }),
          signal,
        );
      }
      if (signal.aborted) return;
      const rec: VoiceRecording = {
        id: uid('take'),
        trackId,
        kind: videoBlob ? 'video' : 'audio',
        audioBlob,
        audioMimeType: audioBlob.type || slot.audio.mimeType,
        videoBlob,
        videoMimeType: videoBlob?.type,
        // putRecording revokes the previous take's URL when this one replaces it.
        videoUrl: videoBlob ? URL.createObjectURL(videoBlob) : undefined,
        durationSec: slot.durationSec,
        startSongSec: slot.startSongSec,
        latencyMs: slot.latencyMs,
        offsetMs: Math.max(-SYNC_OFFSET_LIMIT_MS, Math.min(SYNC_OFFSET_LIMIT_MS, Math.round(slot.offsetMs))),
        createdAt: Date.parse(slot.updatedAt) || Date.now(),
      };
      useMixer.getState().putRecording(rec);
      set((s) => ({ applied: { ...s.applied, [trackId]: { revision: slot.revision, fileId: slot.audio.fileId, takeId: rec.id } } }));
    } catch (err) {
      if (err instanceof StorageError && err.code === 'cancelled') return;
      setSlotFailure(slot.trackId, toFailure(err, { kind: 'download', trackId: slot.trackId }));
    } finally {
      setTransfer(trackId, null);
    }
  };

  /** Downloads the slots that changed since the last sync (one at a time). */
  const syncSlots = async (manifest: FolderManifest, signal: AbortSignal) => {
    const s = get();
    const recordings = useMixer.getState().recordings;
    let unmatched = 0;
    const todo: SharedPartSlot[] = [];
    for (const slot of Object.values(manifest.slots)) {
      const trackId = findTrackId(slot);
      if (!trackId) {
        unmatched++;
        continue;
      }
      const a = s.applied[trackId];
      if (a && a.revision === slot.revision && a.fileId === slot.audio.fileId) continue;
      const local = recordings[trackId];
      // A take recorded here and not uploaded yet is never overwritten by the folder.
      if (local && (!a || a.takeId !== local.id)) {
        if (s.config?.provider === 'bridge') continue;
        // Local bundle: keep whichever take is newer.
        if (local.createdAt >= slot.revision) continue;
      }
      todo.push(slot);
    }
    set({ unmatched });
    for (const slot of todo) {
      if (signal.aborted) return;
      await downloadSlot(slot, signal);
    }
  };

  const applySnapshot = async (folderName: string, manifest: FolderManifest, signal: AbortSignal) => {
    const scoreState = scoreStateFor(manifest);
    set({ folderName, manifest, scoreState, status: 'syncing', failure: null });
    if (scoreState === 'ok') await syncSlots(manifest, signal);
    if (signal.aborted) return;
    set({ status: 'ready', lastSyncAt: Date.now() });
  };

  const startConnection = async (config: DriveFolderConfig, next: StorageAdapter) => {
    const prev = get().config;
    reads?.abort();
    reads = new AbortController();
    const signal = reads.signal;
    if (prev && (prev.folderId !== config.folderId || prev.provider !== config.provider)) releaseFolderTakes();
    if (!prev && appliedByFolder.has(config.folderId)) set({ applied: appliedByFolder.get(config.folderId)! });
    adapter = next;
    set({ config, status: 'connecting', failure: null, folderName: '', manifest: null });
    try {
      if (next instanceof BridgeAdapter && config.bridgeUrl) await BridgeAdapter.ping(config.bridgeUrl, signal);
      const snap = await next.snapshot(signal);
      if (signal.aborted) return;
      if (config.provider === 'bridge') persist((s) => void (s.folders[useEditor.getState().project.id] = config));
      await applySnapshot(snap.folderName, snap.manifest, signal);
    } catch (err) {
      if (err instanceof StorageError && err.code === 'cancelled') return;
      adapter = null;
      set({ status: 'idle', config: null, failure: toFailure(err, { kind: 'connect' }) });
    }
  };

  const ensureProjectInFolder = async (): Promise<FolderManifest> => {
    if (!adapter) throw new StorageError('no_bridge');
    const project = useEditor.getState().project;
    const manifest = await adapter.writeProject(serializeProject(project), { title: project.title, projectId: project.id });
    set({ manifest, scoreState: 'ok' });
    return manifest;
  };

  return {
    config: null,
    status: 'idle',
    folderName: '',
    manifest: null,
    scoreState: 'ok',
    failure: null,
    slotFailures: {},
    transfers: {},
    notes: {},
    applied: {},
    unmatched: 0,
    lastSyncAt: null,
    bridgeUrl: saved.bridgeUrl,
    teamKey: saved.teamKey,
    nickname: saved.nickname,
    myTrackId: null,

    setNickname: (nickname) => {
      const v = nickname.slice(0, 40);
      set({ nickname: v });
      persist((s) => void (s.nickname = v));
    },

    setMyTrack: (trackId) => {
      set({ myTrackId: trackId });
      persist((s) => void (s.myParts[useEditor.getState().project.id] = trackId));
    },

    setBridge: (url, key) => {
      set({ bridgeUrl: url, teamKey: key ?? get().teamKey });
      persist((s) => {
        s.bridgeUrl = url;
        if (key !== undefined) s.teamKey = key;
      });
    },

    connect: async (input) => {
      let parsed;
      try {
        parsed = parseFolderInput(input);
      } catch (err) {
        set({ failure: toFailure(err, { kind: 'connect' }) });
        return;
      }
      if (parsed.bridgeUrl) get().setBridge(parsed.bridgeUrl, parsed.teamKey ?? get().teamKey);
      else if (parsed.teamKey !== undefined) get().setBridge(get().bridgeUrl, parsed.teamKey);
      if (!parsed.folderId) {
        // Only the connection address was pasted: keep it and ask for the folder.
        set({ failure: { code: 'bad_link', detail: 'address saved, folder missing', retry: { kind: 'connect' } } });
        return;
      }
      const { bridgeUrl, teamKey } = get();
      if (!bridgeUrl) {
        set({
          failure: { code: 'no_bridge', detail: '', retry: { kind: 'connect' } },
          config: null,
        });
        // Remember the folder so it connects once the address is entered.
        persist((s) => void (s.folders[useEditor.getState().project.id] = { provider: 'bridge', folderId: parsed.folderId!, connectedAt: Date.now() }));
        return;
      }
      const config: DriveFolderConfig = { provider: 'bridge', folderId: parsed.folderId, bridgeUrl, teamKey, connectedAt: Date.now() };
      await startConnection(config, new BridgeAdapter(bridgeUrl, parsed.folderId, teamKey));
    },

    openLocalBundle: async (file) => {
      let local: LocalBundleAdapter;
      try {
        local = await LocalBundleAdapter.open(file);
      } catch (err) {
        set({ failure: toFailure(err, { kind: 'connect' }) });
        return;
      }
      await startConnection({ provider: 'local', folderId: file.name, connectedAt: Date.now() }, local);
    },

    refresh: async () => {
      const { config, status } = get();
      if (!adapter || !config || status === 'connecting' || status === 'syncing') return;
      if (!reads || reads.signal.aborted) reads = new AbortController();
      const signal = reads.signal;
      set({ status: 'syncing' });
      try {
        const snap = await adapter.snapshot(signal);
        await applySnapshot(snap.folderName, snap.manifest, signal);
      } catch (err) {
        if (err instanceof StorageError && err.code === 'cancelled') return;
        set({ status: 'ready', failure: toFailure(err, { kind: 'connect' }) });
      }
    },

    loadFolderScore: async () => {
      const manifest = get().manifest;
      if (!adapter || !manifest?.project) return;
      set({ status: 'syncing', failure: null });
      try {
        const text = await (await adapter.readFile(manifest.project)).text();
        const project = parseProject(text);
        // Takes of voices that do not exist in the folder's score are released by the mixer store.
        useEditor.getState().loadProject(project, tr('Opened the score from the team folder (Ctrl+Z to go back)'));
        set({ applied: {} });
        if (!reads || reads.signal.aborted) reads = new AbortController();
        await applySnapshot(get().folderName, manifest, reads.signal);
        const cfg = get().config;
        if (cfg?.provider === 'bridge') persist((s) => void (s.folders[project.id] = cfg));
      } catch (err) {
        set({ status: 'ready', failure: toFailure(err, { kind: 'connect' }) });
      }
    },

    pushScore: async () => {
      if (!adapter?.canUpload) return;
      set({ status: 'syncing', failure: null });
      try {
        await ensureProjectInFolder();
        set({ status: 'ready' });
      } catch (err) {
        set({ status: 'ready', failure: toFailure(err, { kind: 'project' }) });
      }
    },

    upload: async (trackId) => {
      const rec = useMixer.getState().recordings[trackId];
      const track = useEditor.getState().project.tracks.find((t) => t.id === trackId);
      if (!adapter?.canUpload || !rec || !track) return;
      setSlotFailure(trackId, null);
      setTransfer(trackId, { dir: 'up', value: 0 });
      try {
        // The folder needs this song's score so other devices know the voices.
        const m = get().manifest;
        if (!m?.project) await ensureProjectInFolder();
        // A video take too large for one upload goes up as audio only.
        const withVideo = rec.audioBlob.size + (rec.videoBlob?.size ?? 0) <= BRIDGE_MAX_UPLOAD_BYTES;
        if (rec.videoBlob && !withVideo) set((s) => ({ notes: { ...s.notes, [trackId]: 'video_skipped' } }));
        else set((s) => ({ notes: { ...s.notes, [trackId]: null } }));
        const manifest = await adapter.uploadPart(
          {
            trackId,
            voiceName: track.name,
            nickname: get().nickname.trim(),
            kind: rec.videoBlob && withVideo ? 'video' : 'audio',
            audio: { blob: rec.audioBlob, mimeType: rec.audioMimeType, name: `part_${trackId}_audio.${mediaExt(rec.audioMimeType)}` },
            video: rec.videoBlob && withVideo
              ? {
                  blob: rec.videoBlob,
                  mimeType: rec.videoMimeType ?? rec.videoBlob.type,
                  name: `part_${trackId}_video.${mediaExt(rec.videoMimeType ?? rec.videoBlob.type)}`,
                }
              : undefined,
            durationSec: rec.durationSec,
            startSongSec: rec.startSongSec,
            latencyMs: rec.latencyMs,
            offsetMs: rec.offsetMs,
          },
          (p) => setTransfer(trackId, { dir: 'up', value: p }),
        );
        const slot = manifest.slots[trackId];
        set((s) => ({
          manifest,
          lastSyncAt: Date.now(),
          applied: slot ? { ...s.applied, [trackId]: { revision: slot.revision, fileId: slot.audio.fileId, takeId: rec.id } } : s.applied,
        }));
      } catch (err) {
        setSlotFailure(trackId, toFailure(err, { kind: 'upload', trackId }));
      } finally {
        setTransfer(trackId, null);
      }
    },

    retry: async (f) => {
      if (f.retry.kind === 'upload') return get().upload(f.retry.trackId);
      if (f.retry.kind === 'project') return get().pushScore();
      if (f.retry.kind === 'download') {
        const slot = get().manifest?.slots[f.retry.trackId];
        if (!slot) return;
        if (!reads || reads.signal.aborted) reads = new AbortController();
        return downloadSlot(slot, reads.signal);
      }
      const cfg = get().config;
      if (cfg && adapter) return get().refresh();
      return get().resume();
    },

    disconnect: () => {
      reads?.abort();
      reads = null;
      const cfg = get().config;
      adapter = null;
      if (cfg) appliedByFolder.set(cfg.folderId, get().applied);
      if (cfg?.provider === 'bridge') persist((s) => void delete s.folders[useEditor.getState().project.id]);
      // Takes stay in the session (they are ordinary takes now); only the link is dropped.
      set({ config: null, status: 'idle', manifest: null, folderName: '', failure: null, slotFailures: {}, transfers: {}, applied: {} });
    },

    resume: async () => {
      const s = loadSaved();
      const projectId = useEditor.getState().project.id;
      const mine = s.myParts[projectId];
      if (mine && useEditor.getState().project.tracks.some((t) => t.id === mine)) set({ myTrackId: mine });
      const cfg = s.folders[projectId];
      if (!cfg || get().config) return;
      const bridgeUrl = cfg.bridgeUrl || s.bridgeUrl;
      if (!bridgeUrl) return;
      const teamKey = cfg.teamKey ?? s.teamKey;
      await startConnection({ ...cfg, bridgeUrl, teamKey }, new BridgeAdapter(bridgeUrl, cfg.folderId, teamKey));
    },
  };
});

/**
 * Opening another song drops the link to the previous song's folder (its
 * takes are handled by the mixer store) and reconnects to the folder saved
 * for the new song, if any. Loading the folder's own score keeps the link.
 */
useEditor.subscribe((state, prev) => {
  if (state.project.id === prev.project.id) return;
  const f = useFolder.getState();
  if (f.config && f.manifest?.project?.projectId === state.project.id) return;
  if (f.config?.provider === 'local') return;
  reads?.abort();
  reads = null;
  adapter = null;
  useFolder.setState({ config: null, status: 'idle', manifest: null, folderName: '', failure: null, slotFailures: {}, transfers: {}, applied: {}, myTrackId: null });
  void f.resume();
});

/** Whether the voice's current take still needs uploading. */
export function needsUpload(trackId: string, applied: Record<string, Applied>, recordings: Record<string, VoiceRecording>): boolean {
  const rec = recordings[trackId];
  return !!rec && applied[trackId]?.takeId !== rec.id;
}

if (import.meta.env.DEV) {
  (window as unknown as { __folder: typeof useFolder }).__folder = useFolder;
}
