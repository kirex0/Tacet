/** One summary per task: what it has going on, whether its work landed, and how it stands. Pure: no I/O, no clock. */
import type { SnapshotTask } from "../conductor/snapshot.js";
import type { Card, Landing, PullRequest, TaskMeasure, TaskOutcome, TaskSummary, WorkerInfo } from "../core/types.js";
import { slug } from "../git/worktree.js";

export const QUIET_DAYS = 7;
const DAY_MS = 86_400_000;

export interface TaskInput {
  workers: WorkerInfo[];
  ledger: SnapshotTask[];
  pullRequests: PullRequest[];
  openCards: Card[];
  archived: ReadonlySet<string>;
  /** A task missing from this map has landing "nothing". */
  landing: ReadonlyMap<string, Landing>;
  /** Which integration branches exist and which branch the project folder is on; without it nothing can be landed. */
  land?: { integration: ReadonlySet<string>; branch?: string };
}

const OPEN = new Set(["starting", "running", "idle"]);

/** Group items by key, keeping their order. */
function groupBy<T>(items: T[], key: (item: T) => string | undefined): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === undefined) continue;
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

/** The task's workers together; absent when none of them has a measure. */
function measureOf(workers: WorkerInfo[]): TaskMeasure | undefined {
  const measured = workers.filter((w) => w.measure);
  if (!measured.length) return undefined;
  const peaks = measured.flatMap((w) => (w.measure?.peakContext !== undefined ? [w.measure.peakContext] : []));
  return {
    briefChars: measured.reduce((sum, w) => sum + Object.values(w.measure?.brief ?? {}).reduce((a, b) => a + b, 0), 0),
    ...(peaks.length ? { peakContext: Math.max(...peaks) } : {}),
    sentBack: measured.reduce((sum, w) => sum + Object.values(w.measure?.sentBack ?? {}).reduce((a, b) => a + (b ?? 0), 0), 0),
  };
}

export function summariseTasks(input: TaskInput, now: number, quietDays: number = QUIET_DAYS): TaskSummary[] {
  const byWorker = groupBy(input.workers, (w) => w.taskId);
  const taskOfWorker = new Map(input.workers.map((w) => [w.id, w.taskId]));
  const cards = groupBy(input.openCards, (c) => c.taskId ?? (c.workerId ? taskOfWorker.get(c.workerId) : undefined));
  const entries = new Map(input.ledger.map((e) => [e.task, e]));
  const prs = new Map(input.pullRequests.map((p) => [p.task, p]));
  const ids = new Set([...entries.keys(), ...byWorker.keys(), ...prs.keys()]);

  const out: Array<TaskSummary & { at: number }> = [];
  for (const task of ids) {
    const workers = byWorker.get(task) ?? [];
    const entry = entries.get(task);
    const pr = prs.get(task);
    const openCards = cards.get(task) ?? [];

    const stamps = [entry?.updatedAt, pr?.openedAt, ...openCards.map((c) => c.createdAt)];
    for (const w of workers) stamps.push(w.startedAt, w.endedAt, w.lastReport?.at, w.verification?.at, w.review?.at);
    let at = 0;
    let lastActivity = "";
    for (const s of stamps) {
      const t = s ? Date.parse(s) : NaN;
      if (t > at) { at = t; lastActivity = s as string; }
    }

    const counts = { open: 0, done: 0, failed: 0, stopped: 0 };
    for (const w of workers) {
      if (OPEN.has(w.state)) counts.open++;
      else if (w.state === "failed") counts.failed++;
      else if (w.lastReport?.status === "done") counts.done++;
      else counts.stopped++;
    }

    const landing = input.landing.get(task) ?? "nothing";
    const archived = input.archived.has(task);
    let outcome: TaskOutcome;
    if (archived) outcome = "archived";
    else if (counts.open > 0) outcome = "active";
    else if (openCards.length > 0) outcome = "waiting";
    else if (pr?.state === "merged" || landing === "landed") outcome = "landed";
    else if (landing === "unlanded") outcome = now - at < quietDays * DAY_MS ? "unlanded" : "quiet";
    else outcome = "ended";

    const landBranch = landing === "unlanded" && pr?.state !== "merged" && input.land?.integration.has(`tacet/${slug(task)}`) ? input.land.branch : undefined;

    const measure = measureOf(workers);
    out.push({
      task,
      goal: entry?.goal,
      phase: entry?.phase,
      nextStep: entry?.nextStep,
      workers: counts,
      workerIds: [...workers].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).map((w) => w.id),
      pr: pr && { number: pr.number, url: pr.url, state: pr.state, checks: pr.checks },
      landing,
      canLand: landBranch !== undefined,
      ...(landBranch !== undefined ? { landBranch } : {}),
      outcome,
      archived,
      lastActivity,
      ...(measure ? { measure } : {}),
      at,
    });
  }
  out.sort((a, b) => b.at - a.at);
  return out.map(({ at: _at, ...summary }) => summary);
}
