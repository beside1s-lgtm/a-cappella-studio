import { create } from 'zustand';
import { useEditor } from '../store/projectStore';
import { useMixer } from '../store/mixerStore';
import { parseProject, serializeProject } from '../lib/persistence';
import { uid } from '../lib/factory';
import { SYNC_OFFSET_LIMIT_MS, type VoiceRecording } from '../types/playback';
import { t as tr } from '../i18n';
import { base64ToBlob, blobToBase64, call, MAX_UPLOAD_BYTES, ping, TeamError, type TeamErrorCode } from './api';
import { folderIdFrom, isBridgeUrl, normalizeBridgeUrl, type Invite } from './links';
import type { DeviceTeam, LeaderTeam, MemberSong, MemberTeam, MemberTests, PracticeSong, Role, Roster, TeamSong } from './types';

/**
 * Team state for this device: who uses it (leader, member, or no team), the
 * leader's roster and the member's songs. Talks to the connection script only
 * through api.ts and to the session only through public store actions
 * (loadProject, putRecording, setActiveTrack).
 */

const DEVICE_KEY = 'sss.team.v1';
const SONG_CACHE_KEY = 'sss.songCache.v1';

function loadDevice(): DeviceTeam {
  const empty: DeviceTeam = { role: null, bridgeUrl: '', leader: null, member: null };
  try {
    const raw = JSON.parse(localStorage.getItem(DEVICE_KEY) ?? 'null') as Partial<DeviceTeam> | null;
    if (!raw || typeof raw !== 'object') return empty;
    const role = raw.role === 'leader' || raw.role === 'member' || raw.role === 'solo' ? raw.role : null;
    return {
      role,
      bridgeUrl: typeof raw.bridgeUrl === 'string' ? raw.bridgeUrl : '',
      leader: raw.leader && typeof raw.leader === 'object' && typeof raw.leader.teamId === 'string' ? raw.leader : null,
      member: raw.member && typeof raw.member === 'object' && typeof raw.member.memberId === 'string' ? raw.member : null,
    };
  } catch {
    return empty;
  }
}

function saveDevice(d: DeviceTeam) {
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(d));
  } catch {
    /* storage blocked: lasts for this tab only */
  }
}

async function sha(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function makePinCheck(pin: string) {
  const salt = uid('salt');
  return { salt, hash: await sha(`${salt}|${pin}`) };
}

/** Last few opened songs, so a member can practise without a connection. */
function cacheSong(id: string, updatedAt: string, text: string) {
  try {
    const raw = JSON.parse(localStorage.getItem(SONG_CACHE_KEY) ?? '{}') as Record<string, { updatedAt: string; text: string; at: number }>;
    raw[id] = { updatedAt, text, at: Date.now() };
    const keep = Object.entries(raw)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 4);
    localStorage.setItem(SONG_CACHE_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch {
    /* too large or blocked: no offline copy */
  }
}

function cachedSong(id: string): string | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SONG_CACHE_KEY) ?? '{}') as Record<string, { text: string }>;
    return raw[id]?.text ?? null;
  } catch {
    return null;
  }
}

export interface TeamFailure {
  code: TeamErrorCode;
  detail: string;
}

const failureOf = (err: unknown): TeamFailure =>
  err instanceof TeamError ? { code: err.code, detail: err.detail } : { code: 'network', detail: String((err as Error)?.message ?? err) };

export interface MemberView {
  teamName: string;
  name: string;
  songs: MemberSong[];
  practice: Record<string, PracticeSong>;
  /** My test results per song and part. */
  tests: MemberTests;
}

interface TeamState {
  device: DeviceTeam;
  /** The leader entered name and key in this browser session. */
  unlocked: boolean;
  /** What is running now (a short label key), or null. */
  busy: string | null;
  failure: TeamFailure | null;
  /** Upload or download progress 0..1 of the running transfer. */
  progress: number | null;
  roster: Roster | null;
  rosterAt: number | null;
  me: MemberView | null;
  /** Member: the song open for practice. */
  openSongId: string | null;
  /** The team was just made here: the team panel opens once with the invite link. */
  welcome: boolean;
  setWelcome: (v: boolean) => void;

  clearFailure: () => void;
  chooseRole: (role: Role | null) => void;
  createTeam: (p: { bridgeUrl: string; folder: string; teamName: string; leaderName: string; pin: string }) => Promise<boolean>;
  /** Leader on a new device: an existing team folder. */
  connectLeader: (p: { bridgeUrl: string; folder: string; leaderName: string; pin: string }) => Promise<boolean>;
  leaderLogin: (leaderName: string, pin: string) => Promise<boolean>;
  signOutLeader: () => void;
  forgetLeaderTeam: () => void;
  /** Deletes the team for good (team file, practice, song folders to the Drive trash); name and key again. */
  deleteTeam: (leaderName: string, pin: string) => Promise<boolean>;
  loadRoster: () => Promise<void>;
  saveSong: () => Promise<boolean>;
  leaderOpenSong: (songId: string) => Promise<boolean>;
  assign: (songId: string, trackId: string, memberIds: string[]) => Promise<boolean>;
  memberChange: (id: string, op: 'remove' | 'relink' | 'rename', name?: string) => Promise<boolean>;
  updateSettings: (p: { teamName?: string; leaderName?: string; pin?: string; newJoinKey?: boolean }) => Promise<boolean>;
  listenSubmission: (songId: string, memberId: string) => Promise<boolean>;

  teamInfo: (inv: Invite) => Promise<string | null>;
  join: (inv: Invite, name: string) => Promise<boolean>;
  loadMe: () => Promise<void>;
  memberOpenSong: (songId: string | null) => Promise<boolean>;
  submit: () => Promise<boolean>;
  leaveMemberTeam: () => void;
}

function checkBridge(input: string): string {
  if (!isBridgeUrl(input)) throw new TeamError('bad_bridge', 'not a connection address');
  return normalizeBridgeUrl(input);
}

function checkFolder(input: string): string {
  const id = folderIdFrom(input);
  if (!id) throw new TeamError('not_found', 'not a folder link');
  return id;
}

export const useTeam = create<TeamState>()((set, get) => {
  const device0 = loadDevice();

  const putDevice = (patch: Partial<DeviceTeam>) => {
    const device = { ...get().device, ...patch };
    saveDevice(device);
    set({ device });
  };

  /** Runs one team action: busy label, failure capture; returns undefined on failure. */
  const run = async <T>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    set({ busy: label, failure: null, progress: null });
    try {
      return await fn();
    } catch (err) {
      const failure = failureOf(err);
      if (failure.code === 'cancelled') return undefined;
      // An expired or replaced leader sign-in: ask for name and key again.
      if (failure.code === 'auth' && get().device.role === 'leader') {
        const l = get().device.leader;
        if (l) putDevice({ leader: { ...l, token: '' } });
        set({ unlocked: false });
      }
      set({ failure });
      return undefined;
    } finally {
      set({ busy: null, progress: null });
    }
  };

  const leader = (): LeaderTeam => {
    const l = get().device.leader;
    if (!l) throw new TeamError('no_team');
    return l;
  };
  const member = (): MemberTeam => {
    const m = get().device.member;
    if (!m) throw new TeamError('no_team');
    return m;
  };
  const asLeader = (a: string, body: Record<string, unknown> = {}, opts: Parameters<typeof call>[2] = {}) => {
    const l = leader();
    return call(l.bridgeUrl, { a, team: l.teamId, lt: l.token, ...body }, opts);
  };
  const asMember = (a: string, body: Record<string, unknown> = {}, opts: Parameters<typeof call>[2] = {}) => {
    const m = member();
    return call(m.bridgeUrl, { a, team: m.teamId, mid: m.memberId, mt: m.memberToken, ...body }, opts);
  };

  const signedIn = async (bridgeUrl: string, teamId: string, pin: string, r: Record<string, unknown>) => {
    const team = r.team as Roster['team'];
    const l: LeaderTeam = {
      bridgeUrl,
      teamId,
      teamName: team.teamName,
      leaderName: team.leaderName,
      joinKey: team.joinKey,
      token: String(r.leaderToken),
      folderName: String(r.folderName ?? ''),
      pinCheck: await makePinCheck(pin),
    };
    putDevice({ role: 'leader', leader: l, bridgeUrl });
    set({ unlocked: true, roster: null });
  };

  const songParts = () => useEditor.getState().project.tracks.map((t) => ({ trackId: t.id, name: t.name }));

  const putSubmission = (trackId: string, data: string, meta: Record<string, unknown>, label: string, origin: string) => {
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const mimeType = typeof meta.mimeType === 'string' ? meta.mimeType : 'audio/webm';
    const blob = base64ToBlob(data, mimeType);
    const rec: VoiceRecording = {
      id: uid('take'),
      trackId,
      kind: 'audio',
      audioBlob: blob,
      audioMimeType: mimeType,
      durationSec: num(meta.durationSec),
      startSongSec: num(meta.startSongSec),
      latencyMs: num(meta.latencyMs),
      offsetMs: Math.max(-SYNC_OFFSET_LIMIT_MS, Math.min(SYNC_OFFSET_LIMIT_MS, Math.round(num(meta.offsetMs)))),
      createdAt: Date.parse(String(meta.at ?? '')) || Date.now(),
      label: label || undefined,
      origin,
    };
    useMixer.getState().putRecording(rec);
  };

  return {
    device: device0,
    unlocked: device0.role === 'leader' && !!device0.leader?.token,
    busy: null,
    failure: null,
    progress: null,
    roster: null,
    rosterAt: null,
    me: null,
    openSongId: null,
    welcome: false,

    setWelcome: (welcome) => set({ welcome }),
    clearFailure: () => set({ failure: null }),

    chooseRole: (role) => {
      putDevice({ role });
      if (role !== 'leader') {
        set({ unlocked: false });
      }
      set({ failure: null });
    },

    createTeam: async (p) =>
      !!(await run('create', async () => {
        const bridgeUrl = checkBridge(p.bridgeUrl);
        const teamId = checkFolder(p.folder);
        await ping(bridgeUrl);
        const r = await call(bridgeUrl, { a: 'create', team: teamId, teamName: p.teamName, leaderName: p.leaderName, pin: p.pin }, { write: true });
        await signedIn(bridgeUrl, teamId, p.pin, r);
        set({ welcome: true });
        return true;
      })),

    connectLeader: async (p) =>
      !!(await run('login', async () => {
        const bridgeUrl = checkBridge(p.bridgeUrl);
        const teamId = checkFolder(p.folder);
        await ping(bridgeUrl);
        const r = await call(bridgeUrl, { a: 'login', team: teamId, leaderName: p.leaderName, pin: p.pin }, { write: true });
        await signedIn(bridgeUrl, teamId, p.pin, r);
        return true;
      })),

    leaderLogin: async (leaderName, pin) => {
      const l = get().device.leader;
      if (!l) return false;
      set({ busy: 'login', failure: null });
      try {
        const r = await call(l.bridgeUrl, { a: 'login', team: l.teamId, leaderName, pin }, { write: true });
        await signedIn(l.bridgeUrl, l.teamId, pin, r);
        return true;
      } catch (err) {
        const failure = failureOf(err);
        // No connection: the key saved on this device lets the leader in; team features wait.
        if (failure.code === 'network' && !navigator.onLine) {
          const sameName = leaderName.replace(/\s+/g, ' ').trim().toLowerCase() === l.leaderName.toLowerCase();
          if (sameName && (await sha(`${l.pinCheck.salt}|${pin}`)) === l.pinCheck.hash) {
            set({ unlocked: true, failure: { code: 'network', detail: 'offline' } });
            return true;
          }
          set({ failure: { code: 'pin', detail: '' } });
          return false;
        }
        set({ failure });
        return false;
      } finally {
        set({ busy: null });
      }
    },

    signOutLeader: () => {
      const l = get().device.leader;
      putDevice({ role: null, leader: l ? { ...l, token: '' } : null });
      set({ unlocked: false, roster: null, welcome: false, failure: null });
    },

    forgetLeaderTeam: () => {
      putDevice({ leader: null, role: null });
      set({ unlocked: false, roster: null, welcome: false, failure: null });
    },

    deleteTeam: async (leaderName, pin) => {
      const ok = await run('deleteTeam', async () => {
        try {
          await asLeader('deleteTeam', { leaderName, pin }, { write: true });
        } catch (err) {
          // A connection script from before this action answers "Unknown action".
          if (err instanceof TeamError && err.code === 'format' && /unknown action/i.test(err.detail)) throw new TeamError('old_bridge', err.detail);
          throw err;
        }
        return true;
      });
      if (!ok) return false;
      putDevice({ leader: null, role: null });
      set({ unlocked: false, roster: null, welcome: false, failure: null });
      return true;
    },

    loadRoster: async () => {
      await run('roster', async () => {
        const r = await asLeader('roster');
        const roster = r as unknown as Roster;
        const l = leader();
        // Keep the device copy of names and the invite key current.
        if (l.teamName !== roster.team.teamName || l.joinKey !== roster.team.joinKey || l.leaderName !== roster.team.leaderName)
          putDevice({ leader: { ...l, teamName: roster.team.teamName, leaderName: roster.team.leaderName, joinKey: roster.team.joinKey, folderName: roster.folderName } });
        set({ roster, rosterAt: Date.now() });
      });
    },

    saveSong: async () =>
      !!(await run('saveSong', async () => {
        const project = useEditor.getState().project;
        const r = await asLeader(
          'saveSong',
          { song: project.id, title: project.title, mode: project.mode ?? 'acappella', text: serializeProject(project), parts: songParts() },
          { write: true },
        );
        const song = r.song as TeamSong;
        set((s) => {
          if (!s.roster) return {};
          const songs = s.roster.songs.some((x) => x.id === song.id)
            ? s.roster.songs.map((x) => (x.id === song.id ? song : x))
            : [...s.roster.songs, song];
          return { roster: { ...s.roster, songs } };
        });
        useEditor.getState().setStatus(tr('Saved to the team folder: {name}', { name: String(r.folderName ?? project.title) }), 'info');
        void get().loadRoster();
        return true;
      })),

    leaderOpenSong: async (songId) =>
      !!(await run('openSong', async () => {
        const r = await asLeader('openSong', { song: songId }, { onDown: (p) => set({ progress: p }) });
        const project = parseProject(String(r.text));
        useEditor.getState().loadProject(project, tr('Opened the song from the team folder'));
        return true;
      })),

    assign: async (songId, trackId, memberIds) =>
      !!(await run('assign', async () => {
        const r = await asLeader('assign', { song: songId, trackId, members: memberIds }, { write: true });
        set((s) => (s.roster ? { roster: { ...s.roster, assign: r.assign as Roster['assign'] } } : {}));
        return true;
      })),

    memberChange: async (id, op, name) =>
      !!(await run('member', async () => {
        await asLeader('member', { id, op, name }, { write: true });
        await get().loadRoster();
        return true;
      })),

    updateSettings: async (p) =>
      !!(await run('settings', async () => {
        const r = await asLeader('settings', p, { write: true });
        const team = r.team as Roster['team'];
        const l = leader();
        putDevice({
          leader: {
            ...l,
            teamName: team.teamName,
            leaderName: team.leaderName,
            joinKey: team.joinKey,
            pinCheck: p.pin ? await makePinCheck(p.pin) : l.pinCheck,
          },
        });
        set((s) => (s.roster ? { roster: { ...s.roster, team } } : {}));
        return true;
      })),

    listenSubmission: async (songId, memberId) =>
      !!(await run('listen', async () => {
        if (useEditor.getState().project.id !== songId) {
          const r = await asLeader('openSong', { song: songId });
          useEditor.getState().loadProject(parseProject(String(r.text)));
        }
        const r = await asLeader('submission', { song: songId, member: memberId }, { onDown: (p) => set({ progress: p }), timeout: 180_000 });
        const meta = r.meta as Record<string, unknown>;
        const trackId = String(meta.trackId ?? '');
        const track = useEditor.getState().project.tracks.find((t) => t.id === trackId);
        if (!track) throw new TeamError('not_found', 'part not in this song');
        const who = get().roster?.members.find((m) => m.id === memberId)?.name ?? '';
        // One take per member: listening again replaces it; other members' takes stay to compare.
        putSubmission(trackId, String(r.data), { ...meta, mimeType: r.mimeType }, who, `submission:${memberId}`);
        useEditor.getState().setActiveTrack(trackId);
        useMixer.getState().setMode('all');
        useEditor.getState().setStatus(tr("{name}'s recording is in {part}. Press Play to listen.", { name: who, part: track.name }), 'info');
        return true;
      })),

    teamInfo: async (inv) => {
      try {
        const r = await call(inv.bridgeUrl, { a: 'teamInfo', team: inv.teamId, jk: inv.joinKey });
        set({ failure: null });
        return String(r.teamName ?? '');
      } catch (err) {
        set({ failure: failureOf(err) });
        return null;
      }
    },

    join: async (inv, name) =>
      !!(await run('join', async () => {
        const r = await call(inv.bridgeUrl, { a: 'join', team: inv.teamId, jk: inv.joinKey, name }, { write: true });
        const m: MemberTeam = {
          bridgeUrl: inv.bridgeUrl,
          teamId: inv.teamId,
          teamName: String(r.teamName ?? ''),
          name: String(r.name ?? name),
          memberId: String(r.memberId),
          memberToken: String(r.memberToken),
        };
        putDevice({ role: 'member', member: m });
        set({ me: null, openSongId: null });
        return true;
      })),

    loadMe: async () => {
      await run('me', async () => {
        const r = await asMember('me');
        const me: MemberView = {
          teamName: String(r.teamName ?? ''),
          name: String(r.name ?? ''),
          songs: (r.songs as MemberSong[]) ?? [],
          practice: (r.practice as Record<string, PracticeSong>) ?? {},
          tests: (r.tests as MemberTests) ?? {},
        };
        set({ me });
        const m = member();
        if (m.teamName !== me.teamName || m.name !== me.name) putDevice({ member: { ...m, teamName: me.teamName, name: me.name } });
      });
    },

    memberOpenSong: async (songId) => {
      if (!songId) {
        set({ openSongId: null });
        return true;
      }
      const song = get().me?.songs.find((s) => s.id === songId);
      if (!song) return false;
      const ok = await run('openSong', async () => {
        let text: string;
        try {
          const r = await asMember('song', { song: songId }, { onDown: (p) => set({ progress: p }) });
          text = String(r.text);
          cacheSong(songId, song.updatedAt, text);
        } catch (err) {
          const cached = err instanceof TeamError && err.code === 'network' ? cachedSong(songId) : null;
          if (!cached) throw err;
          text = cached;
        }
        const project = parseProject(text);
        useEditor.getState().loadProject(project);
        if (project.tracks.some((t) => t.id === song.trackId)) useEditor.getState().setActiveTrack(song.trackId);
        useMixer.getState().setMode('all');
        set({ openSongId: songId });
        return true;
      });
      return !!ok;
    },

    submit: async () =>
      !!(await run('submit', async () => {
        const songId = get().openSongId;
        const song = get().me?.songs.find((s) => s.id === songId);
        if (!songId || !song) throw new TeamError('not_assigned');
        const rec = useMixer.getState().recordings[song.trackId];
        if (!rec) throw new TeamError('format', 'no recording');
        if (rec.audioBlob.size > MAX_UPLOAD_BYTES) throw new TeamError('too_large', String(rec.audioBlob.size));
        const data = await blobToBase64(rec.audioBlob);
        const r = await asMember(
          'submit',
          {
            song: songId,
            audio: { mimeType: rec.audioMimeType || rec.audioBlob.type || 'audio/webm', data },
            durationSec: rec.durationSec,
            startSongSec: rec.startSongSec,
            latencyMs: rec.latencyMs,
            offsetMs: rec.offsetMs,
          },
          { write: true },
        );
        const at = String(r.at ?? new Date().toISOString());
        set((s) => (s.me ? { me: { ...s.me, songs: s.me.songs.map((x) => (x.id === songId ? { ...x, submittedAt: at } : x)) } } : {}));
        useEditor.getState().setStatus(tr('Recording sent to the team leader'), 'info');
        return true;
      })),

    leaveMemberTeam: () => {
      putDevice({ member: null, role: null });
      set({ me: null, openSongId: null, failure: null });
    },
  };
});

/** Songs the leader already keeps in the team folder (by project id). */
export function isTeamSong(roster: Roster | null, projectId: string): boolean {
  return !!roster?.songs.some((s) => s.id === projectId);
}

export function memberAuthOf(): MemberTeam | null {
  return useTeam.getState().device.member;
}

if (import.meta.env.DEV) {
  (window as unknown as { __team: typeof useTeam }).__team = useTeam;
}
