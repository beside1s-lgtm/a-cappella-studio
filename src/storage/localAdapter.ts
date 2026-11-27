import { readZip, type ZipEntry } from '../interop/zip';
import { parseProject } from '../lib/persistence';
import type { ScoreProject } from '../types/score';
import {
  emptyManifest,
  PROJECT_FILE,
  StorageError,
  type FolderManifest,
  type FolderSnapshot,
  type SharedPartSlot,
  type StorageAdapter,
} from './types';

/**
 * Local fallback with no server: a teammate's project bundle (.acsbundle.zip,
 * made by Export > Project bundle) is read as a read-only "folder". Its takes
 * become part slots that the folder store merges into the session voice by
 * voice, instead of replacing the whole session like Open bundle does.
 * Sharing back is done by exporting a bundle (existing interop/bundle.ts).
 */
export class LocalBundleAdapter implements StorageAdapter {
  readonly provider = 'local' as const;
  readonly canUpload = false;

  private constructor(
    private readonly fileName: string,
    private readonly entries: Map<string, ZipEntry>,
    private readonly manifest: FolderManifest,
    readonly project: ScoreProject,
  ) {}

  static async open(file: File): Promise<LocalBundleAdapter> {
    let entries: ZipEntry[];
    try {
      entries = readZip(await file.arrayBuffer());
    } catch {
      throw new StorageError('format', 'not a zip');
    }
    const byName = new Map(entries.map((e) => [e.name, e]));
    const man = byName.get('bundle.json');
    if (!man) throw new StorageError('format', 'bundle.json missing');
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(new TextDecoder().decode(await man.read())) as Record<string, unknown>;
    } catch {
      throw new StorageError('format', 'bundle.json damaged');
    }
    if (raw.format !== 'acappella-studio-bundle') throw new StorageError('format', 'not a bundle');
    const projName = typeof raw.projectFile === 'string' ? raw.projectFile : PROJECT_FILE;
    const projEntry = byName.get(projName);
    if (!projEntry) throw new StorageError('format', 'project missing');
    let project: ScoreProject;
    try {
      project = parseProject(new TextDecoder().decode(await projEntry.read()));
    } catch (err) {
      throw new StorageError('format', (err as Error).message);
    }
    const names = new Map(project.tracks.map((t) => [t.id, t.name]));
    const manifest = emptyManifest();
    const savedAt = typeof raw.savedAt === 'string' ? raw.savedAt : '';
    manifest.updatedAt = savedAt;
    manifest.project = {
      fileId: projName,
      name: projName,
      mimeType: 'application/json',
      size: 0,
      title: project.title,
      projectId: project.id,
      updatedAt: savedAt,
    };
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    for (const r of Array.isArray(raw.recordings) ? (raw.recordings as Record<string, unknown>[]) : []) {
      const audio = r?.audio as { path?: unknown; mimeType?: unknown } | undefined;
      const video = r?.video as { path?: unknown; mimeType?: unknown } | undefined;
      const trackId = typeof r?.trackId === 'string' ? r.trackId : '';
      if (!names.has(trackId) || typeof audio?.path !== 'string' || !byName.has(audio.path)) continue;
      const ref = (v: { path?: unknown; mimeType?: unknown } | undefined) =>
        v && typeof v.path === 'string' && byName.has(v.path)
          ? { fileId: v.path, name: v.path, mimeType: typeof v.mimeType === 'string' ? v.mimeType : '', size: 0 }
          : undefined;
      const createdAt = num(r.createdAt);
      const slot: SharedPartSlot = {
        trackId,
        voiceName: names.get(trackId) ?? '',
        nickname: '',
        kind: ref(video) ? 'video' : 'audio',
        audio: ref(audio)!,
        video: ref(video),
        durationSec: num(r.durationSec),
        startSongSec: num(r.startSongSec),
        latencyMs: num(r.latencyMs),
        offsetMs: num(r.offsetMs),
        // Bundles have no revision counter; the recording time orders takes instead.
        revision: createdAt,
        updatedAt: createdAt ? new Date(createdAt).toISOString() : savedAt,
      };
      manifest.slots[trackId] = slot;
    }
    return new LocalBundleAdapter(file.name, byName, manifest, project);
  }

  async snapshot(): Promise<FolderSnapshot> {
    return { folderName: this.fileName, manifest: this.manifest };
  }

  async readFile(ref: { fileId: string; mimeType: string }): Promise<Blob> {
    const e = this.entries.get(ref.fileId);
    if (!e) throw new StorageError('format', 'file missing in bundle');
    const bytes = await e.read();
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: ref.mimeType || 'application/octet-stream' });
  }

  async writeProject(): Promise<FolderManifest> {
    throw new StorageError('no_bridge', 'local bundle is read-only');
  }

  async uploadPart(): Promise<FolderManifest> {
    throw new StorageError('no_bridge', 'local bundle is read-only');
  }
}
