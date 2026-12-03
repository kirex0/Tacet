/**
 * Text typed in the web GUI and not yet sent survives a visit to another screen, with no DOM. Opening Settings unmounts
 * the conversation, so what the composer held has to live outside it.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { clearDrafts, COMPOSER_DRAFT, readDraft, useDraft, workerDraft, writeDraft } from "../gui/src/draft.js";

beforeEach(clearDrafts);

/** A box that shows its draft the way the composer does when it mounts. */
function Box({ id }: { id: string }) {
  const [text] = useDraft(id);
  return createElement("textarea", { defaultValue: text, readOnly: true });
}
const mounted = (id: string) => renderToStaticMarkup(createElement(Box, { id }));

test("the composer comes back with what was typed after Settings was opened and closed", () => {
  assert.equal(readDraft(COMPOSER_DRAFT), "", "nothing typed: an empty box");
  assert.match(mounted(COMPOSER_DRAFT), /><\/textarea>/);

  writeDraft(COMPOSER_DRAFT, "run the migration on staging"); // typing in the conversation
  // The conversation unmounts for Settings and mounts again on return: a new render reads the draft back.
  assert.match(mounted(COMPOSER_DRAFT), />run the migration on staging<\/textarea>/);
  assert.match(mounted(COMPOSER_DRAFT), />run the migration on staging<\/textarea>/, "and again, on every later visit");
});

test("sending, or emptying the box, leaves no draft behind", () => {
  writeDraft(COMPOSER_DRAFT, "hello");
  writeDraft(COMPOSER_DRAFT, ""); // what send() does with setText("")
  assert.equal(readDraft(COMPOSER_DRAFT), "");
  assert.match(mounted(COMPOSER_DRAFT), /><\/textarea>/);
});

test("the composer and each worker's message box keep their own drafts", () => {
  writeDraft(COMPOSER_DRAFT, "to the conductor");
  writeDraft(workerDraft("w-1"), "to worker one");
  writeDraft(workerDraft("w-2"), "to worker two");
  assert.equal(readDraft(COMPOSER_DRAFT), "to the conductor");
  assert.equal(readDraft(workerDraft("w-1")), "to worker one");
  assert.equal(readDraft(workerDraft("w-2")), "to worker two");
  writeDraft(workerDraft("w-1"), "");
  assert.equal(readDraft(workerDraft("w-2")), "to worker two", "sending to one worker does not touch another");
  assert.equal(readDraft(COMPOSER_DRAFT), "to the conductor");
});

test("the screen keeps the composer and the worker message text in drafts, not in its own state", () => {
  const app = readFileSync(new URL("../gui/src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /useDraft\(COMPOSER_DRAFT\)/);
  assert.match(app, /useDraft\(workerDraft\(worker\.id\)\)/);
  assert.doesNotMatch(app, /const \[text, setText\] = useState\(""\);/, "a box whose text lives in the screen loses it when the screen is left");
});
