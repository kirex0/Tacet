/** Outcome rows: ended workers grouped by agent and model. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkerInfo, WorkerMeasure } from "../src/core/types.js";
import { outcomeRows } from "../src/dashboard/outcomes.js";

let n = 0;
const ended = (agent: string, model: string | undefined, measure: WorkerMeasure, extra: Partial<WorkerInfo> = {}): WorkerInfo =>
  ({ id: `w${++n}`, taskId: "t", profile: "p", agent, ...(model ? { model } : {}), cwd: "/tmp", isolated: true, state: "stopped", turns: 1, tags: [], startedAt: "2026-11-25T10:00:00.000Z", measure, ...extra }) as WorkerInfo;

test("rows are by agent and model, and leave reviewers and open workers out", () => {
  const rows = outcomeRows([
    ended("kiro", undefined, { checks: "passed_first" }),
    ended("kiro", undefined, { checks: "passed_after_fix", sentBack: { checks: 1 } }),
    ended("codex", "gpt", { checks: "failed" }),
    { ...ended("kiro", undefined, {}), reviewOf: "w1" },
    { ...ended("kiro", undefined, {}), state: "running" },
  ]);
  assert.deepEqual(rows.map((r) => [r.agent, r.model, r.workers, r.checked, r.passedFirst, r.sentBack]), [
    ["kiro", undefined, 2, 2, 1, 1],
    ["codex", "gpt", 1, 1, 0, 0],
  ]);
});

test("fewer than five workers is small", () => {
  assert.equal(outcomeRows([ended("kiro", undefined, {})])[0]!.small, true);
  assert.equal(outcomeRows(Array.from({ length: 5 }, () => ended("kiro", undefined, {})))[0]!.small, false);
});

test("the median peak ignores workers that reported none", () => {
  const rows = outcomeRows([ended("kiro", undefined, { peakContext: 100 }), ended("kiro", undefined, { peakContext: 300 }), ended("kiro", undefined, {})]);
  assert.equal(rows[0]!.medianPeakContext, 200);
  assert.equal(outcomeRows([ended("kiro", undefined, {})])[0]!.medianPeakContext, undefined);
});

test("cost is summed per currency and never across currencies", () => {
  const withCost = (amount: number, currency: string) => ended("kiro", undefined, {}, { usage: { cost: { amount, currency } } });
  const rows = outcomeRows([withCost(1, "USD"), withCost(2, "USD"), withCost(1, "EUR"), ended("kiro", undefined, {})]);
  assert.deepEqual(rows[0]!.cost, [{ amount: 1, currency: "EUR" }, { amount: 3, currency: "USD" }]);
  assert.deepEqual(outcomeRows([ended("kiro", undefined, {})])[0]!.cost, []);
});

test("not_checked workers are counted as workers and not as checked", () => {
  const rows = outcomeRows([ended("kiro", undefined, { checks: "not_checked" }), ended("kiro", undefined, {})]);
  assert.equal(rows[0]!.workers, 2);
  assert.equal(rows[0]!.checked, 0);
  assert.equal(rows[0]!.passedFirst, 0);
});

test("reviews, approvals and failures are counted, and rows sort by size then name", () => {
  const rows = outcomeRows([
    ended("b", undefined, { reviews: { rounds: 1, first: "approved", last: "approved" } }),
    ended("b", undefined, { reviews: { rounds: 2, first: "changes_requested", last: "approved" } }),
    ended("b", undefined, {}, { state: "failed" }),
    ended("a", undefined, {}),
    ended("a", "m2", {}),
    ended("a", "m1", {}),
  ]);
  assert.deepEqual(rows.map((r) => [r.agent, r.model, r.workers]), [["b", undefined, 3], ["a", undefined, 1], ["a", "m1", 1], ["a", "m2", 1]]);
  assert.deepEqual([rows[0]!.reviewed, rows[0]!.approvedFirst, rows[0]!.failed], [2, 1, 1]);
});
