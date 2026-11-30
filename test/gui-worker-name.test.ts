import assert from "node:assert/strict";
import { test } from "node:test";
import { nameLine, nameSpoken, workerName } from "../gui/src/worker-name.js";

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
