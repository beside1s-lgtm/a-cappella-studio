/** Team data as the connection script (bridge.gs) returns it. */

export type Role = 'leader' | 'member' | 'solo';

export interface PartRef {
  trackId: string;
  name: string;
}

export interface TeamSong {
  id: string;
  title: string;
  mode: string;
  updatedAt: string;
  parts: PartRef[];
}

/** A song handed out to this member, with the member's part. */
export interface MemberSong extends TeamSong {
  trackId: string;
  submittedAt: string | null;
}

export interface TeamMember {
  id: string;
  name: string;
  joinedAt: string;
  /** The leader allowed this name to join again from a new device. */
  relink: boolean;
  /** Has a device signed in (false while waiting for a relink). */
  active: boolean;
}

/** Practice of one member on one song: seconds per day (YYYY-MM-DD) and the last practice time. */
export interface PracticeSong {
  d: Record<string, number>;
  last: string;
  /** Practice runs (a play or recording of 10 s or more) per day; absent from older scripts. */
  n?: Record<string, number>;
}

/** Test results of one member on one song and part. Scores are 0..100. */
export interface TestRecord {
  /** Number of tests taken. */
  n: number;
  best: number;
  bestAt: string;
  /** Most recent test. */
  last: number;
  at: string;
  pitch?: number | null;
  timing?: number;
}

/** songId -> trackId -> test results */
export type MemberTests = Record<string, Record<string, TestRecord>>;

export interface SubmissionLite {
  trackId: string;
  at: string;
  durationSec: number;
  size: number;
}

export interface TeamSummary {
  teamName: string;
  leaderName: string;
  joinKey: string;
  created: string;
}

export interface Roster {
  team: TeamSummary;
  folderName: string;
  members: TeamMember[];
  songs: TeamSong[];
  /** memberId -> songId -> trackId */
  assign: Record<string, Record<string, string>>;
  /** memberId -> songId -> practice */
  practice: Record<string, Record<string, PracticeSong>>;
  /** songId -> memberId -> latest submission */
  submissions: Record<string, Record<string, SubmissionLite>>;
  /** memberId -> test results; absent when the team's script predates tests. */
  tests?: Record<string, MemberTests>;
}

/** The leader's team as this device remembers it. */
export interface LeaderTeam {
  bridgeUrl: string;
  teamId: string;
  teamName: string;
  leaderName: string;
  token: string;
  joinKey: string;
  folderName: string;
  /** Lets the leader in when offline: local salt and hash of the 4-digit key. */
  pinCheck: { salt: string; hash: string };
}

/** The member's team as this device remembers it. */
export interface MemberTeam {
  bridgeUrl: string;
  teamId: string;
  teamName: string;
  name: string;
  memberId: string;
  memberToken: string;
}

export interface DeviceTeam {
  role: Role | null;
  /** Last connection address the leader used (offered when making another team). */
  bridgeUrl: string;
  leader: LeaderTeam | null;
  member: MemberTeam | null;
}

const DAY_MS = 86_400_000;

export function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Seconds practised in the last n days (today included). */
export function recentSeconds(p: PracticeSong | undefined, days: number): number {
  if (!p) return 0;
  const from = dayKey(new Date(Date.now() - (days - 1) * DAY_MS));
  let s = 0;
  for (const [day, sec] of Object.entries(p.d)) if (day >= from) s += sec;
  return s;
}

export function totalSeconds(p: PracticeSong | undefined): number {
  return p ? Object.values(p.d).reduce((a, b) => a + b, 0) : 0;
}

export function totalRuns(p: PracticeSong | undefined): number {
  return p?.n ? Object.values(p.n).reduce((a, b) => a + b, 0) : 0;
}
