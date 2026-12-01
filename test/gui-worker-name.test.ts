import assert from "node:assert/strict";
import { test } from "node:test";
import { stoppedPhrase, stoppedWho } from "../gui/src/phase.js";
import { nameLine, nameSpoken, runWorkerName, workerName } from "../gui/src/worker-name.js";

const w = (over: Record<string, unknown> = {}) => ({ id: "ab12", agent: "kiro", ...over }) as Parameters<typeof workerName>[0];

test("a worker's own label comes first, and the agent stays beside it", () => {
  assert.deepEqual(workerName(w({ label: "Notes API", brief: "Something else" })), { label: "Notes API", agent: "kiro" });
});

test("an older worker's label is derived from its brief or its command", () => {
  assert.equal(workerName(w({ brief: "Please write the notes API. Then test it." })).label, "write the notes API");
  assert.equal(workerName(w({ command: "/review-pr" })).label, "review-pr");
});

test("a worker with nothing to name it is shown by its agent alone", () => {
  assert.deepEqual(workerName(w()), { agent: "kiro" });
  assert.equal(nameLine(workerName(w())), "kiro");
  assert.equal(nameSpoken(workerName(w())), "kiro");
});

test("a reviewer is named after the worker it reviews, by that worker's label", () => {
  const target = w({ id: "t1", label: "Notes API" });
  const reviewer = w({ id: "r1", reviewOf: "t1", brief: "Review the changes" });
  assert.equal(workerName(reviewer, [target, reviewer]).label, "Review of Notes API");
  assert.equal(workerName(reviewer, { t1: target, r1: reviewer }).label, "Review of Notes API");
});

test("a reviewer's target without a label is read the same way, and an unknown one falls back to its id", () => {
  const target = w({ id: "t1", brief: "Build the login page" });
  const reviewer = w({ id: "r1", reviewOf: "t1" });
  assert.equal(workerName(reviewer, [target]).label, "Review of Build the login page");
  assert.equal(workerName(reviewer, []).label, "Review of t1");
});

test("reviewers that review each other do not loop", () => {
  const a = w({ id: "a", reviewOf: "b" });
  const b = w({ id: "b", reviewOf: "a" });
  assert.ok(workerName(a, [a, b]).label);
});

test("the label and agent read as one line, and as a spoken name", () => {
  const name = workerName(w({ label: "Notes API" }));
  assert.equal(nameLine(name), "Notes API · kiro");
  assert.equal(nameSpoken(name), "Notes API (kiro)");
});

const stopped = (over: Record<string, unknown> = {}) => ({ state: "stopped", ...over }) as Parameters<typeof stoppedPhrase>[0];

test("a stopped worker says who stopped it", () => {
  assert.equal(stoppedPhrase(stopped({ stoppedBy: "human" })), "Stopped by you");
  assert.equal(stoppedPhrase(stopped({ stoppedBy: "conductor" })), "Stopped by the conductor");
  assert.equal(stoppedPhrase(stopped({ stoppedBy: "tacet" })), "Stopped by Tacet");
  assert.equal(stoppedWho(stopped({ stoppedBy: "human" })), "you");
});

test("a worker stopped before the field existed, or not stopped, has no phrase", () => {
  assert.equal(stoppedPhrase(stopped()), undefined);
  assert.equal(stoppedWho(stopped()), undefined);
  assert.equal(stoppedPhrase({ state: "running", stoppedBy: "human" } as Parameters<typeof stoppedPhrase>[0]), undefined);
  assert.equal(stoppedPhrase({ state: "failed", stoppedBy: "tacet" } as Parameters<typeof stoppedPhrase>[0]), undefined);
});

test("a worker that stopped after reporting is shown as reported, so it has no phrase, though Details still says who stopped it", () => {
  const done = stopped({ stoppedBy: "tacet", lastReport: { status: "done", summary: "x", at: "2026-01-01T00:00:00Z" } });
  assert.equal(stoppedPhrase(done), undefined);
  assert.equal(stoppedWho(done), "Tacet");
});

test("a schedule run's worker is named by the label of the worker the page still knows", () => {
  const known = { ab12: w({ label: "Notes API" }) };
  assert.equal(nameLine(runWorkerName({ id: "ab12", agent: "kiro" }, known)), "Notes API · kiro");
  assert.equal(nameLine(runWorkerName({ id: "zz99", agent: "codex" }, known)), "codex");
  assert.equal(nameLine(runWorkerName({ id: "ab12", agent: "kiro" }, {})), "kiro");
});
