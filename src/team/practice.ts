import { useMixer } from '../store/mixerStore';
import { uid } from '../lib/factory';
import { call } from './api';
import { useTeam } from './teamStore';
import { dayKey } from './types';

/**
 * Member practice time: counted only while the open song plays or records
 * (pauses and stops do not count). Seconds collect on this device and go to
 * the team every two minutes, on stop, and when the page is hidden. A batch
 * that got no reply is sent again with the same id; the script counts it once.
 */

const QUEUE_KEY = 'sss.practiceQueue.v1';
const FLUSH_MS = 120_000;

interface Entry {
  song: string;
  day: string;
  sec: number;
  last: string;
}

interface Queue {
  /** memberId the seconds belong to. */
  mid: string;
  pending: Entry[];
  inflight: { batch: string; entries: Entry[] } | null;
}

function load(mid: string): Queue {
  try {
    const q = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? 'null') as Queue | null;
    if (q && q.mid === mid && Array.isArray(q.pending)) return q;
  } catch {
    /* fall through */
  }
  return { mid, pending: [], inflight: null };
}

function save(q: Queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
  } catch {
    /* blocked: seconds are lost with the tab */
  }
}

function add(q: Queue, song: string, sec: number) {
  const day = dayKey();
  const last = new Date().toISOString();
  const e = q.pending.find((x) => x.song === song && x.day === day);
  if (e) {
    e.sec += sec;
    e.last = last;
  } else q.pending.push({ song, day, sec, last });
}

const RUNNING = new Set(['playing', 'recording']);
let runningSince: number | null = null;
let runningSong: string | null = null;
let sending = false;
let timer: ReturnType<typeof setInterval> | null = null;

/** Moves the running seconds into the queue. */
function bank() {
  const mid = useTeam.getState().device.member?.memberId;
  if (runningSince === null || !runningSong || !mid) return;
  const now = performance.now();
  const sec = (now - runningSince) / 1000;
  runningSince = now;
  if (sec < 0.5) return;
  const q = load(mid);
  add(q, runningSong, Math.round(sec));
  save(q);
  // Show it right away in the member's list.
  useTeam.setState((s) => {
    if (!s.me || !runningSong) return {};
    const p = s.me.practice[runningSong] ?? { d: {}, last: '' };
    const day = dayKey();
    return {
      me: {
        ...s.me,
        practice: { ...s.me.practice, [runningSong]: { d: { ...p.d, [day]: (p.d[day] ?? 0) + Math.round(sec) }, last: new Date().toISOString() } },
      },
    };
  });
}

export async function flushPractice(): Promise<void> {
  const m = useTeam.getState().device.member;
  if (!m || sending) return;
  bank();
  const q = load(m.memberId);
  if (!q.inflight) {
    if (!q.pending.length) return;
    q.inflight = { batch: uid('pb'), entries: q.pending };
    q.pending = [];
    save(q);
  }
  sending = true;
  try {
    await call(
      m.bridgeUrl,
      { a: 'practice', team: m.teamId, mid: m.memberId, mt: m.memberToken, batch: q.inflight.batch, entries: q.inflight.entries },
      { write: true, timeout: 60_000 },
    );
    const after = load(m.memberId);
    after.inflight = null;
    save(after);
  } catch {
    /* kept for the next try */
  } finally {
    sending = false;
  }
}

/** Starts counting (call once when the member screen mounts). Returns a cleanup. */
export function startPracticeClock(): () => void {
  const unsub = useMixer.subscribe((s, prev) => {
    if (s.transport === prev.transport) return;
    const now = RUNNING.has(s.transport);
    const was = RUNNING.has(prev.transport);
    if (now && !was) {
      runningSong = useTeam.getState().openSongId;
      runningSince = performance.now();
    } else if (!now && was) {
      bank();
      runningSince = null;
      if (s.transport === 'stopped') void flushPractice();
    }
  });
  const onHide = () => {
    if (document.visibilityState === 'hidden') void flushPractice();
  };
  document.addEventListener('visibilitychange', onHide);
  timer = setInterval(() => {
    if (runningSince !== null) void flushPractice();
  }, FLUSH_MS);
  // Seconds left from an earlier visit.
  void flushPractice();
  return () => {
    unsub();
    document.removeEventListener('visibilitychange', onHide);
    if (timer) clearInterval(timer);
    timer = null;
    bank();
    runningSince = null;
  };
}
