import { useEditor } from '../store/projectStore';
import { useMixer } from '../store/mixerStore';
import { correctionOf, useTools } from '../store/toolsStore';
import { engine } from '../audio/engine';
import { processedCache } from '../dsp/processedCache';
import { recordingAlignSec, type VoiceRecording } from '../types/playback';
import { levelGainDb } from '../types/dsp';
import { buildZip, type ZipEntryInput } from './zip';
import { encodeWavInWorker, safeName, saveBlob } from './download';
import { t as tr } from '../i18n';

/**
 * Multitrack stem export for DAW mixing.
 *
 * Every file starts at song time 0 (bar 1 of the project), with the take's
 * measured latency and the user's sync offset applied, so all stems line up
 * when dropped at the same position in a DAW. Material sung before bar 1
 * (during the count-in) is trimmed; a take that starts later is preceded by
 * silence. Resampling uses OfflineAudioContext; WAV encoding runs in a
 * worker. Voices are processed one at a time to keep memory flat.
 */

export type StemVersion = 'raw' | 'processed';

export interface StemOptions {
  sampleRate: 44100 | 48000;
  bitDepth: 16 | 24;
  version: StemVersion;
}

export interface StemResult {
  trackId: string;
  fileName: string;
  blob: Blob;
  crc: number;
  notes: string[];
}

type Progress = (label: string, value: number) => void;

async function waitForCorrection(trackId: string, recId: string): Promise<boolean> {
  for (let i = 0; i < 600; i++) {
    const p = processedCache.get(trackId);
    if (p && p.recordingId === recId) {
      const job = useTools.getState().jobs[trackId];
      if (!job || job.status !== 'running') return true;
    }
    const job = useTools.getState().jobs[trackId];
    if (job?.status === 'error') return false;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/**
 * A voice's take as it should be heard: the original, or (processed) the
 * corrected audio and the auto-level gain where those are on. Notes describe
 * what was applied.
 */
export async function takeAudio(
  trackId: string,
  rec: VoiceRecording,
  name: string,
  version: StemVersion,
  notes: string[],
  progress?: Progress,
): Promise<{ source: AudioBuffer; gain: number }> {
  progress?.(tr('{name}: decoding', { name }), 0.05);
  let source = await engine.decodeTake(rec);
  if (!source) throw new Error(tr('{name}: the take could not be decoded', { name }));
  let gain = 1;
  if (version === 'processed') {
    const tools = useTools.getState();
    const corr = correctionOf(tools, trackId);
    if (corr.enabled && (corr.pitchStrength > 0 || corr.timingStrength > 0)) {
      progress?.(tr('{name}: waiting for correction', { name }), 0.1);
      if (await waitForCorrection(trackId, rec.id)) {
        source = processedCache.get(trackId)!.buffer;
        notes.push(tr('pitch {p}%, timing {t}%', { p: Math.round(corr.pitchStrength * 100), t: Math.round(corr.timingStrength * 100) }));
      } else {
        notes.push(tr('correction failed, original audio used'));
      }
    }
    const lv = useTools.getState().levels[trackId];
    if (useTools.getState().level.autoLevel && lv?.recordingId === rec.id) {
      const db = levelGainDb(lv, useTools.getState().level.targetDbfs);
      gain = Math.pow(10, db / 20);
      notes.push(tr('level {db} dB', { db: `${db >= 0 ? '+' : ''}${db.toFixed(1)}` }));
    }
  }
  return { source, gain };
}

export async function renderStem(trackId: string, index: number, opts: StemOptions, progress?: Progress): Promise<StemResult | null> {
  const rec: VoiceRecording | undefined = useMixer.getState().recordings[trackId];
  const track = useEditor.getState().project.tracks.find((t) => t.id === trackId);
  if (!rec || !track) return null;
  const notes: string[] = [];
  const { source, gain } = await takeAudio(trackId, rec, track.name, opts.version, notes, progress);

  const align = recordingAlignSec(rec);
  const sr = opts.sampleRate;
  const length = Math.ceil((align + source.duration) * sr);
  if (length <= 0) {
    notes.push(tr('the whole take lies before bar 1; skipped'));
    return null;
  }
  progress?.(tr('{name}: aligning and resampling', { name: track.name }), 0.3);
  const offline = new OfflineAudioContext(source.numberOfChannels, length, sr);
  const node = offline.createBufferSource();
  node.buffer = source;
  const g = offline.createGain();
  g.gain.value = gain;
  node.connect(g).connect(offline.destination);
  node.start(Math.max(0, align), Math.max(0, -align));
  const rendered = await offline.startRendering();

  const channels = Array.from({ length: rendered.numberOfChannels }, (_, c) => rendered.getChannelData(c).slice());
  let peak = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
  if (peak > 0.999) {
    // Keep the stem lossless: scale down instead of clipping.
    const scale = Math.pow(10, -0.3 / 20) / peak;
    for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= scale;
    notes.push(tr('lowered {db} dB to avoid clipping', { db: (-20 * Math.log10(scale)).toFixed(1) }));
  }
  if (align < 0) notes.push(tr('{sec} s before bar 1 trimmed', { sec: (-align).toFixed(2) }));
  if (align > 0) notes.push(tr('starts with {sec} s of silence', { sec: align.toFixed(2) }));

  progress?.(tr('{name}: encoding WAV', { name: track.name }), 0.6);
  const { bytes, crc } = await encodeWavInWorker({ kind: 'wav', channels, sampleRate: sr, bitDepth: opts.bitDepth });
  const fileName = `${String(index + 1).padStart(2, '0')}_${safeName(track.name, 'voice')}_${opts.version}_${sr / 1000}k_${opts.bitDepth}bit.wav`;
  progress?.(tr('{name}: done', { name: track.name }), 1);
  return { trackId, fileName, blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }), crc, notes };
}

function voicesWithTakes() {
  const recs = useMixer.getState().recordings;
  return useEditor
    .getState()
    .project.tracks.map((t, i) => ({ t, i }))
    .filter(({ t }) => recs[t.id]);
}

export async function downloadStem(trackId: string, opts: StemOptions, progress?: Progress): Promise<StemResult | null> {
  const idx = useEditor.getState().project.tracks.findIndex((t) => t.id === trackId);
  const r = await renderStem(trackId, idx, opts, progress);
  if (r) saveBlob(r.blob, r.fileName);
  return r;
}

/** Renders every voice that has a take, one after another, into one ZIP. */
export async function buildStemZip(opts: StemOptions, progress?: Progress): Promise<{ blob: Blob; fileName: string; results: StemResult[] }> {
  const project = useEditor.getState().project;
  const list = voicesWithTakes();
  if (!list.length) throw new Error(tr('No voice has a recorded take yet'));
  const results: StemResult[] = [];
  for (let k = 0; k < list.length; k++) {
    const { t, i } = list[k];
    const r = await renderStem(t.id, i, opts, (label, v) => progress?.(label, (k + v * 0.95) / list.length));
    if (r) results.push(r);
  }
  const info = [
    `${project.title}`,
    tr('Exported {date} by School Score Studio', { date: new Date().toISOString() }),
    tr('Tempo {bpm} BPM (quarter notes), time {ts}, key {key} major', {
      bpm: project.tempo,
      ts: `${project.timeSignature.beats}/${project.timeSignature.beatValue}`,
      key: project.keySignature,
    }),
    tr('Format: PCM WAV, {rate} Hz, {bits}-bit, {version}', {
      rate: opts.sampleRate,
      bits: opts.bitDepth,
      version: opts.version === 'raw' ? tr('raw dry takes') : tr('processed (correction and auto level)'),
    }),
    tr('Alignment: every file starts at bar 1 (time 0). Place all files at the same position in the DAW.'),
    '',
    ...results.map((r) => `${r.fileName}${r.notes.length ? `  (${r.notes.join('; ')})` : ''}`),
    '',
  ].join('\r\n');
  const entries: ZipEntryInput[] = [
    ...results.map((r) => ({ name: r.fileName, data: r.blob, crc: r.crc })),
    { name: 'README.txt', data: new Blob([info], { type: 'text/plain' }) },
  ];
  progress?.(tr('Packing ZIP'), 0.97);
  const blob = await buildZip(entries);
  progress?.(tr('Done'), 1);
  return { blob, fileName: `${safeName(project.title, 'arrangement')}_stems_${opts.version}.zip`, results };
}
