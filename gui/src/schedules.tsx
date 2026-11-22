import { useEffect, useRef, useState } from "react";
import type { ScheduleInfo, ScheduleRun, WorkerInfo } from "../../src/core/types.ts";
import { clock, Icon, phaseOf, Prose, StatusDot, Tile, useAction, type Phase } from "./parts.tsx";
import { api } from "./store.ts";

const RUN_PHASE: Record<ScheduleRun["status"], Phase> = { running: "working", needs_you: "waiting", done: "ready", failed: "failed" };
const RUN_LABEL: Record<ScheduleRun["status"], string> = { running: "Running", needs_you: "Waiting on a card", done: "Done", failed: "Failed" };
const RUN_TONE = { running: "accent", needs_you: "amber", done: "green", failed: "red" } as const;

const SEEN_KEY = "tacet.schedules.seen";

/** When the Schedules screen was last open, as an ISO time. Kept in this browser only. */
export function readSeen(): string {
  try {
    const stored = localStorage.getItem(SEEN_KEY);
    if (stored) return stored;
  } catch {
    // Storage can be blocked; the count then starts from now.
  }
  return new Date().toISOString();
}

export function writeSeen(at: string): void {
  try {
    localStorage.setItem(SEEN_KEY, at);
  } catch {
    // Not worth failing over.
  }
}

/** Runs that finished after `seen`. */
export function finishedSince(runs: Record<string, ScheduleRun[]>, seen: string): number {
  const since = Date.parse(seen);
  return Object.values(runs)
    .flat()
    .filter((run) => (run.status === "done" || run.status === "failed") && Date.parse(run.endedAt ?? run.startedAt) > since).length;
}

function relative(iso: string, now: number): string {
  const minutes = Math.ceil((Date.parse(iso) - now) / 60_000);
  if (minutes <= 0) return "due now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `in ${days} days`;
}

function started(at: string, now: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now).toDateString() === date.toDateString();
  return today ? clock(at) : `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${clock(at)}`;
}

function took(run: ScheduleRun, now: number): string {
  const minutes = Math.floor(((run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt)) / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function Schedules({ schedules, runs, workers, expand, onOpenWorker }: { schedules: ScheduleInfo[]; runs: Record<string, ScheduleRun[]>; workers: Record<string, WorkerInfo>; expand?: string; onOpenWorker: (workerId: string) => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>Schedules</h1>
        <p>Prompts the conductor runs on a timer. Every run is kept here, with what the conductor said and the workers it started.</p>
      </header>

      {schedules.length === 0 ? (
        <div className="card empty">No schedules. Ask the conductor to do something regularly, for example: every weekday at 9, check the open pull requests.</div>
      ) : (
        <ul className="rows">
          {schedules.map((schedule) => (
            <ScheduleCard key={schedule.name} schedule={schedule} runs={runs[schedule.name] ?? []} workers={workers} now={now} expanded={schedule.name === expand} onOpenWorker={onOpenWorker} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ScheduleCard({ schedule, runs, workers, now, expanded, onOpenWorker }: { schedule: ScheduleInfo; runs: ScheduleRun[]; workers: Record<string, WorkerInfo>; now: number; expanded: boolean; onOpenWorker: (workerId: string) => void }) {
  // Opened from a /schedules <name> command, the card starts with its runs showing and is brought into view.
  const [open, setOpen] = useState(expanded);
  const card = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (expanded) card.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);
  const [confirming, setConfirming] = useState(false);
  const { error, busy, run } = useAction();
  const base = `/schedules/${encodeURIComponent(schedule.name)}`;
  const last = schedule.lastRunStatus;
  const next = schedule.paused ? "Paused" : schedule.nextDue ? relative(schedule.nextDue, now).replace(/^./, (c) => c.toUpperCase()) : "Not scheduled";

  return (
    <li className="card sched" data-paused={schedule.paused} ref={card}>
      <div className="row">
        <Tile tone={schedule.paused ? "neutral" : last ? RUN_TONE[last] : "accent"}>
          <Icon name="clock" size={22} />
        </Tile>
        <div className="row-main">
          <div className="label">{schedule.when}</div>
          <strong>{schedule.name}</strong>
          <p>
            {next}
            {last && (
              <span className="sched-last">
                {" · "}
                <StatusDot phase={RUN_PHASE[last]} /> {RUN_LABEL[last]}
              </span>
            )}
          </p>
        </div>
      </div>

      <div className="sched-actions">
        <button className="ghost" disabled={busy} onClick={() => run(api("POST", `${base}/run`).then(() => setOpen(true)))}>
          Run now
        </button>
        <button className="ghost" disabled={busy} onClick={() => run(api("POST", `${base}/${schedule.paused ? "resume" : "pause"}`))}>
          {schedule.paused ? "Resume" : "Pause"}
        </button>
        {confirming ? (
          <>
            <button className="danger" disabled={busy} onClick={() => run(api("DELETE", base))}>
              Really remove?
            </button>
            <button className="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button className="danger" onClick={() => setConfirming(true)}>
            Remove
          </button>
        )}
        <button className="ghost sched-toggle" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
          {open ? "Hide runs" : `Runs · ${schedule.runs}`}
        </button>
      </div>
      {error && <p className="error sched-error">{error}</p>}

      {open && (
        <div className="sched-runs">
          <p className="quiet">Sent to the conductor: {schedule.prompt}</p>
          {runs.length === 0 ? (
            <p className="quiet">It has not run yet. Run now starts it at once.</p>
          ) : (
            <ol className="runs">
              {runs.map((item) => (
                <RunEntry key={item.id} run={item} workers={workers} now={now} onOpenWorker={onOpenWorker} />
              ))}
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

function RunEntry({ run, workers, now, onOpenWorker }: { run: ScheduleRun; workers: Record<string, WorkerInfo>; now: number; onOpenWorker: (workerId: string) => void }) {
  return (
    <li className="run" data-status={run.status}>
      <div className="run-head">
        <StatusDot phase={RUN_PHASE[run.status]} />
        <strong>{RUN_LABEL[run.status]}</strong>
        <span className="quiet">
          {started(run.startedAt, now)} · {run.trigger === "manual" ? "run by you" : "on its timer"} · {took(run, now)}
          {run.status === "running" ? " so far" : ""}
        </span>
      </div>

      {run.error && <p className="error block">{run.error}</p>}
      {run.replies.map((reply, index) => (
        <Prose key={index} text={reply} />
      ))}
      {run.replies.length === 0 && !run.error && <p className="quiet">{run.status === "running" ? "The conductor has not replied yet." : "The conductor said nothing."}</p>}

      {run.workers.length > 0 && (
        <ul className="steps run-workers">
          {run.workers.map((worker) => {
            const live = workers[worker.id];
            const phase: Phase = live ? phaseOf(live) : worker.state === "failed" ? "failed" : worker.state === "stopped" ? "stopped" : worker.state === "idle" ? "ready" : "working";
            const line = (
              <>
                <span className="run-worker-name">
                  <StatusDot phase={phase} />
                  <span>
                    {worker.taskId} <span className="quiet">{[worker.agent, worker.model].filter(Boolean).join(" · ")}</span>
                  </span>
                </span>
                <span className="step-status">{worker.report ? worker.report.status : worker.state}</span>
              </>
            );
            return (
              <li key={worker.id}>
                <div className="run-worker-body">
                  {live ? (
                    <button type="button" className="run-worker" onClick={() => onOpenWorker(worker.id)} aria-label={`Open worker on ${worker.taskId}`}>
                      {line}
                    </button>
                  ) : (
                    <div className="run-worker">{line}</div>
                  )}
                  {worker.report?.summary && <p className="quiet run-summary">{worker.report.summary}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}
