/**
 * Team folder (shared song folder) models.
 *
 * A song folder holds the project file, one recording per voice ("part slot")
 * and a manifest that says which file belongs to which voice. Everything here
 * is separate from the score model and from the playback store: voices are
 * referenced by VoiceTrack.id only, and takes enter the session through the
 * existing useMixer.putRecording action.
 */

export type StorageProvider = 'bridge' | 'local';

/** Where the current song's shared folder lives. Kept per song in this browser. */
export interface DriveFolderConfig {
  provider: StorageProvider;
  /** Google Drive folder id (bridge) or the bundle file name (local). */
  folderId: string;
  /** Apps Script web app address (bridge only). */
  bridgeUrl?: string;
  /** Optional team key the bridge checks (bridge only). */
  teamKey?: string;
  connectedAt: number;
}

export interface SharedFileRef {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
}

/** One voice's current recording in the folder. */
export interface SharedPartSlot {
  trackId: string;
  /** Voice name at upload time, used to match voices when ids differ (local bundles). */
  voiceName: string;
  /** Who sang it (free text nickname). */
  nickname: string;
  kind: 'audio' | 'video';
  audio: SharedFileRef;
  video?: SharedFileRef;
  durationSec: number;
  startSongSec: number;
  latencyMs: number;
  offsetMs: number;
  /** Increases by one on every replacement; used to sync only what changed. */
  revision: number;
  /** ISO time of the upload. */
  updatedAt: string;
}

export const MANIFEST_FORMAT = 'acappella-studio-folder';
export const MANIFEST_VERSION = 1;
export const MANIFEST_FILE = 'acappella-folder.json';
export const PROJECT_FILE = 'project.acs.json';

export interface FolderManifest {
  format: typeof MANIFEST_FORMAT;
  version: number;
  updatedAt: string;
  /** The shared score (project file). Absent until someone puts the song in the folder. */
  project?: SharedFileRef & { title: string; projectId: string; updatedAt: string };
  slots: Record<string, SharedPartSlot>;
}

export function emptyManifest(): FolderManifest {
  return { format: MANIFEST_FORMAT, version: MANIFEST_VERSION, updatedAt: new Date(0).toISOString(), slots: {} };
}

/** Recording metadata sent with an upload; file refs and revision are filled by the store. */
export interface PartUpload {
  trackId: string;
  voiceName: string;
  nickname: string;
  kind: 'audio' | 'video';
  audio: { blob: Blob; mimeType: string; name: string };
  video?: { blob: Blob; mimeType: string; name: string };
  durationSec: number;
  startSongSec: number;
  latencyMs: number;
  offsetMs: number;
}

export interface FolderSnapshot {
  folderName: string;
  manifest: FolderManifest;
}

export type TransferProgress = (fraction: number) => void;

/**
 * Storage adapter: the only code that talks to a folder. Implementations must
 * not touch the audio engine or the stores; the folder store drives them.
 */
export interface StorageAdapter {
  readonly provider: StorageProvider;
  /** Reads the folder name and manifest (an empty manifest when the folder is new). */
  snapshot(signal?: AbortSignal): Promise<FolderSnapshot>;
  readFile(ref: SharedFileRef, onProgress?: TransferProgress, signal?: AbortSignal): Promise<Blob>;
  /** Creates or replaces the shared project file. Returns the updated manifest. */
  writeProject(text: string, meta: { title: string; projectId: string }, onProgress?: TransferProgress): Promise<FolderManifest>;
  /** Creates or replaces one voice's recording. Returns the updated manifest. */
  uploadPart(part: PartUpload, onProgress?: TransferProgress): Promise<FolderManifest>;
  /** Whether uploads go to a shared place (false for the local file fallback). */
  readonly canUpload: boolean;
}

/**
 * Error codes shown to the user as plain-language advice (see FolderDialog).
 * bad_link   - the text is not a folder link, folder key or invite code
 * not_folder - a link to a file or document, not a folder
 * no_bridge  - Drive folder given but no team connection address yet
 * bad_bridge - the connection address does not answer like our bridge
 * not_found  - folder missing, or not shared with the bridge owner
 * no_access  - the bridge owner cannot edit the folder
 * key        - team key does not match
 * busy       - someone else is uploading right now
 * too_large  - recording too large for one upload
 * network    - offline or timed out
 * format     - folder content is damaged or from a newer app
 */
export type StorageErrorCode =
  | 'bad_link'
  | 'not_folder'
  | 'no_bridge'
  | 'bad_bridge'
  | 'not_found'
  | 'no_access'
  | 'key'
  | 'busy'
  | 'too_large'
  | 'network'
  | 'format'
  | 'cancelled';

export class StorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    detail = '',
  ) {
    super(detail || code);
  }
  /** Worth offering a retry button. */
  get retryable(): boolean {
    return this.code === 'network' || this.code === 'busy';
  }
}
