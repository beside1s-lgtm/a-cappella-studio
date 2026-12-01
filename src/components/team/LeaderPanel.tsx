import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useT } from '../../i18n';
import { useTeam } from '../../team/teamStore';
import { inviteLink } from '../../team/links';
import { recentSeconds, totalRuns, totalSeconds, type MemberTests, type PracticeSong, type Roster, type TeamMember, type TestRecord } from '../../team/types';
import { CloseIcon } from '../icons';
import { btnCls, inputCls, primaryCls } from '../tools/ui';
import { CopyButton, dateText, minutesText, ScriptSteps, TeamAlert, timeText } from './teamUi';

/**
 * Team leader's team panel: members (hand out songs and parts, practice,
 * recordings), songs in the team folder, and team settings.
 * Built for about 50 members: filter, sort, select many, act once.
 */

type Tab = 'members' | 'songs' | 'settings';
type Sort = 'name' | 'week' | 'last' | 'runs' | 'test';

export function LeaderPanel({ onClose, initialTab = 'members' }: { onClose: () => void; initialTab?: Tab }) {
  const t = useT();
  const { roster, busy, failure, progress, leader } = useTeam(
    useShallow((s) => ({ roster: s.roster, busy: s.busy, failure: s.failure, progress: s.progress, leader: s.device.leader })),
  );
  const [tab, setTab] = useState<Tab>(initialTab);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelRef.current?.focus();
    void useTeam.getState().loadRoster();
  }, []);
  const tabs: { id: Tab; label: string }[] = [
    { id: 'members', label: 'Members' },
    { id: 'songs', label: 'Songs' },
    { id: 'settings', label: 'Settings' },
  ];
  return (
    <div className="fixed inset-0 z-[60] flex whitespace-normal items-stretch justify-center bg-black/60 sm:p-4" onMouseDown={onClose}>
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-label={t('Team')}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onClose();
        }}
        className="flex w-full max-w-5xl flex-col overflow-hidden border-slate-700 bg-slate-900 outline-none sm:rounded-xl sm:border"
      >
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold text-slate-100">{roster?.team.teamName ?? leader?.teamName}</div>
            <div className="truncate text-xs text-slate-400">
              {roster ? t('{n} members, {s} songs', { n: roster.members.length, s: roster.songs.length }) : t('Loading the team')}
              {roster?.folderName ? ` · ${t('Folder: {name}', { name: roster.folderName })}` : ''}
            </div>
          </div>
          <div role="tablist" className="flex rounded-md border border-slate-700 bg-slate-950 p-0.5">
            {tabs.map((x) => (
              <button
                key={x.id}
                type="button"
                role="tab"
                aria-selected={tab === x.id}
                onClick={() => setTab(x.id)}
                className={`rounded px-3 py-1 text-xs ${tab === x.id ? 'bg-slate-700 font-semibold text-white' : 'text-slate-400 hover:text-slate-200'}`}
              >
                {t(x.label)}
              </button>
            ))}
          </div>
          <button type="button" className={btnCls} onClick={() => void useTeam.getState().loadRoster()} disabled={busy !== null}>
            {busy === 'roster' ? t('Checking') : t('Refresh')}
          </button>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200" aria-label={t('Close')}>
            <CloseIcon size={16} />
          </button>
        </div>
        {failure && busy === null && (
          <div className="shrink-0 px-4 pt-3">
            <TeamAlert failure={failure} onRetry={failure.code === 'network' || failure.code === 'busy' ? () => void useTeam.getState().loadRoster() : undefined} />
          </div>
        )}
        {busy && progress !== null && (
          <div className="mx-4 mt-2 h-1 shrink-0 overflow-hidden rounded bg-slate-800">
            <div className="h-full bg-blue-500" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {tab === 'members' && roster && <MembersTab roster={roster} onClose={onClose} />}
          {tab === 'songs' && <SongsTab roster={roster} onClose={onClose} />}
          {tab === 'settings' && <SettingsTab roster={roster} />}
        </div>
      </div>
    </div>
  );
}

const scoreTone = (v: number) => (v >= 85 ? 'text-emerald-300' : v >= 60 ? 'text-amber-300' : 'text-red-300');

function sumPractice(p: Record<string, PracticeSong> | undefined, songId: string, f: (x: PracticeSong | undefined) => number): number {
  if (!p) return 0;
  if (songId) return f(p[songId]);
  return Object.values(p).reduce((a, x) => a + f(x), 0);
}

function lastPractice(p: Record<string, PracticeSong> | undefined, songId: string): string {
  if (!p) return '';
  if (songId) return p[songId]?.last ?? '';
  return Object.values(p).reduce((a, x) => (x.last > a ? x.last : a), '');
}

interface TestPick {
  songId: string;
  trackId: string;
  rec: TestRecord;
}

/**
 * The test result to show for a member: within one song, the assigned part
 * (or else the most recent test of that song); across songs, the most recent test.
 */
function pickTest(tests: MemberTests | undefined, songId: string, assigned: Record<string, string> | undefined): TestPick | null {
  if (!tests) return null;
  const all: TestPick[] = [];
  for (const [sid, byTrack] of Object.entries(tests)) {
    if (songId && sid !== songId) continue;
    for (const [trackId, rec] of Object.entries(byTrack)) all.push({ songId: sid, trackId, rec });
  }
  if (!all.length) return null;
  if (songId) {
    const mine = all.find((x) => x.trackId === assigned?.[songId]);
    if (mine) return mine;
  }
  return all.reduce((a, x) => (x.rec.at > a.rec.at ? x : a));
}

function MembersTab({ roster, onClose }: { roster: Roster; onClose: () => void }) {
  const t = useT();
  const busy = useTeam((s) => s.busy);
  const [query, setQuery] = useState('');
  const [songId, setSongId] = useState(roster.songs[0]?.id ?? '');
  const [partFilter, setPartFilter] = useState('');
  const [sort, setSort] = useState<Sort>('name');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [assignSong, setAssignSong] = useState(roster.songs[0]?.id ?? '');
  const [assignPart, setAssignPart] = useState('');
  const [menu, setMenu] = useState<string | null>(null);

  const song = roster.songs.find((s) => s.id === songId) ?? null;
  const partName = (sid: string, tid: string) => roster.songs.find((s) => s.id === sid)?.parts.find((p) => p.trackId === tid)?.name ?? '?';

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = roster.members.filter((m) => !q || m.name.toLowerCase().includes(q));
    if (songId && partFilter) {
      list = list.filter((m) => (partFilter === '-' ? !roster.assign[m.id]?.[songId] : roster.assign[m.id]?.[songId] === partFilter));
    }
    const week = (m: TeamMember) => sumPractice(roster.practice[m.id], songId, (x) => recentSeconds(x, 7));
    const last = (m: TeamMember) => lastPractice(roster.practice[m.id], songId);
    const runs = (m: TeamMember) => sumPractice(roster.practice[m.id], songId, totalRuns);
    const test = (m: TeamMember) => pickTest(roster.tests?.[m.id], songId, roster.assign[m.id])?.rec.best ?? -1;
    return [...list].sort((a, b) =>
      sort === 'week'
        ? week(b) - week(a)
        : sort === 'last'
          ? last(b).localeCompare(last(a))
          : sort === 'runs'
            ? runs(b) - runs(a)
            : sort === 'test'
              ? test(b) - test(a)
              : a.name.localeCompare(b.name, 'ko', { numeric: true }),
    );
  }, [roster, query, songId, partFilter, sort]);

  const allPicked = rows.length > 0 && rows.every((m) => picked.has(m.id));
  const togglePick = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const assignTo = roster.songs.find((s) => s.id === assignSong) ?? null;
  const doAssign = async (trackId: string) => {
    if (!assignTo || !picked.size) return;
    const ok = await useTeam.getState().assign(assignTo.id, trackId, [...picked]);
    if (ok) setPicked(new Set());
  };

  if (!roster.members.length) {
    return <InviteBox roster={roster} intro={t('No members yet. Send this invite link to your team (class chat, notice board).')} />;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search names')} className={`${inputCls} w-36`} aria-label={t('Search names')} />
        <label className="flex items-center gap-1 text-xs text-slate-400">
          {t('Song')}
          <select value={songId} onChange={(e) => (setSongId(e.target.value), setPartFilter(''))} className={inputCls}>
            <option value="">{t('All songs')}</option>
            {roster.songs.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
        {song && (
          <label className="flex items-center gap-1 text-xs text-slate-400">
            {t('Part')}
            <select value={partFilter} onChange={(e) => setPartFilter(e.target.value)} className={inputCls}>
              <option value="">{t('All parts')}</option>
              {song.parts.map((p) => (
                <option key={p.trackId} value={p.trackId}>
                  {p.name}
                </option>
              ))}
              <option value="-">{t('Not handed out')}</option>
            </select>
          </label>
        )}
        <label className="flex items-center gap-1 text-xs text-slate-400">
          {t('Sort')}
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={inputCls}>
            <option value="name">{t('Name')}</option>
            <option value="week">{t('Practice (7 days)')}</option>
            <option value="last">{t('Last practice')}</option>
            <option value="runs">{t('Practice count')}</option>
            <option value="test">{t('Best test score')}</option>
          </select>
        </label>
        <span className="ml-auto text-xs text-slate-500">{t('{n} shown', { n: rows.length })}</span>
      </div>

      <div className={`flex flex-wrap items-center gap-2 rounded-lg border p-2 ${picked.size ? 'border-blue-500/60 bg-blue-950/30' : 'border-slate-800 bg-slate-800/30'}`}>
        <span className="text-xs font-medium text-slate-200">{t('{n} selected', { n: picked.size })}</span>
        <select value={assignSong} onChange={(e) => (setAssignSong(e.target.value), setAssignPart(''))} className={inputCls} aria-label={t('Song to hand out')}>
          {!roster.songs.length && <option value="">{t('Save a song to the team folder first')}</option>}
          {roster.songs.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <select value={assignPart} onChange={(e) => setAssignPart(e.target.value)} className={inputCls} aria-label={t('Part')}>
          <option value="">{t('Choose a part')}</option>
          {assignTo?.parts.map((p) => (
            <option key={p.trackId} value={p.trackId}>
              {p.name}
            </option>
          ))}
        </select>
        <button type="button" className={primaryCls} disabled={!picked.size || !assignPart || busy !== null} onClick={() => void doAssign(assignPart)}>
          {t('Hand out')}
        </button>
        <button type="button" className={btnCls} disabled={!picked.size || !assignTo || busy !== null} onClick={() => void doAssign('')}>
          {t('Take back')}
        </button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-800">
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead className="bg-slate-800/60 text-[11px] text-slate-400">
            <tr>
              <th className="w-8 px-2 py-2">
                <input
                  type="checkbox"
                  checked={allPicked}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((m) => m.id)))}
                  aria-label={t('Select all shown')}
                />
              </th>
              <th className="px-2 py-2">{t('Name')}</th>
              <th className="px-2 py-2">{song ? t('Part') : t('Songs and parts')}</th>
              <th className="px-2 py-2 text-right">{t('7 days')}</th>
              <th className="px-2 py-2 text-right">{t('Total')}</th>
              <th className="px-2 py-2 text-right">{t('Practices')}</th>
              <th className="px-2 py-2">{t('Last practice')}</th>
              <th className="px-2 py-2">{t('Test score')}</th>
              <th className="px-2 py-2">{t('Recording')}</th>
              <th className="w-8 px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const mine = roster.assign[m.id] ?? {};
              const p = roster.practice[m.id];
              const sub = song ? roster.submissions[song.id]?.[m.id] : null;
              const subCount = Object.keys(mine).filter((sid) => roster.submissions[sid]?.[m.id]).length;
              const last = lastPractice(p, songId);
              const runs = sumPractice(p, songId, totalRuns);
              const test = pickTest(roster.tests?.[m.id], songId, mine);
              return (
                <tr key={m.id} className={`border-t border-slate-800 ${picked.has(m.id) ? 'bg-blue-950/30' : ''}`}>
                  <td className="px-2 py-1.5">
                    <input type="checkbox" checked={picked.has(m.id)} onChange={() => togglePick(m.id)} aria-label={m.name} />
                  </td>
                  <td className="px-2 py-1.5 text-slate-100">
                    <button type="button" className="text-left" onClick={() => togglePick(m.id)}>
                      {m.name}
                    </button>
                    {!m.active && <span className="ml-1 rounded bg-amber-500/20 px-1 text-[10px] text-amber-300">{t('waiting to reconnect')}</span>}
                  </td>
                  <td className="px-2 py-1.5 text-slate-300">
                    {song ? (
                      mine[song.id] ? partName(song.id, mine[song.id]) : <span className="text-slate-600">-</span>
                    ) : Object.keys(mine).length ? (
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(mine).map(([sid, tid]) => (
                          <span key={sid} className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px]">
                            {roster.songs.find((s) => s.id === sid)?.title ?? '?'}: {partName(sid, tid)}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-600">-</span>
                    )}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono text-slate-200">{minutesText(sumPractice(p, songId, (x) => recentSeconds(x, 7)), t)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-slate-400">{minutesText(sumPractice(p, songId, totalSeconds), t)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-slate-200">{runs ? t('{n} times', { n: runs }) : '-'}</td>
                  <td className="px-2 py-1.5 text-slate-400">{last ? dateText(last) : '-'}</td>
                  <td className="px-2 py-1.5">
                    {test ? (
                      <div
                        title={t('Last {last} ({date}), best {best}, {n} tests', {
                          last: test.rec.last,
                          date: timeText(test.rec.at),
                          best: test.rec.best,
                          n: test.rec.n,
                        })}
                      >
                        <span className={`font-mono font-semibold ${scoreTone(test.rec.last)}`}>{test.rec.last}</span>
                        <span className="text-slate-500"> / </span>
                        <span className={`font-mono ${scoreTone(test.rec.best)}`}>{t('best {best}', { best: test.rec.best })}</span>
                        <div className="truncate text-[10px] text-slate-500">
                          {!songId && `${roster.songs.find((s) => s.id === test.songId)?.title ?? '?'} · `}
                          {partName(test.songId, test.trackId)} · {t('{n} tests', { n: test.rec.n })}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-600">-</span>
                    )}
                  </td>
                  <td className="px-2 py-1.5">
                    {song ? (
                      sub ? (
                        <button
                          type="button"
                          className="rounded border border-emerald-600/60 px-1.5 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-900/30 disabled:opacity-40"
                          disabled={busy !== null}
                          title={timeText(sub.at)}
                          onClick={async () => {
                            if (await useTeam.getState().listenSubmission(song.id, m.id)) onClose();
                          }}
                        >
                          {t('Listen')} · {dateText(sub.at)}
                        </button>
                      ) : (
                        <span className="text-slate-600">-</span>
                      )
                    ) : (
                      <span className="text-slate-400">{Object.keys(mine).length ? `${subCount}/${Object.keys(mine).length}` : '-'}</span>
                    )}
                  </td>
                  <td className="relative px-2 py-1.5">
                    <button type="button" className="rounded px-1 text-slate-400 hover:bg-slate-800" onClick={() => setMenu(menu === m.id ? null : m.id)} aria-label={t('More')}>
                      ⋯
                    </button>
                    {menu === m.id && <MemberMenu member={m} onDone={() => setMenu(null)} />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-slate-500">
        {t('Practice counts while a member plays or records the song. Recordings: press Listen to open the song with that recording in its part.')}
      </p>
      <p className="text-[11px] text-slate-500">
        {t('Practices: plays or recordings of 10 seconds or more. Test score: the latest and best grade (0-100) members got with the Test button, for the part shown.')}
      </p>
      {!roster.tests && (
        <p className="text-[11px] text-amber-300">
          {t('Test scores and practice counts need the new connection script. Copy the script again in Settings and deploy a new version.')}
        </p>
      )}
    </div>
  );
}

function MemberMenu({ member, onDone }: { member: TeamMember; onDone: () => void }) {
  const t = useT();
  const [mode, setMode] = useState<'menu' | 'rename' | 'remove'>('menu');
  const [name, setName] = useState(member.name);
  const s = useTeam.getState();
  const item = 'block w-full rounded px-2 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-700';
  return (
    <div className="absolute right-2 top-8 z-10 w-56 space-y-1 rounded-lg border border-slate-700 bg-slate-800 p-1.5 shadow-xl">
      {mode === 'menu' && (
        <>
          <button
            type="button"
            className={item}
            onClick={async () => {
              await s.memberChange(member.id, 'relink');
              onDone();
            }}
          >
            {t('Reconnect device')}
            <span className="block text-[10px] text-slate-400">{t('Lets this name join again from a new phone or computer.')}</span>
          </button>
          <button type="button" className={item} onClick={() => setMode('rename')}>
            {t('Rename')}
          </button>
          <button type="button" className={`${item} text-red-300`} onClick={() => setMode('remove')}>
            {t('Remove from team')}
          </button>
        </>
      )}
      {mode === 'rename' && (
        <form
          className="space-y-1.5 p-1"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await s.memberChange(member.id, 'rename', name.trim())) onDone();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} className={`${inputCls} w-full`} maxLength={20} autoFocus />
          <div className="flex justify-end gap-1">
            <button type="button" className={btnCls} onClick={onDone}>
              {t('Cancel')}
            </button>
            <button type="submit" className={primaryCls} disabled={!name.trim()}>
              {t('Save')}
            </button>
          </div>
        </form>
      )}
      {mode === 'remove' && (
        <div className="space-y-1.5 p-1">
          <p className="text-xs text-slate-200">{t('Remove {name} from the team? Their songs are taken back.', { name: member.name })}</p>
          <div className="flex justify-end gap-1">
            <button type="button" className={btnCls} onClick={onDone}>
              {t('Cancel')}
            </button>
            <button
              type="button"
              className="h-7 rounded bg-red-600 px-2.5 text-xs font-semibold text-white hover:bg-red-500"
              onClick={async () => {
                await s.memberChange(member.id, 'remove');
                onDone();
              }}
            >
              {t('Remove member')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SongsTab({ roster, onClose }: { roster: Roster | null; onClose: () => void }) {
  const t = useT();
  const busy = useTeam((s) => s.busy);
  const { projectId, title } = useEditor(useShallow((s) => ({ projectId: s.project.id, title: s.project.title })));
  const [confirm, setConfirm] = useState<string | null>(null);
  const current = roster?.songs.find((s) => s.id === projectId);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/40 p-3">
        <div className="min-w-0 flex-1 text-xs text-slate-300">
          <div className="text-slate-400">{t('Open now')}</div>
          <div className="truncate text-sm font-medium text-slate-100">{title || t('untitled')}</div>
          <div className="text-[11px] text-slate-500">
            {current ? t('In the team folder, saved {time}', { time: timeText(current.updatedAt) }) : t('Not in the team folder yet: saving makes a new song folder.')}
          </div>
        </div>
        <button type="button" className={primaryCls} disabled={busy !== null} onClick={() => void useTeam.getState().saveSong()}>
          {busy === 'saveSong' ? t('Saving') : t('Save to team folder')}
        </button>
      </div>
      {roster && !roster.songs.length && <p className="text-sm text-slate-400">{t('No songs in the team folder yet.')}</p>}
      <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
        {roster?.songs.map((s) => {
          const assigned = Object.values(roster.assign).filter((a) => a[s.id]).length;
          const sent = Object.keys(roster.submissions[s.id] ?? {}).length;
          return (
            <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-slate-100">
                  {s.title}
                  {s.id === projectId && <span className="ml-2 rounded bg-blue-500/20 px-1.5 text-[10px] text-blue-300">{t('open now')}</span>}
                </div>
                <div className="text-[11px] text-slate-500">
                  {t('{p} parts, handed out to {a}, {r} recordings, saved {time}', { p: s.parts.length, a: assigned, r: sent, time: timeText(s.updatedAt) })}
                </div>
              </div>
              {confirm === s.id ? (
                <>
                  <span className="text-[11px] text-slate-400">{t('The score open now is replaced (Ctrl+Z brings it back).')}</span>
                  <button type="button" className={btnCls} onClick={() => setConfirm(null)}>
                    {t('Cancel')}
                  </button>
                  <button
                    type="button"
                    className={primaryCls}
                    disabled={busy !== null}
                    onClick={async () => {
                      if (await useTeam.getState().leaderOpenSong(s.id)) onClose();
                    }}
                  >
                    {t('Open')}
                  </button>
                </>
              ) : (
                <button type="button" className={btnCls} disabled={busy !== null || s.id === projectId} onClick={() => setConfirm(s.id)}>
                  {t('Open')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-[11px] text-slate-500">
        {t('Saving again updates the song folder; members get the new score the next time they open the song. Recordings stay.')}
      </p>
    </div>
  );
}

function InviteBox({ roster, intro }: { roster: Roster | null; intro?: string }) {
  const t = useT();
  const leader = useTeam((s) => s.device.leader);
  if (!leader) return null;
  const link = inviteLink({ bridgeUrl: leader.bridgeUrl, teamId: leader.teamId, joinKey: roster?.team.joinKey ?? leader.joinKey });
  return (
    <div className="space-y-2 rounded-lg border border-blue-500/40 bg-blue-950/20 p-3">
      {intro && <p className="text-sm text-slate-200">{intro}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} className={`${inputCls} min-w-0 flex-1 font-mono`} aria-label={t('Invite link')} />
        <CopyButton text={link} label="Copy invite link" className={primaryCls} />
      </div>
      <p className="text-[11px] text-slate-500">{t('Members open the link, type their name and join. No Google sign-in is needed.')}</p>
    </div>
  );
}

function SettingsTab({ roster }: { roster: Roster | null }) {
  const t = useT();
  const { leader, busy, welcome } = useTeam(useShallow((s) => ({ leader: s.device.leader, busy: s.busy, welcome: s.welcome })));
  const [teamName, setTeamName] = useState(leader?.teamName ?? '');
  const [leaderName, setLeaderName] = useState(leader?.leaderName ?? '');
  const [pin, setPin] = useState('');
  const [newLink, setNewLink] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showScript, setShowScript] = useState(false);
  const [forget, setForget] = useState(false);
  useEffect(() => () => useTeam.getState().setWelcome(false), []);
  if (!leader) return null;
  const s = useTeam.getState();
  const changed = teamName.trim() !== leader.teamName || leaderName.trim() !== leader.leaderName || pin.length === 4;
  return (
    <div className="max-w-xl space-y-4">
      <InviteBox roster={roster} intro={welcome ? t('The team is ready. Send this invite link to your members.') : undefined} />
      <div className="space-y-2">
        {newLink ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            <span>{t('A new link stops the old one from working for new members. Members already in stay.')}</span>
            <button type="button" className={btnCls} onClick={() => setNewLink(false)}>
              {t('Cancel')}
            </button>
            <button
              type="button"
              className={primaryCls}
              disabled={busy !== null}
              onClick={async () => {
                if (await s.updateSettings({ newJoinKey: true })) setNewLink(false);
              }}
            >
              {t('Make a new link')}
            </button>
          </div>
        ) : (
          <button type="button" className={btnCls} onClick={() => setNewLink(true)}>
            {t('Make a new invite link')}
          </button>
        )}
      </div>

      <form
        className="space-y-2 rounded-lg border border-slate-800 p-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await s.updateSettings({
            teamName: teamName.trim() !== leader.teamName ? teamName.trim() : undefined,
            leaderName: leaderName.trim() !== leader.leaderName ? leaderName.trim() : undefined,
            pin: pin.length === 4 ? pin : undefined,
          });
          if (ok) {
            setPin('');
            setSaved(true);
            setTimeout(() => setSaved(false), 2000);
          }
        }}
      >
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <span className="w-24 shrink-0 text-slate-500">{t('Team name')}</span>
          <input value={teamName} onChange={(e) => setTeamName(e.target.value)} className={`${inputCls} flex-1`} maxLength={40} />
        </label>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <span className="w-24 shrink-0 text-slate-500">{t('Leader name')}</span>
          <input value={leaderName} onChange={(e) => setLeaderName(e.target.value)} className={`${inputCls} flex-1`} maxLength={30} />
        </label>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <span className="w-24 shrink-0 text-slate-500">{t('New key')}</span>
          <input
            type="password"
            inputMode="numeric"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
            className={`${inputCls} w-20 text-center font-mono`}
            placeholder="····"
            autoComplete="off"
          />
          <span className="text-[11px] text-slate-500">{t('4 digits; leave empty to keep')}</span>
        </label>
        <div className="flex items-center justify-end gap-2">
          {saved && <span className="text-xs text-emerald-300">{t('Saved')}</span>}
          <button type="submit" className={primaryCls} disabled={!changed || busy !== null || !teamName.trim() || !leaderName.trim()}>
            {t('Save')}
          </button>
        </div>
      </form>

      <div className="space-y-2 rounded-lg border border-slate-800 p-3">
        <div className="text-xs text-slate-400">{t('Connection script')}</div>
        <p className="break-all font-mono text-[11px] text-slate-500">{leader.bridgeUrl}</p>
        <button type="button" className={btnCls} onClick={() => setShowScript(!showScript)}>
          {showScript ? t('Hide steps') : t('Show install steps and script')}
        </button>
        {showScript && <ScriptSteps />}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnCls} onClick={() => s.signOutLeader()}>
          {t('Sign out')}
        </button>
        {forget ? (
          <>
            <span className="text-xs text-slate-300">{t('This device forgets the team. The team folder and members are not changed.')}</span>
            <button type="button" className={btnCls} onClick={() => setForget(false)}>
              {t('Cancel')}
            </button>
            <button type="button" className="h-7 rounded bg-red-600 px-2.5 text-xs font-semibold text-white" onClick={() => s.forgetLeaderTeam()}>
              {t('Forget')}
            </button>
          </>
        ) : (
          <button type="button" className={btnCls} onClick={() => setForget(true)}>
            {t('Use another team on this device')}
          </button>
        )}
      </div>

      <DeleteTeam teamName={leader.teamName} roster={roster} />
    </div>
  );
}

/**
 * Deleting the team for good: what goes, the leader's name and key again, and
 * the team name typed out, so it cannot happen by a stray click.
 */
function DeleteTeam({ teamName, roster }: { teamName: string; roster: Roster | null }) {
  const t = useT();
  const busy = useTeam((s) => s.busy);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [typed, setTyped] = useState('');
  const ready = name.trim() !== '' && pin.length === 4 && typed.trim() === teamName.trim();
  if (!open) {
    return (
      <div className="border-t border-slate-800 pt-3">
        <button type="button" className="h-7 rounded border border-red-500/50 px-2.5 text-xs text-red-300 hover:bg-red-950/40" onClick={() => setOpen(true)}>
          {t('Delete this team')}
        </button>
      </div>
    );
  }
  return (
    <form
      className="space-y-2 rounded-lg border border-red-500/50 bg-red-950/20 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (ready) await useTeam.getState().deleteTeam(name.trim(), pin);
      }}
    >
      <p className="text-sm font-semibold text-red-200">{t('Delete the team "{name}"', { name: teamName })}</p>
      <ul className="list-disc space-y-0.5 pl-4 text-xs text-slate-300">
        <li>{t('The member list, practice records and test scores are deleted.')}</li>
        <li>{t('Every song folder ({n}) goes with its scores and the recordings members handed in.', { n: roster?.songs.length ?? 0 })}</li>
        <li>{t('All {n} members are disconnected; their invite link stops working.', { n: roster?.members.length ?? 0 })}</li>
        <li>{t('Everything goes to the Drive trash of the account that deployed the script. It can be restored from there for 30 days.')}</li>
        <li>{t('The team folder itself and other files in it stay.')}</li>
      </ul>
      <label className="flex items-center gap-2 text-xs text-slate-300">
        <span className="w-28 shrink-0 text-slate-500">{t('Leader name')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} className={`${inputCls} flex-1`} maxLength={30} autoComplete="off" />
      </label>
      <label className="flex items-center gap-2 text-xs text-slate-300">
        <span className="w-28 shrink-0 text-slate-500">{t('Key')}</span>
        <input
          type="password"
          inputMode="numeric"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
          className={`${inputCls} w-20 text-center font-mono`}
          placeholder="····"
          autoComplete="off"
        />
      </label>
      <label className="flex items-center gap-2 text-xs text-slate-300">
        <span className="w-28 shrink-0 text-slate-500">{t('Type the team name')}</span>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} className={`${inputCls} flex-1`} placeholder={teamName} autoComplete="off" />
      </label>
      <div className="flex items-center justify-end gap-2">
        <button type="button" className={btnCls} onClick={() => setOpen(false)} disabled={busy === 'deleteTeam'}>
          {t('Cancel')}
        </button>
        <button type="submit" className="h-7 rounded bg-red-600 px-2.5 text-xs font-semibold text-white disabled:opacity-40" disabled={!ready || busy !== null}>
          {busy === 'deleteTeam' ? t('Deleting') : t('Delete the team')}
        </button>
      </div>
    </form>
  );
}
