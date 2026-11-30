/**
 * The terminal UI's theme helpers: role paint, the titled border and the worker row.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { WorkerInfo } from "../src/core/types.js";
import { parseTheme } from "../src/theme/schema.js";
import { resolveTheme, type Capabilities } from "../src/theme/resolve.js";
import { calmActive, frameAt, workerGlyph } from "../src/theme/motion.js";
import { isFresh, paint, thinkingSince, titledTop, workerRow } from "../src/tui/theme.js";
import { isIdle } from "../src/tui/scene.js";

const file = parseTheme("tacet", readFileSync("themes/tacet.json", "utf8")).theme!;
const make = (caps: Capabilities = { depth: "truecolor", ascii: false }) => resolveTheme("tacet", file, { mode: "dark", caps });
const worker = (over: Partial<WorkerInfo> = {}): WorkerInfo => ({ id: "w-1", taskId: "T-1", agent: "claude", state: "running", ...over }) as WorkerInfo;
const joined = (r: ReturnType<typeof workerRow>) => `${r.glyph} ${r.task} ${r.word} ${r.rest}`;

test("paint uses the role's colour", () => {
  assert.equal(paint(make(), "accent").color, "#2f7df6");
});

test("paint falls back to attributes without colour", () => {
  const none = make({ depth: "none", ascii: false });
  assert.deepEqual(paint(none, "accent"), { bold: true });
  assert.deepEqual(paint(none, "textFaint"), { dimColor: true });
  assert.equal("color" in paint(none, "accent"), false);
});

test("a title sits in the top border", () => {
  const theme = make();
  assert.equal(titledTop(theme, "Tacet", 14), "┌ Tacet ─────┐");
  const cut = titledTop(theme, "A very long title indeed", 14);
  assert.equal([...cut].length, 14);
  assert.ok(cut.includes("…"));
});

test("a worker row keeps its glyph column", () => {
  const theme = make();
  const row = workerRow(theme, worker({ taskId: "T".repeat(60) }), theme.worker.running.frames[0]!, 32);
  assert.ok([...joined(row)].length <= 32, joined(row));
  assert.equal([...row.glyph].length, theme.workerWidth);
  assert.equal(row.word.trim(), "running");
});

test("a worker row leads its rest with the label and still fits", () => {
  const theme = make();
  const plain = workerRow(theme, worker({ taskId: "T-1", agent: "kiro", id: "ab12" }), " ", 40);
  assert.equal(plain.rest.trim(), "kiro ab12");
  const named = workerRow(theme, worker({ taskId: "T-1", agent: "kiro", id: "ab12" }), " ", 40, "Notes API");
  assert.ok(named.rest.startsWith("Notes API"), named.rest);
  for (const width of [12, 20, 30, 40]) {
    const row = workerRow(theme, worker({ taskId: "T-1" }), theme.worker.running.frames[0]!, width, "A long label for a worker");
    assert.ok([...joined(row)].length <= width, `${joined(row)} in ${width}`);
  }
});

test("state roles follow the spec", () => {
  const theme = make();
  const role = (w: Partial<WorkerInfo>) => workerRow(theme, worker(w), " ", 40).role;
  assert.equal(role({ state: "running" }), "accent");
  assert.equal(role({ waitingOn: "q-1" }), "warning");
  assert.equal(role({ state: "idle", lastReport: { status: "done" } as WorkerInfo["lastReport"] }), "success");
  assert.equal(role({ state: "idle" }), "success");
  assert.equal(role({ state: "failed" }), "danger");
  assert.equal(role({ state: "stopped" }), "textFaint");
  assert.equal(role({ stopping: true }), "accent");
});

test("frameAt loops", () => {
  const frames = { frames: ["a", "b", "c", "d"], interval: 100 };
  assert.equal(frameAt(frames, 0), "a");
  assert.equal(frameAt(frames, 250), "c");
  assert.equal(frameAt(frames, 400), "a");
});

test("frameAt once stops on the last frame", () => {
  const frames = { frames: ["a", "b", "c", "d"], interval: 100 };
  assert.equal(frameAt(frames, 350, true), "d");
  assert.equal(frameAt(frames, 9000, true), "d");
});

test("motion off shows the first frame", () => {
  const theme = make();
  assert.equal(workerGlyph(theme, "running", 12345, "off"), theme.worker.running.frames[0]);
});

test("a finish flourish plays once, then the state's frame", () => {
  const theme = make();
  const done = { frames: ["1", "2", "3", "4"], interval: 150 };
  const withFinish = { ...theme, finish: { done } };
  const finish = { kind: "done" as const, startedMs: 1000 };
  assert.equal(workerGlyph(withFinish, "done", 1150, "calm", finish), "2");
  assert.equal(workerGlyph(withFinish, "done", 1700, "calm", finish), theme.worker.done.frames[0]);
  assert.equal(workerGlyph(withFinish, "done", 1150, "off", finish), theme.worker.done.frames[0]);
});

test("nothing is active with no active worker and an idle conductor", () => {
  assert.equal(calmActive([], "idle", false), false);
  assert.equal(calmActive([worker({ state: "running" })], "idle", false), true);
  assert.equal(calmActive([worker({ waitingOn: "q-1" })], "idle", false), true);
  assert.equal(calmActive([worker({ state: "idle" }), worker({ state: "failed" })], "idle", false), false);
  assert.equal(calmActive([], "thinking", false), true);
  assert.equal(calmActive([], "idle", true), true);
});

test("a finish flourish is dropped once the state is no longer its kind", () => {
  const theme = make();
  const withFinish = { ...theme, finish: { done: { frames: ["1", "2", "3", "4"], interval: 150 } } };
  const finish = { kind: "done" as const, startedMs: 1000 };
  assert.equal(workerGlyph(withFinish, "running", 1150, "calm", finish), frameAt(theme.worker.running, 1150));
});

test("idle needs full motion, a scene, no card, a quiet conductor and enough quiet", () => {
  const base = { motion: "full" as const, idleMinutes: 5, hasScene: true, msSinceActivity: 300_001, openCards: 0, conductor: "idle" as const };
  assert.equal(isIdle(base), true);
  assert.equal(isIdle({ ...base, msSinceActivity: 299_000 }), false);
  assert.equal(isIdle({ ...base, motion: "calm" }), false);
  assert.equal(isIdle({ ...base, openCards: 1 }), false);
  assert.equal(isIdle({ ...base, conductor: "thinking" }), false);
  assert.equal(isIdle({ ...base, idleMinutes: 0 }), false);
  assert.equal(isIdle({ ...base, hasScene: false }), false);
});

test("thinking time starts when the conductor leaves idle and keeps counting", () => {
  assert.equal(thinkingSince({ state: "idle", since: 0 }, "thinking", 1000), 1000);
  assert.equal(thinkingSince({ state: "thinking", since: 1000 }, "thinking", 5000), 1000);
  assert.equal(thinkingSince({ state: "starting", since: 1000 }, "thinking", 5000), 1000);
  assert.equal(thinkingSince({ state: "thinking", since: 1000 }, "idle", 9000), 0);
  assert.equal(thinkingSince({ state: "idle", since: 0 }, "thinking", Number.NaN, 7000), 7000);
});

test("only an event later than the mount animates; an unreadable time does not", () => {
  assert.equal(isFresh("2026-01-01T00:00:02Z", Date.parse("2026-01-01T00:00:01Z")), true);
  assert.equal(isFresh("2026-01-01T00:00:00Z", Date.parse("2026-01-01T00:00:01Z")), false);
  assert.equal(isFresh("not a date", 0), false);
});

test("the mascot is the same width in every state, motion and terminal, so the status never shifts", async () => {
  const { mascotFrame, mascotState } = await import("../src/theme/mascot.js");
  for (const ascii of [false, true]) {
    const { mascot } = make({ depth: "truecolor", ascii });
    for (const state of ["waiting", "conducting", "thinking", "bow", "asleep"] as const) {
      for (const motion of ["off", "calm", "full"] as const) {
        for (let t = 0; t < 5000; t += 90) assert.equal([...mascotFrame(mascot, state, t, motion, 0)].length, mascot.width, `${state} ${motion} ${t}`);
      }
    }
  }
  assert.equal(mascotState({ workers: [], conductor: "idle", bowing: false, msSinceActivity: 0 }), "waiting");
});
