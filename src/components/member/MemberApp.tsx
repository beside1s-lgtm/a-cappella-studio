import { useCallback, useEffect, useState } from 'react';
import type { TakeScore } from '../../types/dsp';
import { ScoreBadge } from '../tools/ScoringTool';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { engine } from '../../audio/engine';
import type { PlaybackMode } from '../../types/playback';
import { useT } from '../../i18n';
import { useTeam } from '../../team/teamStore';
import { flushPractice, recordTest, startPracticeClock } from '../../team/practice';
import { recentSeconds, totalRuns, totalSeconds, type MemberSong } from '../../team/types';
import { PartTest } from './PartTest';
import { FittedScore, StartBar, StatusToast } from '../player/PlayerApp';
import { SamulScoreView } from '../samulnori/SamulScoreView';
import { TakePicker } from '../layout/VoiceMixer';
import { Segmented, startPlayback, togglePause } from '../layout/TransportControls';
import { MetronomeIcon, PauseIcon, PlayIcon, RecordIcon, StopIcon } from '../icons';
import { dateText, minutesText, TeamAlert, timeText } from '../team/teamUi';

/**
 * Team member screen (phones and computers, any orientation): the songs the
 * leader handed out, and per song: play, record my part, listen back, send it.
 * No editing. Practice time counts while playing or recording (team/practice).
 */

const keep = (e: React.MouseEvent) => e.preventDefault();
const btn =
  'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 active:bg-slate-700 disabled:opacity-35';

const MODES: { id: PlaybackMode; label: string; title: string }[] = [
  { id: 'all', label: 'Everything', title: 'All parts' },
  { id: 'solo', label: 'My part only', title: 'Only my part' },
  { id: 'practice', label: 'Without my part', title: 'All parts except mine' },
];

export function MemberApp() {
  const t = useT();
  const { me, member, busy, failure, openSongId } = useTeam(
    useShallow((s) => ({ me: s.me, member: s.device.member, busy: s.busy, failure: s.failure, openSongId: s.openSongId })),
  );
  const [confirmOut, setConfirmOut] = useState(false);
  useEffect(() => {
    useMixer.getState().setRecordKind('audio');
    void useTeam.getState().loadMe();
    return startPracticeClock();
  }, []);
  const song = me?.songs.find((s) => s.id === openSongId) ?? null;
  if (song) return <PracticeView song={song} />;

  const signOut = () => {
    setConfirmOut(false);
    engine.halt();
    void flushPractice();
    useTeam.getState().leaveMemberTeam();
  };

  return (
    <div className="flex h-full flex-col bg-[#0F172A]" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-slate-800 px-4">
        <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="SSS" className="h-8 w-8 shrink-0 rounded-lg" draggable={false} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-slate-100">{me?.teamName || member?.teamName}</div>
          <div className="truncate text-xs text-slate-400">{me?.name || member?.name}</div>
        </div>
        <button
          type="button"
          onClick={() => void useTeam.getState().loadMe()}
          disabled={busy !== null}
          className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-200 active:bg-slate-700 disabled:opacity-40 sm:px-3 sm:text-sm"
        >
          {busy === 'me' ? t('Checking') : t('Refresh')}
        </button>
        <button
          type="button"
          onClick={() => setConfirmOut(true)}
          disabled={busy !== null}
          className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 active:bg-slate-700 disabled:opacity-40 sm:px-3 sm:text-sm"
        >
          {t('Sign out')}
        </button>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-4" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
        <div className="mx-auto max-w-2xl space-y-3">
          <h1 className="text-xs font-semibold uppercase tracking-wider text-slate-400">{t('My practice songs')}</h1>
          {failure && busy === null && failure.code === 'no_team' && (
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-950/20 p-3" role="alert">
              <p className="text-sm text-amber-100">{t('This team was deleted by the team leader.')}</p>
              <p className="text-xs text-slate-300">{t('Leave it here, then join a new team with the invite link from your leader.')}</p>
              <button type="button" className="h-9 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white" onClick={signOut}>
                {t('Leave the team')}
              </button>
            </div>
          )}
          {failure && busy === null && failure.code !== 'no_team' && (
            <div className="space-y-2">
              <TeamAlert failure={failure} onRetry={failure.code === 'network' ? () => void useTeam.getState().loadMe() : undefined} />
              {failure.code === 'auth' && (
                <button type="button" className="text-sm text-blue-300 underline" onClick={() => useTeam.getState().leaveMemberTeam()}>
                  {t('Join again')}
                </button>
              )}
            </div>
          )}
          {!me && busy === 'me' && <p className="text-sm text-slate-400">{t('Loading songs')}</p>}
          {me && me.songs.length === 0 && (
            <p className="rounded-lg border border-slate-700 bg-slate-800/50 p-4 text-sm text-slate-300">
              {t('No songs yet. When your team leader hands out a song, press Refresh.')}
            </p>
          )}
          {me?.songs.map((s) => (
            <SongCard key={s.id} song={s} />
          ))}
          {busy === 'openSong' && <p className="text-sm text-slate-400">{t('Opening the song')}</p>}
        </div>
      </main>
      <StatusToast />
      {confirmOut && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
          onClick={() => setConfirmOut(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('Sign out')}
            className="w-full max-w-sm space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-medium text-slate-100">
              {t('Sign out of {team}?', { team: me?.teamName || member?.teamName || t('Team') })}
            </p>
            <p className="break-normal text-xs leading-relaxed text-slate-400">
              {t('To join another team, open its invite link. To join this team again with the same name, ask your team leader to reconnect your device.')}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmOut(false)} className="h-9 rounded-lg border border-slate-700 px-3 text-sm text-slate-300">
                {t('Cancel')}
              </button>
              <button type="button" onClick={signOut} className="h-9 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white">
                {t('Sign out')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SongCard({ song }: { song: MemberSong }) {
  const t = useT();
  const practice = useTeam((s) => s.me?.practice[song.id]);
  const test = useTeam((s) => s.me?.tests[song.id]?.[song.trackId]);
  const busy = useTeam((s) => s.busy !== null);
  const part = song.parts.find((p) => p.trackId === song.trackId)?.name ?? '';
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void useTeam.getState().memberOpenSong(song.id)}
      className="block w-full rounded-xl border border-slate-700 bg-slate-800/60 p-4 text-left active:bg-slate-700/60 disabled:opacity-60 hover:border-blue-500"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-base font-semibold text-slate-100">{song.title}</div>
          <div className="mt-0.5 text-sm text-blue-300">{t('My part: {part}', { part })}</div>
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
            song.submittedAt ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-700/60 text-slate-300'
          }`}
        >
          {song.submittedAt ? t('Sent {date}', { date: dateText(song.submittedAt) }) : t('Not sent')}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
        <span>{t('Today {time}', { time: minutesText(recentSeconds(practice, 1), t) })}</span>
        <span>{t('Total {time}', { time: minutesText(totalSeconds(practice), t) })}</span>
        {totalRuns(practice) > 0 && <span>{t('{n} practices', { n: totalRuns(practice) })}</span>}
        {practice?.last && <span>{t('Last practice {date}', { date: dateText(practice.last) })}</span>}
        {test && <span className="text-violet-300">{t('Test best {best}, last {last}', { best: test.best, last: test.last })}</span>}
      </div>
    </button>
  );
}

function PracticeView({ song }: { song: MemberSong }) {
  const t = useT();
  const samul = useEditor((s) => s.project.mode === 'samulnori');
  const { bars, bar } = useEditor(useShallow((s) => ({ bars: s.project.measureCount, bar: s.cursor.measureIndex + 1 })));
  const { transport, mode, metronome, paused, rec, others, source, message } = useMixer(
    useShallow((s) => ({
      transport: s.transport,
      mode: s.mode,
      metronome: s.metronome,
      paused: s.pausedSec !== null,
      rec: s.recordings[song.trackId] ?? null,
      others: s.otherTakes[song.trackId],
      source: s.mixes[song.trackId]?.source ?? 'midi',
      message: s.message,
    })),
  );
  const { busy, progress, failure } = useTeam(useShallow((s) => ({ busy: s.busy, progress: s.progress, failure: s.failure })));
  const practice = useTeam((s) => s.me?.practice[song.id]);
  const tests = useTeam((s) => s.me?.tests[song.id]);
  const onTestResult = useCallback(
    (track: string, r: TakeScore) =>
      recordTest({
        song: song.id,
        track,
        score: Math.round(r.totalPct),
        pitch: r.pitchPct === null ? null : Math.round(r.pitchPct),
        timing: Math.round(r.timingPct),
      }),
    [song.id],
  );
  const [confirm, setConfirm] = useState(false);
  const [testTrack, setTestTrack] = useState(song.trackId);
  const m = useMixer.getState();
  const stopped = transport === 'stopped';
  const recordingLike = transport === 'countIn' || transport === 'recording';
  const part = song.parts.find((p) => p.trackId === song.trackId)?.name ?? '';
  const onlyTrackId = mode === 'solo' ? testTrack : undefined;
  useEffect(() => () => engine.halt(), []);

  const back = () => {
    engine.halt();
    void useTeam.getState().memberOpenSong(null);
  };
  const pickPart = (trackId: string) => {
    setTestTrack(trackId);
    useEditor.getState().setActiveTrack(trackId);
  };
  const record = () => {
    setTestTrack(song.trackId);
    useEditor.getState().setActiveTrack(song.trackId);
    void engine.record(song.trackId, useEditor.getState().cursor.measureIndex);
  };
  const send = async () => {
    setConfirm(false);
    engine.halt();
    await useTeam.getState().submit();
  };

  return (
    <div className="flex h-full flex-col bg-[#0F172A]" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <header
        className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800 px-2 py-1.5"
        style={{ paddingLeft: 'max(0.5rem, env(safe-area-inset-left))', paddingRight: 'max(0.5rem, env(safe-area-inset-right))' }}
      >
        <button type="button" onMouseDown={keep} onClick={back} className="h-10 shrink-0 rounded-lg px-2 text-sm text-slate-300 active:bg-slate-800">
          {'‹ '}
          {t('Songs')}
        </button>
        <div className="min-w-0 flex-1 basis-32">
          <div className="truncate text-sm font-semibold text-slate-100">{song.title}</div>
          <div className="truncate text-xs text-blue-300">
            {t('My part: {part}', { part })} · {t('Today {time}', { time: minutesText(recentSeconds(practice, 1), t) })}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onMouseDown={keep}
            onClick={startPlayback}
            disabled={!stopped}
            className={`${btn} ${transport === 'playing' ? 'border-emerald-500 text-emerald-400' : ''}`}
            aria-label={t('Play')}
          >
            <PlayIcon size={18} />
          </button>
          <button
            type="button"
            onMouseDown={keep}
            onClick={togglePause}
            disabled={transport === 'saving' || transport === 'starting' || recordingLike}
            className={`${btn} ${paused ? 'border-amber-500 text-amber-300' : ''}`}
            aria-label={paused ? t('Continue') : t('Pause')}
          >
            {paused ? <PlayIcon size={18} /> : <PauseIcon size={18} />}
          </button>
          <button type="button" onMouseDown={keep} onClick={() => engine.halt()} disabled={(stopped && !paused) || transport === 'saving'} className={btn} aria-label={t('Stop')}>
            <StopIcon size={18} />
          </button>
          <button
            type="button"
            onMouseDown={keep}
            onClick={record}
            disabled={!stopped}
            className={`${btn} ${recordingLike ? 'border-red-500 bg-red-500/20 text-red-400' : 'text-red-400'}`}
            aria-label={t('Record my part')}
            title={t('Record my part from the start bar, after a one-bar count-in')}
          >
            <RecordIcon size={18} className={transport === 'recording' ? 'animate-pulse' : undefined} />
          </button>
          <button
            type="button"
            onMouseDown={keep}
            onClick={() => m.toggleMetronome()}
            aria-pressed={metronome}
            className={`${btn} ${metronome ? 'border-blue-500 text-blue-300' : 'text-slate-400'}`}
            aria-label={t('Metronome')}
          >
            <MetronomeIcon size={18} />
          </button>
          <StartBar bar={bar} bars={bars} />
          <PartTest
            parts={song.parts}
            mine={song.trackId}
            track={testTrack}
            onTrack={pickPart}
            records={tests}
            onResult={onTestResult}
            shared
          />
        </div>
      </header>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/50 px-2 py-1.5">
        <Segmented label={t('Playback mode')} value={mode} options={MODES} onChange={(v) => m.setMode(v)} />
        {recordingLike && (
          <span className="rounded-md border border-red-500/60 px-2 py-1 text-xs font-medium text-red-300">
            {transport === 'countIn' ? t('Count-in') : t('Recording')}
          </span>
        )}
        {transport === 'saving' && <span className="text-xs text-slate-400">{t('Saving take')}</span>}
        {rec && stopped && (
          <>
            <Segmented
              label={t('My part plays')}
              value={source}
              options={[
                { id: 'recording', label: 'My recording', title: 'Listen to my recording with the other parts' },
                { id: 'midi', label: 'Guide tone', title: 'Play the guide tone for my part' },
              ]}
              onChange={(v) => m.setSource(song.trackId, v)}
            />
            {!!others?.length && (
              <TakePicker
                trackId={song.trackId}
                rec={rec}
                others={others}
                className="h-8 min-w-0 max-w-[14rem] rounded-md border border-slate-700 bg-slate-900 px-1.5 text-xs text-slate-200"
              />
            )}
            <ScoreBadge trackId={song.trackId} />
            <button
              type="button"
              onClick={() => setConfirm(true)}
              disabled={busy !== null}
              className="h-8 rounded-md bg-emerald-600 px-3 text-xs font-semibold text-white active:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-400"
            >
              {song.submittedAt ? t('Send again') : t('Send to the leader')}
            </button>
          </>
        )}
        {!rec && stopped && <span className="text-xs text-slate-500">{t('Press the red button to record your part.')}</span>}
        {song.submittedAt && <span className="text-xs text-emerald-300">{t('Sent {time}', { time: timeText(song.submittedAt) })}</span>}
        {busy === 'submit' && <span className="text-xs text-slate-300">{t('Sending {p}%', { p: Math.round((progress ?? 0) * 100) })}</span>}
      </div>
      {(message || (failure && busy === null)) && (
        <div className="shrink-0 space-y-1 px-2 py-1.5">
          {message && <p className="text-xs text-red-300">{message}</p>}
          {failure && busy === null && <TeamAlert failure={failure} onRetry={failure.code === 'network' || failure.code === 'busy' ? () => void send() : undefined} />}
        </div>
      )}
      <div className="min-h-0 flex-1" style={{ paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }}>
        {samul ? <SamulScoreView onlyTrackId={onlyTrackId} readOnly /> : <FittedScore onlyTrackId={onlyTrackId} />}
      </div>
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center" onClick={() => setConfirm(false)}>
          <div className="w-full max-w-sm space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4" onClick={(e) => e.stopPropagation()}>
            <p className="text-sm text-slate-100">{t('Send this recording to the team leader?')}</p>
            {!!others?.length && <p className="text-xs text-slate-400">{t('The recording chosen in the list is sent.')}</p>}
            {song.submittedAt && <p className="text-xs text-slate-400">{t('It replaces the recording you sent before.')}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirm(false)} className="h-9 rounded-lg border border-slate-700 px-3 text-sm text-slate-300">
                {t('Cancel')}
              </button>
              <button type="button" onClick={() => void send()} className="h-9 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white">
                {t('Send')}
              </button>
            </div>
          </div>
        </div>
      )}
      <StatusToast />
    </div>
  );
}
