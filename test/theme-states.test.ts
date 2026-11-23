/**
 * Worker display states and the shared appearance settings: the precedence of the states, field-by-field
 * fallback of stored settings, and the rules that lower motion and decide how tall the scene is.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkerInfo } from "../src/core/types.js";
import { DEFAULT_APPEARANCE, effectiveMotion, parseAppearance, sceneRows } from "../src/theme/appearance.js";
import { DISPLAY_STATES } from "../src/theme/schema.js";
import { displayState, isActive } from "../src/theme/states.js";
import { PHASE_LABEL, PHASE_TONE, phaseOf } from "../gui/src/phase.js";

type W = Pick<WorkerInfo, "state" | "waitingOn" | "stopping" | "lastReport">;
const report = (status: "done" | "progress" | "blocked" | "stopped") => ({ status, summary: "", structured: true, at: "2026-01-01T00:00:00Z" });

test("display states follow the spec's order", () => {
  const cases: Array<[W, string]> = [
    [{ state: "starting" }, "starting"],
    [{ state: "running" }, "running"],
    [{ state: "failed" }, "failed"],
    [{ state: "idle" }, "idle"],
    [{ state: "stopped" }, "stopped"],
    [{ state: "running", stopping: true, waitingOn: "card" }, "stopping"],
    [{ state: "running", waitingOn: "card" }, "waiting"],
    [{ state: "idle", lastReport: report("done") }, "done"],
    [{ state: "stopped", lastReport: report("done") }, "done"],
    [{ state: "stopped", lastReport: report("stopped") }, "stopped"],
    [{ state: "idle", lastReport: report("progress") }, "idle"],
  ];
  for (const [worker, expected] of cases) assert.equal(displayState(worker), expected, JSON.stringify(worker));
});

test("active states", () => {
  const active = DISPLAY_STATES.filter(isActive);
  assert.deepEqual([...active].sort(), ["running", "starting", "stopping", "waiting"]);
});

test("appearance falls back field by field", () => {
  assert.deepEqual(parseAppearance({ theme: "forest", motion: "wild", idleMinutes: "x", accent: "#zz" }), { ...DEFAULT_APPEARANCE, theme: "forest" });
  assert.deepEqual(parseAppearance("junk"), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance(null), DEFAULT_APPEARANCE);
  assert.equal(parseAppearance({ idleMinutes: -3 }).idleMinutes, 5);
  assert.equal(parseAppearance({ idleMinutes: 0 }).idleMinutes, 0);
  assert.equal(parseAppearance({ accent: "#a1B2c3" }).accent, "#a1B2c3");
  assert.equal(parseAppearance({ accent: "blue" }).accent, null);
});

test("reduced motion turns everything off", () => {
  const signals = { reduced: true, ssh: false, explicit: false };
  assert.equal(effectiveMotion("full", signals), "off");
  assert.equal(effectiveMotion("calm", signals), "off");
});

test("ssh lowers full to calm only", () => {
  const signals = { reduced: false, ssh: true, explicit: false };
  assert.equal(effectiveMotion("full", signals), "calm");
  assert.equal(effectiveMotion("calm", signals), "calm");
  assert.equal(effectiveMotion("off", signals), "off");
});

test("an explicit request wins", () => {
  assert.equal(effectiveMotion("full", { reduced: true, ssh: true, explicit: true }), "full");
});

test("scene rows", () => {
  const base = DEFAULT_APPEARANCE;
  assert.equal(sceneRows({ ...base, scene: "small" }, "calm", { columns: 100, rows: 40 }), 0);
  assert.equal(sceneRows({ ...base, scene: "small" }, "full", { columns: 100, rows: 40 }), 4);
  assert.equal(sceneRows({ ...base, scene: "tall" }, "full", { columns: 100, rows: 40 }), 8);
  assert.equal(sceneRows({ ...base, scene: "tall" }, "full", { columns: 100, rows: 39 }), 4);
  assert.equal(sceneRows({ ...base, scene: "tall" }, "full", { columns: 100, rows: 29 }), 0);
  assert.equal(sceneRows({ ...base, scene: "small" }, "full", { columns: 79, rows: 40 }), 0);
  assert.equal(sceneRows({ ...base, scene: "off" }, "full", { columns: 100, rows: 40 }), 0);
});

test("the GUI's phase, label and tone follow the same states as the terminal", () => {
  const cases: Array<[W, string, string, string]> = [
    // input, display state, GUI label, GUI tone
    [{ state: "starting" }, "starting", "Working", "accent"],
    [{ state: "running" }, "running", "Working", "accent"],
    [{ state: "running", stopping: true }, "stopping", "Working", "accent"],
    [{ state: "running", waitingOn: "q" }, "waiting", "Waiting on you", "amber"],
    [{ state: "idle" }, "idle", "Reported", "green"],
    [{ state: "idle", lastReport: report("done") }, "done", "Reported", "green"],
    // Stopped after reporting done is a success in the terminal, so it is here.
    [{ state: "stopped", lastReport: report("done") }, "done", "Reported", "green"],
    [{ state: "stopped" }, "stopped", "Closed", "neutral"],
    [{ state: "stopped", lastReport: report("blocked") }, "stopped", "Closed", "neutral"],
    [{ state: "failed" }, "failed", "Failed", "red"],
    // Waiting wins over the gateway state, as in the terminal.
    [{ state: "failed", waitingOn: "q" }, "waiting", "Waiting on you", "amber"],
  ];
  for (const [worker, state, label, tone] of cases) {
    assert.equal(displayState(worker), state, JSON.stringify(worker));
    const phase = phaseOf(worker);
    assert.equal(PHASE_LABEL[phase], label, JSON.stringify(worker));
    assert.equal(PHASE_TONE[phase], tone, JSON.stringify(worker));
  }
});
