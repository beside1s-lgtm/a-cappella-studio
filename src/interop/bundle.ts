import { useEditor } from '../store/projectStore';
import { takesOf, useMixer } from '../store/mixerStore';
import { useTools } from '../store/toolsStore';
import { engine } from '../audio/engine';
import { uid } from '../lib/factory';
import { parseProject, serializeProject } from '../lib/persistence';
import {
  DEFAULT_MIX,
  SYNC_OFFSET_LIMIT_MS,
  type PlaybackMode,
  type TrackMix,
  type VoiceRecording,
} from '../types/playback';
import { DEFAULT_CORRECTION, DEFAULT_LEVEL, type LevelSettings, type VoiceCorrectionSettings } from '../types/dsp';
import { buildZip, readZip, type ZipEntryInput } from './zip';
import { safeName } from './download';
import { t as tr } from '../i18n';

/**
 * Project bundle for sharing between team members: one ZIP holding
 * - project.acs.json : the unchanged project file (opens with Open as well)
 * - bundle.json      : manifest (takes, sync offsets, latency, mixer and
 *                      correction settings)
 * - media/...        : original take audio and video, byte-for-byte
 * Corrected audio is not stored; it is re-rendered from the original take
 * and the stored settings after loading, which keeps the bundle lossless.
 */

const BUNDLE_FORMAT = 'acappella-studio-bundle';
const BUNDLE_VERSION = 1;
export const BUNDLE_SUFFIX = '.acsbundle.zip';

interface ManifestRecording {
  trackId: string;
  kind: 'audio' | 'video';
  audio: { path: string; mimeType: string };
  video?: { path: string; mimeType: string };
  durationSec: number;
  startSongSec: number;
  latencyMs: number;
  offsetMs: number;
  createdAt: number;
  /** false for an earlier take kept for choosing (missing in older bundles = in use). */
  inUse?: boolean;
  label?: string;
  origin?: string;
}

interface Manifest {
  format: typeof BUNDLE_FORMAT;
  version: number;
  savedAt: string;
  projectFile: string;
  recordings: ManifestRecording[];
  mixes: Record<string, TrackMix>;
  playback: { mode: PlaybackMode; metronome: boolean };
  corrections: Record<string, VoiceCorrectionSettings>;
  level: LevelSettings;
}

function extFor(mime: string, fallback: string): string {
  if (/webm/.test(mime)) return 'webm';
  if (/ogg/.test(mime)) return 'ogg';
  if (/mp4|m4a|aac/.test(mime)) return 'mp4';
  if (/wav/.test(mime)) return 'wav';
  if (/mpeg/.test(mime)) return 'mp3';
  return fallback;
}

type Progress = (label: string, value: number) => void;

export async function buildBundle(progress?: Progress): Promise<{ blob: Blob; fileName: string; takes: number }> {
  const project = useEditor.getState().project;
  const m = useMixer.getState();
  const tools = useTools.getState();
  const entries: ZipEntryInput[] = [];
  const recordings: ManifestRecording[] = [];
  project.tracks.forEach((t, i) => {
    // The take in use goes last, so an older app (which keeps the last take of a voice) uses it too.
    const takes = takesOf(m, t.id).sort((a, b) => Number(a.inUse) - Number(b.inUse));
    takes.forEach(({ rec, inUse }, k) => {
      const base = `media/${String(i + 1).padStart(2, '0')}_${safeName(t.name, 'voice')}${takes.length > 1 ? `_take${k + 1}` : ''}`;
      const audioPath = `${base}_audio.${extFor(rec.audioMimeType, 'webm')}`;
      entries.push({ name: audioPath, data: rec.audioBlob });
      let video: ManifestRecording['video'];
      if (rec.videoBlob) {
        const mime = rec.videoMimeType ?? rec.videoBlob.type ?? 'video/webm';
        video = { path: `${base}_video.${extFor(mime, 'webm')}`, mimeType: mime };
        entries.push({ name: video.path, data: rec.videoBlob });
      }
      recordings.push({
        trackId: t.id,
        kind: rec.kind,
        audio: { path: audioPath, mimeType: rec.audioMimeType },
        video,
        durationSec: rec.durationSec,
        startSongSec: rec.startSongSec,
        latencyMs: rec.latencyMs,
        offsetMs: rec.offsetMs,
        createdAt: rec.createdAt,
        inUse,
        label: rec.label,
        origin: rec.origin,
      });
    });
  });
  const alive = new Set(project.tracks.map((t) => t.id));
  const pick = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([k]) => alive.has(k)));
  const manifest: Manifest = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    savedAt: new Date().toISOString(),
    projectFile: 'project.acs.json',
    recordings,
    mixes: pick(m.mixes),
    playback: { mode: m.mode, metronome: m.metronome },
    corrections: pick(tools.corrections),
    level: tools.level,
  };
  entries.unshift(
    { name: 'bundle.json', data: new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }) },
    { name: 'project.acs.json', data: new Blob([serializeProject(project)], { type: 'application/json' }) },
  );
  const blob = await buildZip(entries, (p) => progress?.(tr('Packing project and media'), p));
  return { blob, fileName: `${safeName(project.title, 'arrangement')}${BUNDLE_SUFFIX}`, takes: recordings.length };
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const numOr = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp01 = (v: unknown, d: number) => Math.max(0, Math.min(1, numOr(v, d)));

export interface BundlePreview {
  title: string;
  voices: number;
  takes: number;
  savedAt: string;
}

export interface OpenedBundle {
  preview: BundlePreview;
  /** Applies the bundle to the session (replaces the current project and takes). */
  apply: (progress?: Progress) => Promise<{ takes: number; warnings: string[] }>;
}

/** Reads and validates a bundle without touching the session yet. */
export async function openBundle(file: File): Promise<OpenedBundle> {
  const buf = await file.arrayBuffer();
  const entries = readZip(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const manEntry = byName.get('bundle.json');
  if (!manEntry) throw new Error(tr('Not an School Score Studio project bundle (bundle.json missing)'));
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(await manEntry.read()));
  } catch {
    throw new Error(tr('bundle.json is not valid JSON'));
  }
  if (!isObj(raw) || raw.format !== BUNDLE_FORMAT) throw new Error(tr('Not an School Score Studio project bundle'));
  if (numOr(raw.version, 1) > BUNDLE_VERSION) throw new Error(tr('The bundle was made by a newer version of the app'));
  const projEntry = byName.get(typeof raw.projectFile === 'string' ? raw.projectFile : 'project.acs.json');
  if (!projEntry) throw new Error(tr('The bundle has no project file'));
  const project = parseProject(new TextDecoder().decode(await projEntry.read()));
  const trackIds = new Set(project.tracks.map((t) => t.id));
  const warnings: string[] = [];
  const recs = (Array.isArray(raw.recordings) ? raw.recordings : []).filter((r): r is ManifestRecording => {
    const ok =
      isObj(r) &&
      typeof r.trackId === 'string' &&
      trackIds.has(r.trackId) &&
      isObj(r.audio) &&
      typeof r.audio.path === 'string' &&
      byName.has(r.audio.path);
    if (!ok) warnings.push(tr('A take in the bundle did not match any voice and was skipped'));
    return ok;
  });
  const manifest = raw as unknown as Manifest;

  return {
    preview: {
      title: project.title,
      voices: project.tracks.length,
      takes: recs.length,
      savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : '',
    },
    apply: async (progress) => {
      // Stop the transport and release every current take (object URLs included) first.
      engine.halt();
      useMixer.getState().clearTakes();
      useEditor.getState().loadProject(project, tr('Opened bundle {file} (Ctrl+Z returns to the score only)', { file: file.name }));

      let done = 0;
      // Kept takes first, the one in use last: each new take becomes the one in use.
      const ordered = [...recs].sort((a, b) => Number(a.inUse !== false) - Number(b.inUse !== false) || numOr(a.createdAt, 0) - numOr(b.createdAt, 0));
      for (const r of ordered) {
        progress?.(tr('Loading takes'), done / Math.max(1, recs.length));
        const audioBytes = await byName.get(r.audio.path)!.read();
        const audioBlob = new Blob([audioBytes as Uint8Array<ArrayBuffer>], { type: r.audio.mimeType || 'audio/webm' });
        let videoBlob: Blob | undefined;
        if (r.video && byName.has(r.video.path)) {
          const vb = await byName.get(r.video.path)!.read();
          videoBlob = new Blob([vb as Uint8Array<ArrayBuffer>], { type: r.video.mimeType || 'video/webm' });
        } else if (r.video) warnings.push(tr('A video file listed in the bundle is missing; the audio was kept'));
        const rec: VoiceRecording = {
          id: uid('take'),
          trackId: r.trackId,
          kind: videoBlob ? 'video' : 'audio',
          audioBlob,
          audioMimeType: audioBlob.type,
          videoBlob,
          videoMimeType: videoBlob?.type,
          videoUrl: videoBlob ? URL.createObjectURL(videoBlob) : undefined,
          durationSec: numOr(r.durationSec, 0),
          startSongSec: numOr(r.startSongSec, 0),
          latencyMs: numOr(r.latencyMs, 0),
          offsetMs: Math.max(-SYNC_OFFSET_LIMIT_MS, Math.min(SYNC_OFFSET_LIMIT_MS, Math.round(numOr(r.offsetMs, 0)))),
          createdAt: numOr(r.createdAt, Date.now()),
          label: typeof r.label === 'string' && r.label ? r.label.slice(0, 60) : undefined,
          origin: typeof r.origin === 'string' && r.origin ? r.origin.slice(0, 120) : undefined,
        };
        useMixer.getState().putRecording(rec);
        done++;
      }

      // Mixer and correction settings, sanitised and limited to existing voices.
      const mixes: Record<string, TrackMix> = {};
      if (isObj(manifest.mixes)) {
        for (const [id, v] of Object.entries(manifest.mixes)) {
          if (!trackIds.has(id) || !isObj(v)) continue;
          const hasTake = !!useMixer.getState().recordings[id];
          mixes[id] = {
            volume: clamp01(v.volume, DEFAULT_MIX.volume),
            muted: v.muted === true,
            solo: v.solo === true,
            source: hasTake && v.source !== 'midi' ? 'recording' : 'midi',
          };
        }
      }
      const pb: Record<string, unknown> = isObj(manifest.playback) ? manifest.playback : {};
      useMixer.setState((s) => ({
        mixes: { ...s.mixes, ...mixes },
        mode: pb.mode === 'solo' || pb.mode === 'practice' ? pb.mode : 'all',
        metronome: pb.metronome === true,
      }));
      const corrections: Record<string, VoiceCorrectionSettings> = {};
      if (isObj(manifest.corrections)) {
        for (const [id, v] of Object.entries(manifest.corrections)) {
          if (!trackIds.has(id) || !isObj(v)) continue;
          corrections[id] = {
            enabled: v.enabled === true,
            pitchStrength: clamp01(v.pitchStrength, DEFAULT_CORRECTION.pitchStrength),
            timingStrength: clamp01(v.timingStrength, DEFAULT_CORRECTION.timingStrength),
          };
        }
      }
      const lv: Record<string, unknown> = isObj(manifest.level) ? manifest.level : {};
      useTools.setState({
        corrections,
        level: {
          autoLevel: typeof lv.autoLevel === 'boolean' ? lv.autoLevel : DEFAULT_LEVEL.autoLevel,
          targetDbfs: Math.max(-24, Math.min(-10, Math.round(numOr(lv.targetDbfs, DEFAULT_LEVEL.targetDbfs)))),
          limiter: typeof lv.limiter === 'boolean' ? lv.limiter : DEFAULT_LEVEL.limiter,
        },
      });
      progress?.(tr('Done'), 1);
      return { takes: done, warnings };
    },
  };
}
