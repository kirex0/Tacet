/** The reason text for a failed verification, which the GUI, the terminal and Needs you all share. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Verification } from "../src/core/types.js";
import { failedLine, verificationReason } from "../src/core/verification.js";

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
