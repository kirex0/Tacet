/** Task summaries: which tasks there are, what each has going on, and how each one stands. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, Landing, PullRequest, WorkerInfo } from "../src/core/types.js";
import type { SnapshotTask } from "../src/conductor/snapshot.js";
import { summariseTasks, type TaskInput } from "../src/dashboard/tasks.js";

const now = Date.parse("2026-11-25T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(now - days * DAY).toISOString();

const worker = (id: string, taskId: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id, taskId, profile: "p", agent: "mock", cwd: "/tmp", isolated: true, state: "stopped", turns: 1, tags: [], startedAt: ago(20), ...extra,
});
const entry = (task: string, extra: Partial<SnapshotTask> = {}): SnapshotTask => ({ task, notes: [], rejected: [], updatedAt: ago(20), ...extra });
const pr = (task: string, extra: Partial<PullRequest> = {}): PullRequest => ({
  task, number: 1, url: "https://example.test/1", branch: "b", title: "t", state: "open", checks: "none", openedAt: ago(20), ...extra,
});
const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id, kind: "question", title: "q", body: "", options: [], allowText: false, status: "open", createdAt: ago(20), ...extra,
});
const input = (extra: Partial<TaskInput> = {}): TaskInput => ({
  workers: [], ledger: [], pullRequests: [], openCards: [], archived: new Set(), landing: new Map(), ...extra,
});
const landing = (task: string, value: Landing) => new Map([[task, value]]);
const only = (i: TaskInput, quietDays?: number) => {
  const all = summariseTasks(i, now, quietDays);
  assert.equal(all.length, 1);
  return all[0]!;
};

test("an open worker makes a task active even when its work has landed", () => {
  const s = only(input({ workers: [worker("w1", "T", { state: "running" })], ledger: [entry("T")], landing: landing("T", "landed") }));
  assert.equal(s.outcome, "active");
});

test("a merged pull request makes a task landed", () => {
  const s = only(input({ workers: [worker("w1", "T")], pullRequests: [pr("T", { state: "merged" })] }));
  assert.equal(s.landing, "nothing");
  assert.equal(s.outcome, "landed");
  assert.equal(s.pr?.state, "merged");
});

test("work left on a branch is unlanded for seven days, then quiet", () => {
  const at = (days: number) => input({ ledger: [entry("T", { updatedAt: ago(days) })], landing: landing("T", "unlanded") });
  assert.equal(only(at(6)).outcome, "unlanded");
  assert.equal(only(at(8)).outcome, "quiet");
  assert.equal(only(at(4), 3).outcome, "quiet");
});

test("an archived task stays archived whatever else is true", () => {
  const s = only(input({ workers: [worker("w1", "T", { state: "running" })], archived: new Set(["T"]) }));
  assert.equal(s.outcome, "archived");
  assert.equal(s.archived, true);
});

test("a task with only an open card is waiting", () => {
  const stopped = [worker("w1", "T")];
  assert.equal(only(input({ workers: stopped, openCards: [card("c1", { taskId: "T" })] })).outcome, "waiting");
  assert.equal(only(input({ workers: stopped, openCards: [card("c2", { workerId: "w1" })] })).outcome, "waiting");
});

test("a task the ledger never recorded is built from its workers", () => {
  const s = only(input({ workers: [worker("w1", "X-1")] }));
  assert.equal(s.task, "X-1");
  assert.equal(s.goal, undefined);
});

test("worker counts split open, done, failed and stopped", () => {
  const report = (status: "done" | "progress") => ({ status, summary: "s", structured: true, at: ago(1) });
  const s = only(input({
    workers: [
      worker("w1", "T", { state: "idle" }),
      worker("w2", "T", { lastReport: report("done") }),
      worker("w3", "T", { lastReport: report("progress") }),
      worker("w4", "T", { state: "failed" }),
    ],
  }));
  assert.deepEqual(s.workers, { open: 1, done: 1, failed: 1, stopped: 1 });
});

test("nothing to land and nothing open is ended", () => {
  assert.equal(only(input({ workers: [worker("w1", "T")], ledger: [entry("T")] })).outcome, "ended");
});

test("tasks come newest activity first, and lastActivity takes the latest timestamp", () => {
  const all = summariseTasks(
    input({
      ledger: [entry("A", { updatedAt: ago(10) }), entry("B", { updatedAt: ago(9) })],
      workers: [worker("w1", "A", { startedAt: ago(15), endedAt: ago(5), lastReport: { status: "done", summary: "", structured: true, at: ago(7) } })],
      openCards: [card("c1", { taskId: "A", createdAt: ago(3) })],
      pullRequests: [pr("C", { openedAt: ago(4) })],
    }),
    now,
  );
  assert.deepEqual(all.map((s) => s.task), ["A", "C", "B"]);
  assert.equal(all[0]!.lastActivity, ago(3));
  assert.deepEqual(all[0]!.workerIds, ["w1"]);
});

test("a task can be landed when its work is not in the branch, it has an integration branch and the folder is on a branch", () => {
  const land = { integration: new Set(["tacet/notes-app"]), branch: "master" };
  const base = { workers: [worker("w1", "notes-app")], landing: landing("notes-app", "unlanded") };
  const offered = only(input({ ...base, land }));
  assert.deepEqual([offered.canLand, offered.landBranch], [true, "master"]);

  const no = (extra: Partial<TaskInput>) => {
    const s = only(input({ ...base, land, ...extra }));
    assert.deepEqual([s.canLand, "landBranch" in s], [false, false]);
  };
  no({ land: { integration: new Set(), branch: "master" } });
  no({ land: { integration: new Set(["tacet/notes-app"]) } });
  no({ landing: landing("notes-app", "landed") });
  no({ landing: landing("notes-app", "nothing") });
  no({ pullRequests: [pr("notes-app", { state: "merged" })] });
  no({ land: undefined });
});

test("the integration branch is found by the task's branch name, as git sees it", () => {
  const s = only(input({ workers: [worker("w1", "PAY/12 retry")], landing: landing("PAY/12 retry", "unlanded"), land: { integration: new Set(["tacet/pay-12-retry"]), branch: "main" } }));
  assert.equal(s.canLand, true);
});

test("a task's measure sums its workers' briefs and send-backs and takes the largest peak", () => {
  const s = only(input({
    workers: [
      worker("w1", "T", { measure: { brief: { fixed: 10, rules: 20, notes: 0, task: 5 }, peakContext: 100, sentBack: { checks: 1, rule: 1 } } }),
      worker("w2", "T", { measure: { brief: { fixed: 10, rules: 0, notes: 5, task: 5 }, peakContext: 300, sentBack: { accept: 2 } } }),
      worker("w3", "T"),
    ],
  }));
  assert.deepEqual(s.measure, { briefChars: 55, peakContext: 300, sentBack: 4 });
});

test("a task none of whose workers has a measure has none", () => {
  assert.equal(only(input({ workers: [worker("w1", "T")] })).measure, undefined);
  assert.deepEqual(only(input({ workers: [worker("w1", "T", { measure: {} })] })).measure, { briefChars: 0, sentBack: 0 });
});
