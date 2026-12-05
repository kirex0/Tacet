import assert from "node:assert/strict";
import { test } from "node:test";
import { measureBrief, noteCall, notePeak, noteReview, noteSentBack, noteVerified } from "../src/measure/record.js";

test("a brief's sizes add up to its length", () => {
  const sizes = measureBrief("INTRO\n\nRULES\n\nNOTES\n\nTASK", { rules: "RULES", notes: "NOTES", task: "TASK" });
  assert.deepEqual(sizes, { fixed: 11, rules: 5, notes: 5, task: 4 });
});
test("the peak only rises", () => {
  assert.equal(notePeak(notePeak(notePeak(undefined, 100), 900), 300).peakContext, 900);
  assert.equal(notePeak(undefined, undefined).peakContext, undefined);
});
test("checks passed the first time, after a fix, failed, and not checked", () => {
  assert.equal(noteVerified(undefined, "passed").checks, "passed_first");
  assert.equal(noteVerified(noteSentBack(undefined, "checks"), "passed").checks, "passed_after_fix");
  assert.equal(noteVerified(noteSentBack(undefined, "accept"), "passed").checks, "passed_after_fix");
  assert.equal(noteVerified(undefined, "failed").checks, "failed");
  assert.equal(noteVerified(undefined, "skipped").checks, "not_checked");
  assert.equal(noteVerified(undefined, "none").checks, "not_checked");
});
test("only the first verified report sets the outcome", () => {
  assert.equal(noteVerified(noteVerified(undefined, "failed"), "passed").checks, "failed");
});
test("a rule send-back does not turn passed_first into passed_after_fix", () => {
  assert.equal(noteVerified(noteSentBack(undefined, "rule"), "passed").checks, "passed_first");
});
test("reviews keep the first and the last verdict", () => {
  const m = noteReview(noteReview(undefined, "changes_requested"), "approved");
  assert.deepEqual(m.reviews, { rounds: 2, first: "changes_requested", last: "approved" });
});
test("calls are counted by tool", () => {
  assert.deepEqual(noteCall(noteCall(undefined, "rule_read"), "rule_read").calls, { rule_read: 2 });
});
