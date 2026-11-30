/** Landing a task, in the terminal: its two lines and how the land card is drawn. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "../src/core/types.js";
import { cardText, landedText, landFailedText } from "../src/tui/cards.js";

const base = { seq: 1, at: "2026-11-30T10:00:00.000Z" };

test("the two lines are lower-case-first", () => {
  assert.equal(landedText({ ...base, type: "task.landed", task: "Notes", branch: "master", sha: "a1b2c3d4e5" }), "notes is now in master (a1b2c3d).");
  assert.equal(landFailedText({ ...base, type: "task.land_failed", task: "n", reason: "Notes does not merge cleanly into Master: Server.js.", files: [], restored: true }), "notes does not merge cleanly into Master: Server.js.");
});

const land: Card = {
  id: "c1",
  status: "open",
  createdAt: "2026-11-30T10:00:00.000Z",
  kind: "land",
  title: "Merge notes into master?",
  body: "3 files, 10 lines added, 1 removed.\n\nThis changes the files in your project folder.\n\nTo undo: `git reset --hard ORIG_HEAD` (before you commit anything else).\n\nThe project's checks fail on the integration branch: test. Merging is still your call.",
  options: [{ id: "merge", label: "Merge anyway" }, { id: "no", label: "Not now" }],
  allowText: false,
  defaultOption: "no",
};

test("a land card shows all its paragraphs, the options, and which is the default", () => {
  const lines = cardText(land, 80, 0);
  assert.equal(lines[0], "Merge notes into master?");
  assert.ok(lines.some((l) => l.includes("checks fail")), "the checks line is not cut off");
  assert.ok(lines.includes("1. Merge anyway"));
  assert.ok(lines.includes("2. Not now (default)"));
  assert.equal(lines.at(-1), "press a number");
  assert.ok(lines.every((l) => l.length <= 80));
});

test("the waiting count and other cards' five body lines", () => {
  assert.equal(cardText(land, 24, 2).at(-1), "press a number   (2 more waiting)");
  const q: Card = { ...land, kind: "question", defaultOption: undefined, body: "a\n\nb\n\nc\n\nd" };
  assert.equal(cardText(q, 80, 0).filter((l) => ["a", "b", "c", "d", ""].includes(l)).length, 5);
});
