/** The outcomes table's text, and a task row's measure line. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OutcomeRow } from "../src/core/types.js";
import { outcomeCells, taskMeasureLine } from "../gui/src/outcomes.js";

const row = (extra: Partial<OutcomeRow> = {}): OutcomeRow => ({
  agent: "kiro", workers: 9, checked: 9, passedFirst: 7, sentBack: 2, reviewed: 4, approvedFirst: 3, failed: 0, cost: [], small: false, ...extra,
});

test("shares are written as counts", () => {
  assert.equal(outcomeCells(row({ workers: 9, checked: 9, passedFirst: 7 })).passedFirst, "7 of 9");
  assert.equal(outcomeCells(row({ workers: 3, checked: 0 })).passedFirst, "–");
  assert.equal(outcomeCells(row({ workers: 3, small: true })).workers, "3 (few)");
  assert.equal(outcomeCells(row({ model: undefined })).model, "agent's default");
});

test("sent back is of all workers, approval of the reviewed, and nothing reviewed is a dash", () => {
  const cells = outcomeCells(row());
  assert.equal(cells.sentBack, "2 of 9");
  assert.equal(cells.approvedFirst, "3 of 4");
  assert.equal(outcomeCells(row({ reviewed: 0, approvedFirst: 0 })).approvedFirst, "–");
});

test("peak and cost show a dash when nothing was measured, and currencies stay apart", () => {
  const none = outcomeCells(row());
  assert.equal(none.peak, "–");
  assert.equal(none.cost, "–");
  const some = outcomeCells(row({ medianPeakContext: 12400, cost: [{ amount: 1, currency: "EUR" }, { amount: 3, currency: "USD" }] }));
  assert.equal(some.peak, "12,400");
  assert.equal(some.cost, "€1.00 · $3.00");
});

test("a task's measure is one line, and absent without one", () => {
  assert.equal(taskMeasureLine(undefined), undefined);
  assert.equal(taskMeasureLine({ briefChars: 1500, peakContext: 2000, sentBack: 1 }), "briefs 1,500 characters · peak context 2,000 · sent back once");
  assert.equal(taskMeasureLine({ briefChars: 10, sentBack: 0 }), "briefs 10 characters · sent back 0 times");
});
