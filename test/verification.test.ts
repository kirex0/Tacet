/** The reason text for a failed verification, which the GUI, the terminal and Needs you all share. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Verification } from "../src/core/types.js";
import { changedChecksLine, failedLine, passedLine, verificationReason } from "../src/core/verification.js";

const check = (name: string, passed: boolean) => ({ name, command: name, passed, exitCode: passed ? 0 : 1, seconds: 1, output: "" });
const v = (checks: Verification["checks"], acceptance?: Verification["acceptance"]): Verification => ({ status: "failed", checks, acceptance, at: "2026-11-20T09:00:00Z" });
const plan = { condition: "file docs/plan.md exists", passed: false };

test("the reason names failed checks, unmet conditions, or both", () => {
  assert.equal(verificationReason(v([check("test", false), check("lint", false), check("build", true)])), "test, lint");
  assert.equal(verificationReason(v([check("test", true)], [plan, { condition: "b", passed: false }, { condition: "c", passed: true }])), "not met: file docs/plan.md exists; b");
  assert.equal(verificationReason(v([check("test", false)], [plan])), "test; not met: file docs/plan.md exists");
  assert.equal(verificationReason(v([check("test", true)], [{ condition: "c", passed: true }])), "");
});

test("the line reads as a failed check, or as unmet conditions when no check failed", () => {
  assert.equal(failedLine("ab12", v([check("test", false)])), "Checks failed on worker ab12's branch: test");
  assert.equal(failedLine("ab12", v([check("test", true)], [plan])), "Worker ab12's branch does not meet its conditions: file docs/plan.md exists");
  assert.equal(failedLine("ab12", v([], [plan])), "Worker ab12's branch does not meet its conditions: file docs/plan.md exists");
  assert.equal(failedLine("ab12", v([check("test", false)], [plan])), "Checks failed on worker ab12's branch: test; not met: file docs/plan.md exists");
});

test("the passed line names each check with its time, or the conditions, or neither", () => {
  const timed = (name: string, seconds: number) => ({ ...check(name, true), seconds });
  assert.equal(passedLine("ab12", v([timed("typecheck", 4.2), timed("test", 11.6)])), "Checks passed on worker ab12's branch: typecheck (4s), test (12s)");
  assert.equal(passedLine("ab12", v([timed("lint", 0.4)])), "Checks passed on worker ab12's branch: lint (<1s)");
  assert.equal(passedLine("ab12", v([], [{ condition: "c", passed: true }])), "Worker ab12's branch meets its conditions");
  assert.equal(passedLine("ab12", v([timed("test", 2)], [{ condition: "c", passed: true }])), "Checks passed on worker ab12's branch: test (2s)");
  assert.equal(passedLine("ab12", v([])), "Checks passed on worker ab12's branch");
});

test("the changed-checks line says what each script was and is, and is absent when nothing changed", () => {
  const w = (changedChecks?: Verification["changedChecks"]) => ({ changedChecks });
  assert.equal(changedChecksLine("ab12", w()), undefined);
  assert.equal(changedChecksLine("ab12", w([])), undefined);
  assert.equal(
    changedChecksLine("ab12", w([{ name: "test", script: "test", from: "node --test", to: "node --test test/api.test.js" }])),
    'Worker ab12 changed what a check runs: test was "node --test", now "node --test test/api.test.js"',
  );
  assert.equal(
    changedChecksLine("ab12", w([{ name: "test", script: "test", to: "node --test" }, { name: "lint", script: "lint", from: "eslint ." }])),
    'Worker ab12 changed what a check runs: test is new: "node --test"; lint was removed',
  );
  assert.match(changedChecksLine("ab12", w([{ name: "test", script: "test", from: "x".repeat(300), to: "y" }]))!, /^Worker ab12 changed what a check runs: test was "x{119}…", now "y"$/);
});
