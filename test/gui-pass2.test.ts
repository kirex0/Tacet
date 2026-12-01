/**
 * Fixes from the second usability pass that both screens share, with no DOM: a worker whose report is blocked, what the
 * page says when the gateway is lost and comes back, and the slash rule asked for each surface.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { WorkerInfo } from "../src/core/types.js";
import { afterRestart, DOWN_HELP, RESTARTED_NOTE } from "../gui/src/connection.js";
import { groupWorkers } from "../gui/src/dashboard.js";
import { PHASE_TONE, phaseOf, STATUS_LABEL } from "../gui/src/phase.js";
import { unknownCommand } from "../gui/src/slash.js";
import { parseTheme } from "../src/theme/schema.js";
import { resolveTheme } from "../src/theme/resolve.js";
import { workerRow } from "../src/tui/theme.js";
import { unknownCommandFor } from "../src/tui/slash.js";

const worker = (over: Partial<WorkerInfo> = {}): WorkerInfo => ({ id: "w-1", taskId: "T-1", agent: "mock", state: "idle", startedAt: "2026-01-01T00:00:00Z", ...over }) as WorkerInfo;
const report = (status: "done" | "blocked" | "progress" | "stopped") => ({ status, summary: "s", structured: true, at: "2026-01-01T00:00:00Z" });

test("a worker that stopped working with a blocked report reads as blocked, in the amber of a worker that needs a person", () => {
  const blocked = worker({ lastReport: report("blocked") });
  assert.equal(phaseOf(blocked), "blocked");
  assert.equal(STATUS_LABEL.blocked, "Blocked");
  assert.equal(PHASE_TONE.blocked, PHASE_TONE.waiting);
  assert.equal(phaseOf(worker({ lastReport: report("done") })), "ready");
  assert.equal(phaseOf(worker({ lastReport: report("progress") })), "ready");
  assert.equal(phaseOf({ ...blocked, state: "running" }), "working", "a new turn is working again");
  assert.equal(phaseOf({ ...blocked, stopping: true }), "working");
  assert.equal(phaseOf({ ...blocked, state: "stopped" }), "stopped", "stopped by someone is stopped");
  assert.equal(phaseOf({ ...blocked, waitingOn: "question" } as Partial<WorkerInfo> as WorkerInfo), "waiting");
});

test("on the board a blocked worker sits in the lane of workers waiting on you", () => {
  const lanes = groupWorkers([worker({ id: "a", lastReport: report("blocked") }), worker({ id: "b", lastReport: report("done") })], "phase");
  assert.deepEqual(lanes.find((l) => l.label === "Waiting on you")?.workers.map((w) => w.id), ["a"]);
  assert.deepEqual(lanes.find((l) => l.label === "Reported")?.workers.map((w) => w.id), ["b"]);
});

test("the terminal's Workers panel says blocked, in the warning colour, for the same worker", () => {
  const theme = resolveTheme("tacet", parseTheme("tacet", readFileSync("themes/tacet.json", "utf8")).theme!, { mode: "dark", caps: { depth: "truecolor", ascii: false } });
  const row = (w: WorkerInfo) => workerRow(theme, w, " ", 40);
  assert.equal(row(worker({ lastReport: report("blocked") })).word.trim(), "blocked");
  assert.equal(row(worker({ lastReport: report("blocked") })).role, "warning");
  assert.equal(row(worker({ lastReport: report("done") })).word.trim(), "done");
  assert.equal(row(worker()).word.trim(), "idle");
});

test("the gateway's sign-in ends with the gateway, so the page says to get a new link and not that it reconnects", () => {
  assert.ok(!/reconnects by itself/i.test(DOWN_HELP));
  assert.match(DOWN_HELP, /new sign-in link/);
  assert.match(DOWN_HELP, /\/ui/);
  assert.match(DOWN_HELP, /tacet open/);
  assert.match(RESTARTED_NOTE, /restarted/);
  assert.equal(afterRestart("signed-out", true), true, "had been signed in, then signed out: a restart");
  assert.equal(afterRestart("signed-out", false), false, "never signed in: an ordinary first visit");
  assert.equal(afterRestart("down", true), false);
});

test("the slash rule is the same on both surfaces except for which commands each has", () => {
  const flows = [{ name: "/deploy" }];
  assert.equal(unknownCommandFor("tui", "/nonsense", flows), "/nonsense");
  assert.equal(unknownCommandFor("tui", "/deploy now", flows), undefined, "a workflow is known");
  assert.equal(unknownCommandFor("tui", "/ui", flows), undefined, "the terminal has /ui");
  assert.equal(unknownCommandFor("tui", "/files", flows), undefined);
  assert.equal(unknownCommandFor("tui", "/dashboard", flows), "/dashboard", "the web GUI's command is not the terminal's");
  assert.equal(unknownCommandFor("tui", "/nonsense", undefined), undefined, "workflows not read: sent");
  assert.equal(unknownCommandFor("tui", "/src/app.ts is broken", flows), undefined);
  assert.equal(unknownCommand("/ui", flows), "/ui");
  assert.equal(unknownCommand("/dashboard", flows), undefined);
});
