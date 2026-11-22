/**
 * The terminal UI's theme helpers: role paint, the titled border and the worker row.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { WorkerInfo } from "../src/core/types.js";
import { parseTheme } from "../src/theme/schema.js";
import { resolveTheme, type Capabilities } from "../src/theme/resolve.js";
import { paint, titledTop, workerRow } from "../src/tui/theme.js";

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
