import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { useEditor } from "../../store/projectStore";
import { useMixer } from "../../store/mixerStore";
import { useTools } from "../../store/toolsStore";
import { engine } from "../../audio/engine";
import { retryScore } from "../../dsp/takeProcessor";
import { useT } from "../../i18n";
import type { PartRef, TestRecord } from "../../team/types";
import type { TakeScore } from "../../types/dsp";
import { gradeTone } from "../tools/ScoringTool";
import { StopIcon } from "../icons";
import { dateText } from "../team/teamUi";

/**
 * Self-test: pick a part, press Test, sing it from bar 1 with the other parts,
 * press Stop. The take is graded against the score (dsp/score.ts, the same
 * grading as the editor's Scoring tool). Built for a phone held sideways.
 * Members pass `onResult` to send the score to the team (team/practice.ts);
 * others keep it on this device (useLocalTests).
 */

type Run =
  | { phase: "arming" | "recording"; track: string; prevRecId: string | null }
  | { phase: "scoring"; track: string; recId: string }
  | { phase: "done"; track: string; result: TakeScore };

const TONE_TEXT = {
  good: "text-emerald-300",
  fair: "text-amber-300",
  poor: "text-red-300",
} as const;
const TONE_BAR = {
  good: "bg-emerald-500",
  fair: "bg-amber-500",
  poor: "bg-red-500",
} as const;

const LOCAL_KEY = "sss.localTests.v1";
type LocalTests = Record<string, Record<string, TestRecord>>;

function readLocal(): LocalTests {
  try {
    return (
      (JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "{}") as LocalTests) ?? {}
    );
  } catch {
    return {};
  }
}

/** Adds one result to a part's record (count, best, last). */
export function addTestResult(
  r: TestRecord | undefined,
  score: number,
  pitch: number | null,
  timing: number,
  at: string,
): TestRecord {
  const prev = r ?? { n: 0, best: 0, bestAt: "", last: 0, at: "" };
  const best = score >= prev.best;
  return {
    n: prev.n + 1,
    best: best ? score : prev.best,
    bestAt: best ? at : prev.bestAt,
    last: score,
    at,
    pitch,
    timing,
  };
}

/** Test results kept on this device for one song (leader and solo use: nothing to send them to). */
export function useLocalTests(
  songId: string,
): [Record<string, TestRecord>, (trackId: string, r: TakeScore) => void] {
  const [all, setAll] = useState<LocalTests>(readLocal);
  const add = (trackId: string, r: TakeScore) => {
    const next = readLocal();
    const bySong = next[songId] ?? {};
    bySong[trackId] = addTestResult(
      bySong[trackId],
      Math.round(r.totalPct),
      r.pitchPct === null ? null : Math.round(r.pitchPct),
      Math.round(r.timingPct),
      new Date().toISOString(),
    );
    next[songId] = bySong;
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(next));
    } catch {
      /* kept for this visit only */
    }
    setAll(next);
  };
  return [all[songId] ?? {}, add];
}

export function PartTest({
  parts,
  mine,
  track,
  onTrack,
  records,
  onResult,
  shared = false,
  buttonClass = "h-10 px-3 text-sm",
}: {
  parts: PartRef[];
  /** The part handed out to this member, marked in the list. */
  mine?: string;
  track: string;
  onTrack: (trackId: string) => void;
  /** trackId -> earlier results, shown next to each part. */
  records?: Record<string, TestRecord>;
  onResult: (trackId: string, result: TakeScore) => void;
  /** The result goes to the team leader. */
  shared?: boolean;
  buttonClass?: string;
}) {
  const t = useT();
  const [sheet, setSheet] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const { transport, message } = useMixer(
    useShallow((s) => ({ transport: s.transport, message: s.message })),
  );
  const rec = useMixer((s) => (run ? (s.recordings[run.track] ?? null) : null));
  const job = useTools((s) => (run ? s.scores[run.track] : undefined));
  const tests = records;
  const reported = useRef<string | null>(null);

  // Follow the take: arming -> recording -> scoring -> done (or back to nothing when cancelled).
  useEffect(() => {
    if (!run) return;
    if (run.phase === "arming") {
      if (transport !== "stopped") setRun({ ...run, phase: "recording" });
      else if (message) setRun(null);
    } else if (run.phase === "recording" && transport === "stopped") {
      if (rec && rec.id !== run.prevRecId)
        setRun({ phase: "scoring", track: run.track, recId: rec.id });
      else setRun(null);
    } else if (
      run.phase === "scoring" &&
      job?.status === "done" &&
      job.result.recordingId === run.recId
    ) {
      setRun({ phase: "done", track: run.track, result: job.result });
      if (reported.current !== run.recId) {
        reported.current = run.recId;
        onResult(run.track, job.result);
      }
    }
  }, [run, transport, message, rec, job, onResult]);

  const start = () => {
    setSheet(false);
    const ed = useEditor.getState();
    ed.setActiveTrack(track);
    ed.setCursor(track, 0, 0);
    useMixer.setState({ message: null });
    useMixer.getState().setRecordKind("audio");
    setRun({
      phase: "arming",
      track,
      prevRecId: useMixer.getState().recordings[track]?.id ?? null,
    });
    void engine.record(track, 0);
  };

  const partName = (id: string) =>
    parts.find((p) => p.trackId === id)?.name ?? "";
  const stopped = transport === "stopped";

  return (
    <>
      <button
        type="button"
        onClick={() => setSheet(true)}
        disabled={!stopped || run !== null}
        className={`flex ${buttonClass} shrink-0 items-center gap-1 rounded-lg bg-violet-600 font-bold uppercase tracking-wide text-white active:bg-violet-700 disabled:bg-slate-700 disabled:text-slate-400`}
        aria-label={t("Test my singing")}
      >
        {t("Test")}
      </button>
      {createPortal(
        <>
          {(run?.phase === "arming" || run?.phase === "recording") && (
            <div
              className="fixed inset-x-0 bottom-0 z-40 flex items-center gap-3 border-t border-red-500/50 bg-slate-950/95 px-3 py-2"
              style={{
                paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))",
                paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
                paddingRight: "max(0.75rem, env(safe-area-inset-right))",
              }}
            >
              <span className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-red-500" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-red-200">
                  {transport === "countIn" || run.phase === "arming"
                    ? t("Test: count-in")
                    : t("Test: singing {part}", { part: partName(run.track) })}
                </div>
                <div className="truncate text-xs text-slate-400">
                  {t(
                    "Press Stop when you finish. Notes you do not sing count as missed.",
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => engine.halt()}
                className="flex h-12 shrink-0 items-center gap-2 rounded-xl bg-red-600 px-5 text-base font-semibold text-white active:bg-red-700"
              >
                <StopIcon size={18} />
                {t("Stop and grade")}
              </button>
            </div>
          )}

          {sheet && (
            <Overlay
              onClose={() => setSheet(false)}
              label={t("Test my singing")}
            >
              <div className="flex min-h-0 flex-1 flex-col gap-3 landscape:flex-row">
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-sm font-semibold text-slate-100">
                    {t("Choose the part to test")}
                  </p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {parts.map((p) => (
                      <button
                        key={p.trackId}
                        type="button"
                        onClick={() => onTrack(p.trackId)}
                        aria-pressed={track === p.trackId}
                        className={`min-h-[3rem] rounded-xl border px-3 py-2 text-left text-sm ${
                          track === p.trackId
                            ? "border-violet-400 bg-violet-600/25 text-white"
                            : "border-slate-700 bg-slate-800/60 text-slate-200 active:bg-slate-700"
                        }`}
                      >
                        <div className="truncate font-semibold">{p.name}</div>
                        <TestLine
                          rec={tests?.[p.trackId]}
                          mine={p.trackId === mine}
                        />
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col justify-end gap-2 landscape:w-56">
                  <p className="text-xs leading-relaxed text-slate-400">
                    {t(
                      "You sing from bar 1 after a one-bar count-in, with the other parts playing. Use earphones so the guide does not reach the microphone.",
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={start}
                    className="h-14 rounded-xl bg-violet-600 text-lg font-bold text-white active:bg-violet-700"
                  >
                    {t("Start test ({part})", { part: partName(track) })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSheet(false)}
                    className="h-11 rounded-xl border border-slate-700 text-sm text-slate-300"
                  >
                    {t("Cancel")}
                  </button>
                </div>
              </div>
            </Overlay>
          )}

          {(run?.phase === "scoring" || run?.phase === "done") && (
            <Overlay
              onClose={() => run.phase === "done" && setRun(null)}
              label={t("Test result")}
            >
              {run.phase === "scoring" ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 py-4">
                  {job?.status === "error" ? (
                    <>
                      <p className="text-sm text-red-300">{t(job.error)}</p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => retryScore(run.track)}
                          className="h-11 rounded-xl bg-slate-700 px-4 text-sm text-white"
                        >
                          {t("Retry")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRun(null)}
                          className="h-11 rounded-xl border border-slate-700 px-4 text-sm text-slate-300"
                        >
                          {t("Close")}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="text-sm text-slate-200">
                        {t("Grading your take")}
                      </p>
                      <div className="h-2 w-64 max-w-full overflow-hidden rounded bg-slate-800">
                        <div
                          className="h-full bg-violet-500 transition-all"
                          style={{
                            width: `${Math.round((job?.status === "running" ? job.progress : 0) * 100)}%`,
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <Result
                  result={run.result}
                  part={partName(run.track)}
                  record={tests?.[run.track]}
                  shared={shared}
                  onAgain={() => {
                    setRun(null);
                    onTrack(run.track);
                    setSheet(true);
                  }}
                  onClose={() => setRun(null)}
                />
              )}
            </Overlay>
          )}
        </>,
        document.body,
      )}
    </>
  );
}

function TestLine({
  rec,
  mine,
}: {
  rec: TestRecord | undefined;
  mine: boolean;
}) {
  const t = useT();
  return (
    <div className="mt-0.5 truncate text-[11px] text-slate-400">
      {mine && <span className="mr-1 text-blue-300">{t("My part")}</span>}
      {rec
        ? t("Best {best}, {n} tests", { best: rec.best, n: rec.n })
        : t("No test yet")}
    </div>
  );
}

function Result({
  result,
  part,
  record,
  shared,
  onAgain,
  onClose,
}: {
  result: TakeScore;
  part: string;
  record: TestRecord | undefined;
  shared: boolean;
  onAgain: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const total = Math.round(result.totalPct);
  const tone = gradeTone(total / 100);
  const weak = Object.entries(result.measures)
    .filter(([, v]) => v < 0.6)
    .map(([m]) => Number(m) + 1)
    .sort((a, b) => a - b);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 landscape:flex-row landscape:items-center">
      <div className="flex shrink-0 flex-col items-center justify-center landscape:w-44">
        <div className="text-xs text-slate-400">{part}</div>
        <div
          className={`font-mono text-6xl font-bold leading-none ${TONE_TEXT[tone]}`}
        >
          {total}
        </div>
        <div className="mt-1 text-xs text-slate-400">
          {t("points out of 100")}
        </div>
        {record && record.n > 1 && (
          <div className="mt-1 text-xs text-slate-300">
            {t("Best {best} ({date})", {
              best: record.best,
              date: dateText(record.bestAt),
            })}
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {result.pitchPct !== null && (
          <Meter label={t("Pitch")} value={result.pitchPct} />
        )}
        <Meter label={t("Timing")} value={result.timingPct} />
        {weak.length > 0 && (
          <p className="text-xs text-slate-300">
            {t("Bars to practise: {bars}", {
              bars:
                weak.slice(0, 12).join(", ") + (weak.length > 12 ? " …" : ""),
            })}
          </p>
        )}
        <p className="text-[11px] text-slate-500">
          {shared
            ? t("The score is shared with your team leader.")
            : t("The score is kept on this device.")}
        </p>
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={onAgain}
            className="h-11 flex-1 rounded-xl bg-violet-600 text-sm font-semibold text-white active:bg-violet-700"
          >
            {t("Test again")}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-11 flex-1 rounded-xl border border-slate-700 text-sm text-slate-300"
          >
            {t("Close")}
          </button>
        </div>
      </div>
    </div>
  );
}

function Meter({ label, value }: { label: string; value: number }) {
  const tone = gradeTone(value / 100);
  return (
    <div className="flex items-center gap-2">
      <span className="w-14 shrink-0 text-xs text-slate-400">{label}</span>
      <div className="h-2.5 flex-1 overflow-hidden rounded bg-slate-800">
        <div
          className={`h-full ${TONE_BAR[tone]}`}
          style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
        />
      </div>
      <span className="w-11 text-right font-mono text-sm text-slate-200">
        {Math.round(value)}%
      </span>
    </div>
  );
}

function Overlay({
  onClose,
  label,
  children,
}: {
  onClose: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="flex max-h-full w-full max-w-3xl flex-col overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-3 sm:p-4"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
