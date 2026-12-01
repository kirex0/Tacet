/**
 * The dashboard's logic with no DOM: which events make it read the gateway again, what a worker is doing now, how workers
 * are grouped, and how money, turns and context are written.
 */
import type { AttentionItem, GatewayEvent, Money, TaskOutcome, WorkerInfo, WorkerUsage } from "../../src/core/types.js";
import { phaseOf, STATUS_LABEL, type Phase } from "./phase.js";

export type Refresh = "tasks" | "attention" | "metrics" | "artifacts";

const ALL: Refresh[] = ["tasks", "attention", "metrics"];

/** What an event can change on the dashboard, so the page reads only those lists again. */
export function refreshesOn(event: GatewayEvent): Refresh[] {
  switch (event.type) {
    case "worker.started":
    case "worker.turn_started":
    case "worker.turn_ended":
    case "worker.ended":
    case "worker.recovered":
    case "worker.report":
    case "worker.checks":
    case "worker.review":
    case "worker.stuck":
    case "worker.overlap":
    case "card.raised":
    case "card.resolved":
    case "pr.changed":
    case "task.archived":
    case "task.landed":
    case "task.land_failed":
      return [...ALL];
    case "worker.update":
      // Only a cost moves the pulse; context use is shown from the worker itself.
      return event.update.kind === "usage" && event.update.usage.cost ? ["metrics"] : [];
    case "worker.files":
      return ["artifacts"];
    case "question.asked":
    case "question.answered":
      return ["attention", "metrics"];
    case "schedule.run":
    case "mcp.status":
    case "attention.dismissed":
      return ["attention"];
    default:
      return [];
  }
}

/** One line on what a worker is doing, in the order people would ask: stopping, blocked, starting, then its plan or tools. */
export function doingNow(worker: WorkerInfo, plan?: Array<{ content: string; status?: string }>, tools?: Array<{ title: string; status: string }>): string {
  if (worker.stopping) return "Writing its summary";
  if (worker.waitingOn) return "Waiting for an answer";
  if (worker.state === "starting") return "Starting";
  if (worker.state === "running") {
    const step = plan?.find((entry) => entry.status === "in_progress");
    if (step) return step.content;
    const open = tools?.filter((tool) => tool.status !== "completed" && tool.status !== "failed").at(-1);
    return open ? open.title : "Thinking";
  }
  const first = worker.lastReport?.summary.split("\n")[0]?.trim();
  if (first) return first.length > 120 ? `${first.slice(0, 120)}…` : first;
  return worker.error || STATUS_LABEL[phaseOf(worker)];
}

/** The Board's lanes, in order. */
const LANES: Array<[string, Phase[]]> = [
  ["Working", ["working"]],
  ["Waiting on you", ["waiting", "blocked"]],
  ["Reported", ["ready"]],
  ["Closed", ["stopped", "failed"]],
];

export function groupWorkers(workers: WorkerInfo[], by: "task" | "phase"): Array<{ key: string; label: string; workers: WorkerInfo[] }> {
  if (by === "phase") return LANES.map(([label, phases]) => ({ key: label, label, workers: workers.filter((w) => phases.includes(phaseOf(w))) }));
  const groups = new Map<string, WorkerInfo[]>();
  for (const w of workers) groups.set(w.taskId, [...(groups.get(w.taskId) ?? []), w]);
  const newest = (list: WorkerInfo[]) => Math.max(...list.map((w) => Date.parse(w.startedAt) || 0));
  return [...groups.entries()].sort((a, b) => newest(b[1]) - newest(a[1])).map(([key, list]) => ({ key, label: key, workers: list }));
}

const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

/** Currencies are never added together; nothing measured is a dash, never 0. */
export function formatMoney(costs: Money[]): string {
  if (!costs.length) return "–";
  return costs.map(({ amount, currency }) => (SYMBOL[currency] ? `${SYMBOL[currency]}${amount.toFixed(2)}` : `${Number(amount.toFixed(2))} ${currency}`)).join(" · ");
}

export function turnLabel(today: number, max?: number): string {
  return max === undefined ? `${today}` : `${today} / ${max}`;
}

/** The share of the context window in use, as a rounded percentage. */
export function contextShare(usage?: WorkerUsage): number | undefined {
  if (usage?.contextUsed === undefined || !usage.contextSize) return undefined;
  return Math.round((usage.contextUsed / usage.contextSize) * 100);
}

/** Attention items whose detail is quoted text, not prose: shown as it is, never through the Markdown renderer. */
export function isPlainDetail(kind: AttentionItem["kind"]): boolean {
  return kind === "checks_changed";
}

/** What the "Ask the conductor" button sends for an item. It goes as the human's message, so the worker's words are quoted as its own. */
export function askText(item: AttentionItem): string {
  if (item.kind === "failed") {
    const detail = item.detail?.trim();
    const reported = detail ? ` It reported: "${detail}".` : "";
    return `Worker ${item.workerId} on ${item.taskId} failed.${reported} What do you suggest?`;
  }
  if (item.kind === "quiet") return `Task ${item.taskId} has work that is not in your branch, and nothing has happened on it for a while. What should we do with it?`;
  return `About "${item.title}" on the dashboard: what do you suggest?`;
}

export const OUTCOME_LABEL: Record<TaskOutcome, string> = {
  archived: "Archived",
  active: "Active",
  waiting: "Waiting on you",
  landed: "In your branch",
  unlanded: "Not in your branch",
  quiet: "Quiet",
  ended: "Ended",
};

export const OPEN_OUTCOMES: readonly TaskOutcome[] = ["active", "waiting", "unlanded", "quiet"];
