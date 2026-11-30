/**
 * The dashboard's GUI logic, with no DOM: what each event refreshes, the "doing now" line, grouping, money and the reducer's new fields.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttentionItem, GatewayEvent, WorkerInfo } from "../src/core/types.js";
import { OPEN_OUTCOMES, OUTCOME_LABEL, askText, contextShare, doingNow, formatMoney, groupWorkers, refreshesOn, turnLabel, type Refresh } from "../gui/src/dashboard.js";
import { initial, reduce } from "../gui/src/reducer.js";

const worker = (extra: Partial<WorkerInfo> = {}): WorkerInfo =>
  ({ id: "w1", taskId: "t1", agent: "claude", state: "running", turns: 1, startedAt: "2026-11-25T10:00:00.000Z", tags: [], isolated: true, ...extra }) as WorkerInfo;

const ev = (e: Record<string, unknown>, seq = 1): GatewayEvent => ({ seq, at: "2026-11-25T10:00:00.000Z", ...e }) as GatewayEvent;

test("refreshesOn maps each event to what it can change", () => {
  const w = worker();
  const all: Refresh[] = ["tasks", "attention", "metrics"];
  for (const type of ["worker.started", "worker.turn_started", "worker.turn_ended", "worker.ended", "worker.recovered"]) {
    assert.deepEqual(refreshesOn(ev({ type, worker: w })), all, type);
  }
  for (const type of ["worker.report", "worker.checks", "worker.review", "worker.stuck", "worker.overlap"]) {
    assert.deepEqual(refreshesOn(ev({ type, workerId: "w1" })), all, type);
  }
  assert.deepEqual(refreshesOn(ev({ type: "worker.update", workerId: "w1", update: { kind: "usage", usage: { cost: { amount: 1, currency: "USD" } } } })), ["metrics"]);
  assert.deepEqual(refreshesOn(ev({ type: "worker.update", workerId: "w1", update: { kind: "usage", usage: { contextUsed: 5, contextSize: 10 } } })), [], "only a cost moves the pulse");
  assert.deepEqual(refreshesOn(ev({ type: "worker.update", workerId: "w1", update: { kind: "text", text: "x" } })), []);
  assert.deepEqual(refreshesOn(ev({ type: "worker.files", workerId: "w1", total: 1, artifacts: 0 })), ["artifacts"]);
  assert.deepEqual(refreshesOn(ev({ type: "card.raised" })), all);
  assert.deepEqual(refreshesOn(ev({ type: "card.resolved" })), all);
  assert.deepEqual(refreshesOn(ev({ type: "question.asked" })), ["attention", "metrics"]);
  assert.deepEqual(refreshesOn(ev({ type: "question.answered" })), ["attention", "metrics"]);
  assert.deepEqual(refreshesOn(ev({ type: "pr.changed" })), all);
  for (const type of ["schedule.run", "mcp.status", "attention.dismissed"]) assert.deepEqual(refreshesOn(ev({ type })), ["attention"], type);
  assert.deepEqual(refreshesOn(ev({ type: "task.archived", task: "t1", archived: true })), all);
  assert.deepEqual(refreshesOn(ev({ type: "chat.delta", text: "x" })), []);
});

test("doingNow prefers the plan step in progress, then an unfinished tool, then thinking", () => {
  const plan = [{ content: "Done step", status: "completed" }, { content: "Write the parser", status: "in_progress" }];
  const tools = [{ title: "Read a.ts", status: "completed" }, { title: "Run tests", status: "in_progress" }, { title: "Edit b.ts", status: "failed" }];
  assert.equal(doingNow(worker(), plan, tools), "Write the parser");
  assert.equal(doingNow(worker(), [], tools), "Run tests");
  assert.equal(doingNow(worker(), undefined, [{ title: "x", status: "completed" }]), "Thinking");
  assert.equal(doingNow(worker()), "Thinking");
  assert.equal(doingNow(worker({ state: "starting" })), "Starting");
  assert.equal(doingNow(worker({ waitingOn: "q1" }), plan), "Waiting for an answer");
  assert.equal(doingNow(worker({ stopping: true, waitingOn: "q1" })), "Writing its summary");
});

test("doingNow shows the report's first line once a worker has stopped", () => {
  const report = { status: "done" as const, summary: "Added the parser.\nSecond line", structured: true, at: "2026-11-25T10:00:00.000Z" };
  assert.equal(doingNow(worker({ state: "stopped", lastReport: report })), "Added the parser.");
  const long = { ...report, summary: "a".repeat(200) };
  assert.equal(doingNow(worker({ state: "stopped", lastReport: long })), `${"a".repeat(120)}…`);
  assert.equal(doingNow(worker({ state: "failed", error: "boom" })), "boom");
  assert.equal(doingNow(worker({ state: "stopped" })), "Stopped");
  assert.equal(doingNow(worker({ state: "failed" })), "Failed");
});

test("groupWorkers keeps the Board's four lanes when grouping by phase", () => {
  const ws = [worker({ id: "a", state: "running" }), worker({ id: "b", state: "failed" }), worker({ id: "c", state: "stopped" })];
  const lanes = groupWorkers(ws, "phase");
  assert.deepEqual(lanes.map((l) => l.label), ["Working", "Waiting on you", "Reported", "Closed"]);
  assert.deepEqual(lanes.map((l) => l.workers.map((w) => w.id)), [["a"], [], [], ["b", "c"]]);
  const tasks = groupWorkers([worker({ id: "a", taskId: "old", startedAt: "2026-11-24T10:00:00.000Z" }), worker({ id: "b", taskId: "new", startedAt: "2026-11-25T12:00:00.000Z" }), worker({ id: "c", taskId: "old", startedAt: "2026-11-24T11:00:00.000Z" })], "task");
  assert.deepEqual(tasks.map((g) => g.key), ["new", "old"]);
  assert.deepEqual(tasks[1]!.workers.map((w) => w.id), ["a", "c"]);
});

test("formatMoney shows a dash for nothing and keeps currencies apart", () => {
  assert.equal(formatMoney([]), "–");
  assert.equal(formatMoney([{ amount: 1.5, currency: "USD" }, { amount: 310, currency: "credits" }]), "$1.50 · 310 credits");
  assert.equal(formatMoney([{ amount: 2, currency: "EUR" }, { amount: 3.456, currency: "GBP" }]), "€2.00 · £3.46");
  assert.equal(turnLabel(41, 200), "41 / 200");
  assert.equal(turnLabel(41), "41");
});

test("contextShare is undefined without a window size", () => {
  assert.equal(contextShare(undefined), undefined);
  assert.equal(contextShare({ contextUsed: 5 }), undefined);
  assert.equal(contextShare({ contextUsed: 5, contextSize: 0 }), undefined);
  assert.equal(contextShare({ contextUsed: 1, contextSize: 3 }), 33);
});

test("labels and ask text follow the brief", () => {
  assert.equal(OUTCOME_LABEL.unlanded, "Not in your branch");
  assert.deepEqual([...OPEN_OUTCOMES], ["active", "waiting", "unlanded", "quiet"]);
  const item = (extra: Partial<AttentionItem>): AttentionItem => ({ id: "i", kind: "card", title: "T", at: "x", dismissable: false, ...extra });
  assert.equal(askText(item({ kind: "failed", workerId: "w1", taskId: "t1", detail: "boom" })), 'Worker w1 on t1 failed. It reported: "boom". What do you suggest?');
  assert.equal(askText(item({ kind: "failed", workerId: "w1", taskId: "t1" })), "Worker w1 on t1 failed. What do you suggest?");
  assert.equal(askText(item({ kind: "failed", workerId: "w1", taskId: "t1", detail: "  " })), "Worker w1 on t1 failed. What do you suggest?");
  assert.equal(askText(item({ kind: "quiet", taskId: "t1" })), "Task t1 has work that is not in your branch, and nothing has happened on it for a while. What should we do with it?");
  assert.equal(askText(item({ title: "Checks" })), 'About "Checks" on the dashboard: what do you suggest?');
});

test("the reducer records turn starts, file counts and the seq each refresh last moved at", () => {
  assert.deepEqual(initial.refresh, { tasks: 0, attention: 0, metrics: 0, artifacts: 0 });
  let s = reduce(initial, { type: "event", event: ev({ type: "worker.turn_started", worker: worker() }, 5) });
  assert.equal(s.turnStarts.w1, "2026-11-25T10:00:00.000Z");
  assert.deepEqual(s.refresh, { tasks: 5, attention: 5, metrics: 5, artifacts: 0 });
  s = reduce(s, { type: "event", event: ev({ type: "worker.files", workerId: "w1", total: 7, artifacts: 2 }, 6) });
  assert.deepEqual(s.fileCounts.w1, { total: 7, artifacts: 2 });
  assert.equal(s.filesSeq.w1, 6);
  assert.deepEqual(s.refresh, { tasks: 5, attention: 5, metrics: 5, artifacts: 6 });
  s = reduce(s, { type: "event", event: ev({ type: "attention.dismissed", id: "x" }, 7) });
  assert.deepEqual(s.refresh, { tasks: 5, attention: 7, metrics: 5, artifacts: 6 });
});

test("an open card stays through chat with the conductor and goes when it is resolved; a done report ends the wait", () => {
  const card = { id: "c1", kind: "question", title: "Worker w1 on t1 asks", body: "Q?", options: [], allowText: true, workerId: "w1", status: "open", createdAt: "2026-11-25T10:00:00.000Z" };
  let s = reduce(initial, { type: "event", event: ev({ type: "worker.started", worker: worker() }, 1) });
  s = reduce(s, { type: "event", event: ev({ type: "question.asked", workerId: "w1", questionId: "q-1", text: "Q?", category: "scope", route: "card" }, 2) });
  s = reduce(s, { type: "event", event: ev({ type: "card.raised", card }, 3) });
  s = reduce(s, { type: "event", event: ev({ type: "chat.message", from: "human", text: "something else first" }, 4) });
  s = reduce(s, { type: "event", event: ev({ type: "chat.message", from: "conductor", text: "sure" }, 5) });
  assert.deepEqual(s.cards.map((c) => c.id), ["c1"]);
  assert.equal(s.workers.w1!.waitingOn, "q-1");
  s = reduce(s, { type: "event", event: ev({ type: "worker.report", workerId: "w1", report: { status: "done", summary: "ok", structured: true, at: "2026-11-25T10:01:00.000Z" } }, 6) });
  assert.equal(s.workers.w1!.waitingOn, undefined);
  s = reduce(s, { type: "event", event: ev({ type: "card.resolved", card: { ...card, status: "expired" } }, 7) });
  assert.deepEqual(s.cards, []);
});
