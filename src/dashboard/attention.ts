/** What needs the human, worked out from the gateway's state. Pure: the same state gives the same items. */
import { createHash } from "node:crypto";
import { changedCheckPhrase, verificationReason } from "../core/verification.js";
import type { AttentionItem, Card, McpServerInfo, PullRequest, ScheduleRun, TaskSummary, WorkerInfo } from "../core/types.js";

export const BUDGET_SHARE = 0.8;

export interface AttentionInput {
  workers: WorkerInfo[];
  openCards: Card[];
  pullRequests: Array<PullRequest & { headSha?: string }>;
  runs: ScheduleRun[];
  mcp: McpServerInfo[];
  turns: { today: number; maxPerDay?: number; date: string };
  /** Including archived ones, so their items can be left out. */
  tasks: TaskSummary[];
  dismissed: ReadonlySet<string>;
}

const h8 = (x: string) => createHash("sha1").update(x).digest("hex").slice(0, 8);

export function attentionItems(input: AttentionInput): AttentionItem[] {
  const outcomes = new Map(input.tasks.map((t) => [t.task, t.outcome]));
  // An archived task's items all leave. Landing settles only overlaps: a failure stays until it is resolved, archived or dismissed.
  const archived = (task: string) => outcomes.get(task) === "archived";
  const settled = (task: string) => { const o = outcomes.get(task); return o === "archived" || o === "landed"; };
  const items: AttentionItem[] = [];
  const add = (item: Omit<AttentionItem, "dismissable">) => items.push({ ...item, dismissable: true });

  for (const c of input.openCards) {
    items.push({ id: `card:${c.id}`, kind: "card", title: c.title, at: c.createdAt, dismissable: false, cardId: c.id, workerId: c.workerId, taskId: c.taskId });
  }

  const byId = new Map(input.workers.map((w) => [w.id, w]));
  for (const w of input.workers) {
    if (archived(w.taskId)) continue;
    const base = { workerId: w.id, taskId: w.taskId };
    if (w.stuck && !input.openCards.some((c) => c.kind === "stuck" && c.workerId === w.id)) {
      add({ id: `stuck:${w.id}:${w.stuck.since}`, kind: "stuck", title: `Worker ${w.id} looks stuck`, detail: w.stuck.detail, at: w.stuck.since, ...base });
    }
    if (w.state === "failed" && !w.handedTo) {
      const at = w.endedAt ?? w.startedAt;
      add({ id: `failed:${w.id}:${at}`, kind: "failed", title: `Worker ${w.id} failed`, detail: w.error, at, ...base });
    }
    const v = w.verification;
    // Not once a person stopped the worker or its work was merged: nobody is going to fix that branch.
    if (v?.status === "failed" && w.state !== "starting" && w.state !== "running" && w.stoppedBy !== "human" && !w.merged) {
      const reason = verificationReason(v);
      add({ id: `checks:${w.id}:${v.at}`, kind: "checks", title: `Checks failing on ${w.id}'s branch`, detail: reason || undefined, at: v.at, ...base });
    }
    // Information, not a failure: the checks may pass while running less than they did. It leaves with the verification that found it.
    if (v?.changedChecks?.length && w.state !== "starting" && w.state !== "running") {
      const names = v.changedChecks.map((c) => c.name);
      add({
        id: `checks-changed:${w.id}:${v.at}`, kind: "checks_changed", title: `Worker ${w.id} changed what the ${names.join(", ")} check${names.length === 1 ? "" : "s"} run${names.length === 1 ? "s" : ""}`,
        detail: v.changedChecks.map(changedCheckPhrase).join("; "), at: v.at, ...base,
      });
    }
    // A merged worker's review no longer holds up anything, the same as its overlaps.
    if (!w.merged && w.review && (w.review.status === "changes_requested" || w.review.status === "unclear")) {
      const title = w.review.status === "changes_requested" ? `Review of ${w.id} asks for changes` : `Review of ${w.id} was unclear`;
      add({ id: `review:${w.id}:${w.review.at}`, kind: "review", title, detail: w.review.summary, at: w.review.at, ...base });
    }
    for (const o of w.overlaps ?? []) {
      const other = byId.get(o.with);
      if (w.id > o.with || w.merged || other?.merged || settled(w.taskId) || (other && settled(other.taskId))) continue;
      const sorted = [...o.files].sort();
      add({
        id: `overlap:${w.id}:${o.with}:${h8(sorted.join("\n"))}`, kind: "overlap", title: `${w.id} and ${o.with} changed the same files`,
        detail: sorted.slice(0, 4).join(", "), at: other && other.startedAt > w.startedAt ? other.startedAt : w.startedAt, ...base, otherWorkerId: o.with,
      });
    }
  }

  for (const p of input.pullRequests) {
    if (p.state !== "open" || archived(p.task)) continue;
    const key = p.headSha ?? String(p.number);
    if (p.checks === "failed") add({ id: `pr-checks:${p.task}:${key}`, kind: "pr_checks", title: `Checks failing on pull request #${p.number}`, at: p.openedAt, taskId: p.task, url: p.url });
    if (p.checks === "passed") add({ id: `pr-ready:${p.task}:${key}`, kind: "pr_ready", title: `Pull request #${p.number} is ready to merge`, at: p.openedAt, taskId: p.task, url: p.url });
  }

  for (const r of input.runs) {
    const waiting = r.status === "needs_you" && !input.openCards.some((c) => c.scheduleRun === r.id);
    if (r.status !== "failed" && !waiting) continue;
    add({
      id: `run:${r.id}:${r.status}`, kind: "schedule_run", title: r.status === "failed" ? `Schedule ${r.schedule} failed` : `Schedule ${r.schedule} is waiting for you`,
      detail: r.error, at: r.endedAt ?? r.startedAt, runId: r.id, schedule: r.schedule,
    });
  }

  for (const m of input.mcp) {
    if (m.status !== "unavailable") continue;
    add({ id: `mcp:${m.name}:${h8(m.reason ?? "")}`, kind: "mcp", title: `MCP server ${m.name} is unavailable`, detail: m.reason, at: `${input.turns.date}T00:00:00.000Z`, server: m.name });
  }

  const { today, maxPerDay, date } = input.turns;
  // The day's budget card has no task; while it is open, it is the item.
  const dayCard = input.openCards.some((c) => c.kind === "budget" && !c.taskId);
  if (maxPerDay !== undefined && today >= Math.ceil(BUDGET_SHARE * maxPerDay) && !dayCard) {
    add({ id: `budget:${date}`, kind: "budget", title: `${today} of ${maxPerDay} turns used today`, at: `${date}T00:00:00.000Z` });
  }

  for (const t of input.tasks) {
    if (t.outcome === "quiet") add({ id: `quiet:${t.task}:${t.lastActivity}`, kind: "quiet", title: `Task ${t.task} has gone quiet`, at: t.lastActivity, taskId: t.task });
  }

  return items
    .filter((i) => !i.dismissable || !input.dismissed.has(i.id))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
