import { useT } from '../../i18n';
import { memo, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { isAudible, mixOf, useMixer } from '../../store/mixerStore';
import { engine } from '../../audio/engine';
import type { VoiceRecording } from '../../types/playback';
import { CameraIcon } from '../icons';

/** Rows x columns that keep every tile on one screen. */
function gridShape(n: number): { cols: number; rows: number } {
  if (n <= 1) return { cols: 1, rows: 1 };
  if (n === 2) return { cols: 2, rows: 1 };
  if (n <= 4) return { cols: 2, rows: 2 };
  if (n <= 6) return { cols: 3, rows: 2 };
  if (n <= 9) return { cols: 3, rows: 3 };
  return { cols: 4, rows: Math.ceil(n / 4) };
}

/**
 * One-screen multiview of every voice that has a video take. Videos are muted
 * pictures; their sound is the take's audio in the Web Audio mixer. The engine
 * keeps each picture on the master clock (sync offset included) and pauses the
 * pictures of voices that are not heard.
 */
export function ChoirGridView() {
  const tt = useT();
  const tracks = useEditor((s) => s.project.tracks);
  const activeTrackId = useEditor((s) => s.activeTrackId);
  const { recordings, mixes, mode, recordingTrackId, liveStream, spotlight } = useMixer(
    useShallow((s) => ({
      recordings: s.recordings,
      mixes: s.mixes,
      mode: s.mode,
      recordingTrackId: s.recordingTrackId,
      liveStream: s.liveStream,
      spotlight: s.spotlightTrackId,
    })),
  );

  const ids = tracks.map((t) => t.id);
  const tiles = tracks.filter(
    (t) => recordings[t.id]?.videoUrl || (t.id === recordingTrackId && liveStream),
  );
  const others = tracks.filter((t) => !tiles.includes(t));
  const audibleOf = (id: string) => isAudible(id, { mixes, mode, recordingTrackId }, activeTrackId, ids);

  const renderTile = (t: (typeof tracks)[number], large: boolean) => (
    <VideoTile
      key={t.id}
      trackId={t.id}
      name={t.name}
      rec={recordings[t.id]}
      live={t.id === recordingTrackId ? liveStream : null}
      audible={audibleOf(t.id)}
      solo={mixOf({ mixes }, t.id).solo}
      muted={mixOf({ mixes }, t.id).muted}
      source={mixOf({ mixes }, t.id).source}
      spotlit={spotlight === t.id}
      large={large}
    />
  );

  if (!tiles.length) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#0F172A] p-6 text-center text-slate-400">
        <CameraIcon size={36} />
        <p className="text-sm text-slate-300">{tt('No video takes yet')}</p>
        <p className="max-w-md text-xs text-slate-500">
          {tt(
            'Select a voice, set the take type to Video in the header, and press Record. Every voice with a video take appears here and plays in sync with the master transport.',
          )}
        </p>
      </div>
    );
  }

  const spotTrack = spotlight ? tiles.find((t) => t.id === spotlight) : undefined;
  const { cols, rows } = gridShape(tiles.length);

  return (
    <div className="flex h-full flex-col bg-[#0F172A] p-3">
      {spotTrack ? (
        <div className="flex min-h-0 flex-1 gap-3">
          <div className="min-w-0 flex-1">{renderTile(spotTrack, true)}</div>
          {tiles.length > 1 && (
            <div className="flex w-56 shrink-0 flex-col gap-2 overflow-y-auto">
              {tiles
                .filter((t) => t !== spotTrack)
                .map((t) => (
                  <div key={t.id} className="aspect-video shrink-0">
                    {renderTile(t, false)}
                  </div>
                ))}
            </div>
          )}
        </div>
      ) : (
        <div
          className="grid min-h-0 flex-1 gap-3"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
          }}
        >
          {tiles.map((t) => renderTile(t, false))}
        </div>
      )}
      <p className="mt-2 shrink-0 text-[11px] text-slate-500">
        Click a tile to spotlight it. S / M on a tile solo or mute that voice.
        {others.length > 0 && <> No video: {others.map((t) => t.name).join(', ')}.</>}
      </p>
    </div>
  );
}

interface TileProps {
  trackId: string;
  name: string;
  rec: VoiceRecording | undefined;
  live: MediaStream | null;
  audible: boolean;
  solo: boolean;
  muted: boolean;
  source: 'midi' | 'recording';
  spotlit: boolean;
  large: boolean;
}

const VideoTile = memo(function VideoTile({
  trackId,
  name,
  rec,
  live,
  audible,
  solo,
  muted,
  source,
  spotlit,
  large,
}: TileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const m = useMixer.getState();
  const tt = useT();

  // Takes are driven by the engine clock; the live camera just plays.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (live) {
      el.srcObject = live;
      void el.play().catch(() => undefined);
      return () => {
        el.srcObject = null;
      };
    }
    if (rec?.videoUrl) {
      engine.registerVideo(trackId, el);
      return () => engine.unregisterVideo(trackId, el);
    }
  }, [trackId, live, rec?.videoUrl]);

  const badge = 'h-6 w-6 rounded text-[11px] font-bold';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => m.setSpotlight(spotlit ? null : trackId)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') m.setSpotlight(spotlit ? null : trackId);
      }}
      className={`relative h-full w-full cursor-pointer overflow-hidden rounded-lg border bg-black transition-opacity ${
        spotlit ? 'border-blue-500' : 'border-slate-700'
      } ${audible || live ? 'opacity-100' : 'opacity-40'}`}
      title={spotlit ? tt('Click to return to the grid') : tt('Click to spotlight')}
    >
      <video
        key={live ? 'live' : rec?.videoUrl}
        ref={videoRef}
        src={live ? undefined : rec?.videoUrl}
        muted
        playsInline
        preload="auto"
        className={`h-full w-full ${large ? 'object-contain' : 'object-cover'}`}
        style={live ? { transform: 'scaleX(-1)' } : undefined}
      />
      <div className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/80 to-transparent px-2 pb-1.5 pt-6">
        <span className="text-sm font-semibold text-white">{name}</span>
        {live ? (
          <span className="rounded bg-red-600 px-1.5 text-[10px] font-bold text-white">REC</span>
        ) : (
          <span className="text-[10px] text-slate-300">
            {source === 'midi' ? tt('MIDI audio') : tt('Take audio')}
            {rec && rec.offsetMs !== 0 && `, ${rec.offsetMs > 0 ? '+' : ''}${rec.offsetMs} ms`}
          </span>
        )}
      </div>
      <div className="absolute right-1.5 top-1.5 flex gap-1" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={() => m.toggleSolo(trackId)}
          aria-pressed={solo}
          title={tt('Solo')}
          className={`${badge} ${solo ? 'bg-amber-400 text-slate-900' : 'bg-black/60 text-slate-200 hover:bg-black/80'}`}
        >
          S
        </button>
        <button
          type="button"
          onClick={() => m.toggleMute(trackId)}
          aria-pressed={muted}
          title={tt('Mute')}
          className={`${badge} ${muted ? 'bg-red-500 text-white' : 'bg-black/60 text-slate-200 hover:bg-black/80'}`}
        >
          M
        </button>
      </div>
    </div>
  );
});
