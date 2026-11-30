/**
 * How the Dashboard treats the "worker changed what a check runs" item, with no DOM.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedCheckPhrase } from "../src/core/verification.js";
import { askText, isPlainDetail } from "../gui/src/dashboard.js";
import type { AttentionItem } from "../src/core/types.js";

test("the changed-checks detail is shown as typed, and nothing else is", () => {
  assert.equal(isPlainDetail("checks_changed"), true);
  for (const kind of ["card", "stuck", "failed", "checks", "review", "overlap", "pr_checks", "pr_ready", "schedule_run", "mcp", "budget", "quiet"] as const) assert.equal(isPlainDetail(kind), false, kind);
});

test("script text with Markdown's own characters reaches the page unchanged", () => {
  const detail = changedCheckPhrase({ name: "test", script: "test", from: "node --test", to: "echo `date` | grep *_x_* \"quoted\"" });
  assert.equal(detail, 'test was "node --test", now "echo `date` | grep *_x_* "quoted""');
});

test("Ask the conductor on this item quotes its title", () => {
  const item = { id: "checks-changed:ab12:t", kind: "checks_changed", title: "Worker ab12 changed what the test check runs", at: "t" } as AttentionItem;
  assert.match(askText(item), /Worker ab12 changed what the test check runs/);
});
