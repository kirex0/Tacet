/**
 * The terminal UI names a worker by its label in running text and on its cards, with the id only where two would be confused.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, WorkerInfo } from "../src/core/types.js";
import { cardText } from "../src/tui/cards.js";
import { nameWorkerIn, workerTag } from "../src/tui/worker-name.js";

const worker = (over: Partial<WorkerInfo>): WorkerInfo => ({ id: "9e6518ff", taskId: "LAB-1", agent: "mock", state: "running", startedAt: "2026-01-01T00:00:00Z", ...over }) as WorkerInfo;
const notes = worker({ label: "Write the notes" });
const card = (over: Partial<Card> = {}): Card => ({ id: "c1", kind: "permission", title: "Worker 9e6518ff on LAB-1 wants permission", body: "edit a file", options: [], allowText: false, workerId: "9e6518ff", status: "open", createdAt: "x", ...over }) as Card;

test("a labelled worker is named by its label; the id only when another worker has the same label; the id alone when unknown", () => {
  assert.equal(workerTag("9e6518ff", [notes]), '"Write the notes"');
  assert.equal(workerTag("9e6518ff", [notes, worker({ id: "aa11bb22", label: "Write the notes" })]), '"Write the notes" (9e6518ff)');
  assert.equal(workerTag("9e6518ff", [notes, worker({ id: "aa11bb22", label: "Other" })]), '"Write the notes"');
  assert.equal(workerTag("zzzz", [notes]), "zzzz");
});

test("a permission card names the worker by label", () => {
  assert.equal(nameWorkerIn("Worker 9e6518ff on LAB-1 wants permission", "9e6518ff", [notes]), 'Worker "Write the notes" on LAB-1 wants permission');
  assert.equal(cardText(card(), 80, 0, [notes])[0], 'Worker "Write the notes" on LAB-1 wants permission');
  assert.equal(cardText(card(), 80, 0)[0], "Worker 9e6518ff on LAB-1 wants permission", "an unknown worker keeps its id");
  assert.equal(cardText(card({ workerId: undefined }), 80, 0, [notes])[0], "Worker 9e6518ff on LAB-1 wants permission", "a card of no worker is left as it is");
});
