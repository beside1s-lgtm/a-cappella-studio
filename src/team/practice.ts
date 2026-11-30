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
 *
 * A run (one play or recording of RUN_MIN_SEC or more) counts as one practice,
 * and test scores (member Test button) travel in the same batch.
 */

const QUEUE_KEY = 'sss.practiceQueue.v1';
const FLUSH_MS = 120_000;
const RUN_MIN_SEC = 10;

interface Entry {
  song: string;
  day: string;
  sec: number;
  last: string;
  runs?: number;
}

export interface TestEntry {
  song: string;
  track: string;
  /** 0..100 */
  score: number;
  pitch: number | null;
  timing: number;
  at: string;
}

interface Queue {
  /** memberId the seconds belong to. */
  mid: string;
  pending: Entry[];
  tests?: TestEntry[];
  inflight: { batch: string; entries: Entry[]; tests?: TestEntry[] } | null;
}

function load(mid: string): Queue {
  try {
    const q = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? 'null') as Queue | null;
    if (q && q.mid === mid && Array.isArray(q.pending)) return { ...q, tests: q.tests ?? [] };
  } catch {
    /* fall through */
  }
  return { mid, pending: [], tests: [], inflight: null };
}

function save(q: Queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
  } catch {
    /* blocked: seconds are lost with the tab */
  }
}

function add(q: Queue, song: string, sec: number, runs: number) {
  const day = dayKey();
  const last = new Date().toISOString();
  const e = q.pending.find((x) => x.song === song && x.day === day);
  if (e) {
    e.sec += sec;
    e.runs = (e.runs ?? 0) + runs;
    e.last = last;
  } else q.pending.push({ song, day, sec, last, runs });
}

const RUNNING = new Set(['playing', 'recording']);
let runningSince: number | null = null;
let runStarted: number | null = null;
let runningSong: string | null = null;
let sending = false;
let timer: ReturnType<typeof setInterval> | null = null;

/** Moves the running seconds into the queue; `ended` also counts the run when it was long enough. */
function bank(ended = false) {
  const mid = useTeam.getState().device.member?.memberId;
  if (runningSince === null || !runningSong || !mid) return;
  const now = performance.now();
  const sec = (now - runningSince) / 1000;
  runningSince = now;
  const runs = ended && runStarted !== null && (now - runStarted) / 1000 >= RUN_MIN_SEC ? 1 : 0;
  if (sec < 0.5 && !runs) return;
  const q = load(mid);
  add(q, runningSong, Math.round(sec), runs);
  save(q);
  // Show it right away in the member's list.
  useTeam.setState((s) => {
    if (!s.me || !runningSong) return {};
    const p = s.me.practice[runningSong] ?? { d: {}, last: '' };
    const day = dayKey();
    const n = runs ? { ...p.n, [day]: (p.n?.[day] ?? 0) + runs } : p.n;
    return {
      me: {
        ...s.me,
        practice: {
          ...s.me.practice,
          [runningSong]: { d: { ...p.d, [day]: (p.d[day] ?? 0) + Math.round(sec) }, last: new Date().toISOString(), ...(n ? { n } : {}) },
        },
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
    if (!q.pending.length && !q.tests?.length) return;
    q.inflight = { batch: uid('pb'), entries: q.pending, tests: q.tests ?? [] };
    q.pending = [];
    q.tests = [];
    save(q);
  }
  sending = true;
  try {
    await call(
      m.bridgeUrl,
      { a: 'practice', team: m.teamId, mid: m.memberId, mt: m.memberToken, batch: q.inflight.batch, entries: q.inflight.entries, tests: q.inflight.tests ?? [] },
      { write: true, timeout: 60_000 },
    );
    const after = load(m.memberId);
    after.inflight = null;
    save(after);
    // Something queued while this batch was on its way (a test score right after a stop).
    if (after.pending.length || after.tests?.length) setTimeout(() => void flushPractice(), 0);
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
      runStarted = runningSince;
    } else if (!now && was) {
      bank(true);
      runningSince = null;
      runStarted = null;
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
    bank(true);
    runningSince = null;
    runStarted = null;
  };
}

/** Keeps one test result for the team (sent with the next practice batch) and shows it right away. */
export function recordTest(entry: Omit<TestEntry, 'at'>): void {
  const mid = useTeam.getState().device.member?.memberId;
  if (!mid) return;
  const at = new Date().toISOString();
  const q = load(mid);
  q.tests = [...(q.tests ?? []), { ...entry, at }];
  save(q);
  useTeam.setState((s) => {
    if (!s.me) return {};
    const bySong = s.me.tests[entry.song] ?? {};
    const r = bySong[entry.track] ?? { n: 0, best: 0, bestAt: '', last: 0, at: '' };
    const best = entry.score >= r.best;
    return {
      me: {
        ...s.me,
        tests: {
          ...s.me.tests,
          [entry.song]: {
            ...bySong,
            [entry.track]: {
              n: r.n + 1,
              best: best ? entry.score : r.best,
              bestAt: best ? at : r.bestAt,
              last: entry.score,
              at,
              pitch: entry.pitch,
              timing: entry.timing,
            },
          },
        },
      },
    };
  });
  void flushPractice();
}
