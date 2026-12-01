import type { RecordingKind } from '../types/playback';
import { t as tr } from '../i18n';

const AUDIO_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
const VIDEO_TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];

function pickType(candidates: string[]): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return candidates.find((t) => MediaRecorder.isTypeSupported(t));
}

export class RecorderError extends Error {}

function describe(err: unknown, kind: RecordingKind): string {
  const name = (err as { name?: string })?.name;
  const device = kind === 'video' ? tr('camera and microphone') : tr('microphone');
  if (name === 'NotAllowedError' || name === 'SecurityError') return tr('Permission to use the {device} was denied', { device });
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return tr('No {device} was found', { device });
  if (name === 'NotReadableError') return tr('The {device} is in use by another application', { device });
  return tr('Could not open the {device}', { device });
}

export interface TakeResult {
  audioBlob: Blob;
  audioMimeType: string;
  videoBlob?: Blob;
  videoMimeType?: string;
  /** AudioContext time at which the audio recorder actually started. */
  startedAtCtx: number;
  /** Input latency reported by the microphone track, seconds (0 if unknown). */
  inputLatency: number;
}

/**
 * Records one overdub take. Audio and video use separate MediaRecorders on the
 * same device stream: audio is decoded for sample-accurate Web Audio playback,
 * video is shown muted in the choir grid.
 */
export class OverdubRecorder {
  private audioRec: MediaRecorder;
  private videoRec: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private videoChunks: Blob[] = [];
  private startedAtCtx = 0;

  private constructor(
    readonly stream: MediaStream,
    readonly kind: RecordingKind,
  ) {
    const audioType = pickType(AUDIO_TYPES);
    this.audioRec = new MediaRecorder(new MediaStream(stream.getAudioTracks()), audioType ? { mimeType: audioType } : {});
    this.audioRec.ondataavailable = (e) => e.data.size && this.audioChunks.push(e.data);
    if (kind === 'video' && stream.getVideoTracks().length) {
      const videoType = pickType(VIDEO_TYPES);
      this.videoRec = new MediaRecorder(
        new MediaStream(stream.getVideoTracks()),
        videoType ? { mimeType: videoType, videoBitsPerSecond: 2_500_000 } : {},
      );
      this.videoRec.ondataavailable = (e) => e.data.size && this.videoChunks.push(e.data);
    }
  }

  static async open(kind: RecordingKind): Promise<OverdubRecorder> {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new RecorderError(tr('Recording is not supported in this browser'));
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        // Raw signal: processing meant for calls smears singing and adds latency.
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        video: kind === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } : false,
      });
    } catch (err) {
      throw new RecorderError(describe(err, kind));
    }
    try {
      return new OverdubRecorder(stream, kind);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      throw new RecorderError(tr('This browser cannot record this format'));
    }
  }

  /** Starts recording; resolves with the AudioContext time at which audio capture began. */
  start(ctx: AudioContext): Promise<number> {
    return new Promise((resolve) => {
      this.audioRec.onstart = () => {
        this.startedAtCtx = ctx.currentTime;
        resolve(this.startedAtCtx);
      };
      this.audioRec.start(1000);
      this.videoRec?.start(1000);
    });
  }

  async stop(): Promise<TakeResult> {
    const done = (rec: MediaRecorder | null) =>
      new Promise<void>((resolve) => {
        if (!rec || rec.state === 'inactive') return resolve();
        rec.onstop = () => resolve();
        rec.stop();
      });
    await Promise.all([done(this.audioRec), done(this.videoRec)]);
    const audioMimeType = this.audioRec.mimeType || 'audio/webm';
    const settings = this.stream.getAudioTracks()[0]?.getSettings() as MediaTrackSettings & { latency?: number };
    const result: TakeResult = {
      audioBlob: new Blob(this.audioChunks, { type: audioMimeType }),
      audioMimeType,
      startedAtCtx: this.startedAtCtx,
      inputLatency: typeof settings?.latency === 'number' ? settings.latency : 0,
    };
    if (this.videoRec && this.videoChunks.length) {
      result.videoMimeType = this.videoRec.mimeType || 'video/webm';
      result.videoBlob = new Blob(this.videoChunks, { type: result.videoMimeType });
    }
    return result;
  }

  /** Pauses active recording without finalizing the take (for test-mode pause). */
  pause() {
    if (this.audioRec.state === 'recording') this.audioRec.pause();
    if (this.videoRec?.state === 'recording') this.videoRec.pause();
  }

  /** Resumes paused recording. */
  resume() {
    if (this.audioRec.state === 'paused') this.audioRec.resume();
    if (this.videoRec?.state === 'paused') this.videoRec.resume();
  }

  /** Turns the microphone / camera off. */
  release() {
    this.stream.getTracks().forEach((t) => t.stop());
  }
}
