/** What needs the human: one item per problem, with ids that come back when the problem does. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, McpServerInfo, PullRequest, ScheduleRun, TaskOutcome, TaskSummary, WorkerInfo } from "../src/core/types.js";
import { attentionItems, type AttentionInput } from "../src/dashboard/attention.js";

const worker = (id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id, taskId: "T", profile: "p", agent: "mock", cwd: "/tmp", isolated: true, state: "idle", turns: 1, tags: [], startedAt: "2026-11-20T09:00:00Z", ...extra,
});
const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id, kind: "question", title: "q", body: "", options: [], allowText: false, status: "open", createdAt: "2026-11-20T09:00:00Z", ...extra,
});
const pr = (task: string, extra: Partial<PullRequest & { headSha?: string }> = {}) => ({
  task, number: 7, url: "https://example.test/7", branch: "b", title: "t", state: "open" as const, checks: "none" as const, openedAt: "2026-11-20T09:00:00Z", ...extra,
});
const run = (id: string, extra: Partial<ScheduleRun> = {}): ScheduleRun => ({
  id, schedule: "nightly", trigger: "timer", startedAt: "2026-11-20T09:00:00Z", status: "done", prompt: "", replies: [], workers: [], ...extra,
});
const mcp = (name: string, extra: Partial<McpServerInfo> = {}): McpServerInfo => ({
  name, description: "", runs: "gateway", source: "project", status: "ready", roles: ["worker"], toolCount: 0, ...extra,
});
const task = (name: string, outcome: TaskOutcome, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  task: name, workers: { open: 0, done: 0, failed: 0, stopped: 0 }, workerIds: [], landing: "nothing", canLand: false, outcome, archived: outcome === "archived", lastActivity: "2026-11-10T09:00:00Z", ...extra,
});
const input = (extra: Partial<AttentionInput> = {}): AttentionInput => ({
  workers: [], openCards: [], pullRequests: [], runs: [], mcp: [], turns: { today: 0, date: "2026-11-25" }, tasks: [], dismissed: new Set(), ...extra,
});
const ids = (i: AttentionInput) => attentionItems(i).map((x) => x.id);

test("every open card is an item that cannot be dismissed", () => {
  const items = attentionItems(input({ openCards: [card("c1")], dismissed: new Set(["card:c1"]) }));
  assert.deepEqual(items.map((x) => x.id), ["card:c1"]);
  assert.equal(items[0]!.dismissable, false);
  assert.equal(items[0]!.cardId, "c1");
});

test("a stuck worker with an open stuck card shows once, as the card", () => {
  const w = worker("w1", { stuck: { reason: "silent", detail: "d", since: "2026-11-24T10:00:00Z" } });
  assert.deepEqual(ids(input({ workers: [w] })), ["stuck:w1:2026-11-24T10:00:00Z"]);
  assert.deepEqual(ids(input({ workers: [w], openCards: [card("c1", { kind: "stuck", workerId: "w1" })] })), ["card:c1"]);
});

test("a dismissed failure stays hidden, and a new failure of the same worker comes back", () => {
  const dismissed = new Set(["failed:w1:2026-11-20T10:00:00Z"]);
  const first = worker("w1", { state: "failed", endedAt: "2026-11-20T10:00:00Z", error: "boom" });
  assert.deepEqual(ids(input({ workers: [first], dismissed })), []);
  const again = worker("w1", { state: "failed", endedAt: "2026-11-21T10:00:00Z", error: "boom" });
  const items = attentionItems(input({ workers: [again], dismissed }));
  assert.deepEqual(items.map((x) => x.id), ["failed:w1:2026-11-21T10:00:00Z"]);
  assert.equal(items[0]!.detail, "boom");
});

test("a failed worker that was handed on is not an item", () => {
  assert.deepEqual(ids(input({ workers: [worker("w1", { state: "failed", handedTo: "w2" })] })), []);
});

test("items for archived tasks are left out, but their cards are not", () => {
  const i = input({
    workers: [worker("w1", { state: "failed", endedAt: "2026-11-20T10:00:00Z" })],
    pullRequests: [pr("T", { checks: "failed" })],
    openCards: [card("c1", { taskId: "T" })],
    tasks: [task("T", "archived")],
  });
  assert.deepEqual(ids(i), ["card:c1"]);
});

test("a failed worker on a landed task still shows; landing only settles overlaps", () => {
  const files = ["a.ts"];
  const i = input({
    workers: [
      worker("w1", { state: "failed", endedAt: "2026-11-20T10:00:00Z", overlaps: [{ with: "w2", files }] }),
      worker("w2", { taskId: "U", overlaps: [{ with: "w1", files }] }),
    ],
    tasks: [task("T", "landed"), task("U", "unlanded")],
  });
  assert.deepEqual(ids(i), ["failed:w1:2026-11-20T10:00:00Z"]);
  const neither = input({
    workers: [worker("w1", { taskId: "U", overlaps: [{ with: "w2", files }] }), worker("w2", { taskId: "T", overlaps: [{ with: "w1", files }] })],
    tasks: [task("T", "landed"), task("U", "unlanded")],
  });
  assert.deepEqual(ids(neither), [], "the other side landed");
});

test("failing checks count only when the worker is not working on them", () => {
  const v = { status: "failed" as const, checks: [{ name: "lint", command: "x", passed: false, exitCode: 1, seconds: 1, output: "" }, { name: "ok", command: "x", passed: true, exitCode: 0, seconds: 1, output: "" }], at: "2026-11-24T10:00:00Z" };
  assert.deepEqual(ids(input({ workers: [worker("w1", { state: "running", verification: v })] })), []);
  const items = attentionItems(input({ workers: [worker("w1", { state: "idle", verification: v })] }));
  assert.deepEqual(items.map((x) => x.id), ["checks:w1:2026-11-24T10:00:00Z"]);
  assert.equal(items[0]!.detail, "lint");
});

test("an overlap shows once per pair", () => {
  const files = ["b.ts", "a.ts", "c.ts", "d.ts", "e.ts"];
  const ws = [worker("w1", { overlaps: [{ with: "w2", files }] }), worker("w2", { overlaps: [{ with: "w1", files }] })];
  const items = attentionItems(input({ workers: ws }));
  assert.equal(items.length, 1);
  assert.match(items[0]!.id, /^overlap:w1:w2:[0-9a-f]{8}$/);
  assert.equal(items[0]!.detail, "a.ts, b.ts, c.ts, d.ts");
  const merged = [worker("w1", { overlaps: [{ with: "w2", files }] }), worker("w2", { merged: true })];
  assert.deepEqual(ids(input({ workers: merged })), []);
});

test("a schedule run waiting on you shows only when no card is open for it", () => {
  const runs = [run("r1", { status: "needs_you" }), run("r2", { status: "failed", error: "x" }), run("r3", { status: "done" })];
  assert.deepEqual(ids(input({ runs })).sort(), ["run:r1:needs_you", "run:r2:failed"]);
  assert.deepEqual(ids(input({ runs, openCards: [card("c1", { scheduleRun: "r1" })] })).sort(), ["card:c1", "run:r2:failed"]);
});

test("the budget item appears at 80 % of the daily limit", () => {
  const at = (today: number, maxPerDay?: number) => ids(input({ turns: { today, maxPerDay, date: "2026-11-25" } }));
  assert.deepEqual(at(159, 200), []);
  assert.deepEqual(at(160, 200), ["budget:2026-11-25"]);
  assert.deepEqual(at(500), []);
});

test("the budget item is not shown a second time while the day's budget card is open", () => {
  const turns = { today: 200, maxPerDay: 200, date: "2026-11-25" };
  assert.deepEqual(ids(input({ turns, openCards: [card("c1", { kind: "budget" })] })), ["card:c1"]);
  // A task's own budget card is about that task, not the day.
  assert.deepEqual(ids(input({ turns, openCards: [card("c2", { kind: "budget", taskId: "T" })] })).sort(), ["budget:2026-11-25", "card:c2"]);
});

test("a quiet task is an item, and an unlanded one is not", () => {
  const i = input({ tasks: [task("Q", "quiet", { lastActivity: "2026-11-10T09:00:00Z" }), task("U", "unlanded")] });
  assert.deepEqual(ids(i), ["quiet:Q:2026-11-10T09:00:00Z"]);
});

test("pull requests and mcp servers raise items", () => {
  const i = input({
    pullRequests: [pr("A", { checks: "failed", headSha: "abc" }), pr("B", { checks: "passed" })],
    mcp: [mcp("m1", { status: "unavailable", reason: "no net" }), mcp("m2", { status: "needs_approval" })],
  });
  const got = ids(i);
  assert.ok(got.includes("pr-checks:A:abc"));
  assert.ok(got.includes("pr-ready:B:7"));
  assert.equal(got.filter((x) => x.startsWith("mcp:")).length, 1);
});

test("items come oldest first", () => {
  const i = input({
    openCards: [card("c1", { createdAt: "2026-11-22T00:00:00Z" })],
    workers: [worker("w1", { state: "failed", endedAt: "2026-11-21T00:00:00Z" }), worker("w2", { state: "failed", endedAt: "2026-11-23T00:00:00Z" })],
  });
  assert.deepEqual(ids(i), ["failed:w1:2026-11-21T00:00:00Z", "card:c1", "failed:w2:2026-11-23T00:00:00Z"]);
});

test("a review that asks for changes stops being an item once the worker is merged", () => {
  const review = { status: "changes_requested" as const, by: "r1", agent: "mock", at: "2026-11-24T10:00:00Z", summary: "fix it" };
  assert.deepEqual(ids(input({ workers: [worker("w1", { review })] })), ["review:w1:2026-11-24T10:00:00Z"]);
  assert.deepEqual(ids(input({ workers: [worker("w1", { review, merged: true })] })), []);
  assert.deepEqual(ids(input({ workers: [worker("w1", { review: { ...review, status: "unclear" }, merged: true })] })), []);
});

test("checks failing on conditions alone say which conditions", () => {
  const v = { status: "failed" as const, checks: [], acceptance: [{ condition: "file docs/plan.md exists", passed: false }], at: "2026-11-24T10:00:00Z" };
  const items = attentionItems(input({ workers: [worker("w1", { verification: v })] }));
  assert.equal(items[0]!.detail, "not met: file docs/plan.md exists");
});

test("a worker that changed what a check runs is an item, and it leaves with a verification that shows no such change", () => {
  const v = { status: "passed" as const, checks: [], changedChecks: [{ name: "test", script: "test", from: "node --test", to: "node --test test/api.test.js" }], at: "2026-11-24T10:00:00Z" };
  const items = attentionItems(input({ workers: [worker("w1", { verification: v })] }));
  assert.deepEqual(items.map((x) => [x.id, x.kind, x.title, x.detail, x.dismissable, x.workerId]), [
    ["checks-changed:w1:2026-11-24T10:00:00Z", "checks_changed", "Worker w1 changed what the test check runs", 'test was "node --test", now "node --test test/api.test.js"', true, "w1"],
  ]);
  assert.deepEqual(ids(input({ workers: [worker("w1", { verification: { ...v, changedChecks: undefined, at: "2026-11-24T11:00:00Z" } })] })), []);
  assert.deepEqual(ids(input({ workers: [worker("w1", { verification: v })], tasks: [task("T", "archived")] })), []);
  assert.deepEqual(ids(input({ workers: [worker("w1", { verification: v })], dismissed: new Set(["checks-changed:w1:2026-11-24T10:00:00Z"]) })), []);
  assert.deepEqual(ids(input({ workers: [worker("w1", { state: "running", verification: v })] })), []);
});

test("failing checks are no longer an item once a person stopped the worker or its work was merged, but still are while it waits", () => {
  const v = { status: "failed" as const, checks: [], acceptance: [{ condition: "file a exists", passed: false }], at: "2026-11-24T10:00:00Z" };
  const item = ["checks:w1:2026-11-24T10:00:00Z"];
  assert.deepEqual(ids(input({ workers: [worker("w1", { state: "idle", verification: v })] })), item);
  assert.deepEqual(ids(input({ workers: [worker("w1", { state: "stopped", stoppedBy: "conductor", verification: v })] })), item, "the conductor's stop does not settle it");
  assert.deepEqual(ids(input({ workers: [worker("w1", { state: "stopped", stoppedBy: "human", verification: v })] })), []);
  assert.deepEqual(ids(input({ workers: [worker("w1", { state: "stopped", merged: true, verification: v })] })), []);
});
