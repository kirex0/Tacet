import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backspaceChar,
  continueWithBackslash,
  emptyInput,
  insertText,
  killToLineEnd,
  moveLeft,
  moveLineEnd,
  moveLineStart,
  moveRight,
  renderInputLines,
} from "../src/tui/input-buffer.js";
import { parseInline, renderMarkdown } from "../src/tui/markdown.js";

const lineText = (lines: ReturnType<typeof renderMarkdown>) => lines.map((l) => l.spans.map((s) => s.text).join(""));

test("parseInline strips backticks and marks code, bold, italic, and links", () => {
  const spans = parseInline("Bring it into `main` with **bold**, *italic*, and [PR #31](https://example.com).");
  assert.deepEqual(spans, [
    { text: "Bring it into " },
    { text: "main", style: "code" },
    { text: " with " },
    { text: "bold", style: "bold" },
    { text: ", " },
    { text: "italic", style: "italic" },
    { text: ", and " },
    { text: "PR #31", style: "bold" },
    { text: " (https://example.com)", style: "dim" },
    { text: "." },
  ]);
});

test("parseInline leaves math asterisks untouched", () => {
  const spans = parseInline("2 * 3 * 4 = 24");
  assert.deepEqual(spans, [{ text: "2 * 3 * 4 = 24" }]);
});

test("renderMarkdown wraps inline-styled text with prefix and no box borders", () => {
  const lines = renderMarkdown("There's a card asking you to confirm bringing it into `main`.", 40, {
    prefix: { text: "conductor: ", style: "label" },
  });
  const text = lineText(lines);
  assert.ok(text.every((l) => l.length <= 40), `expected lines <= 40 chars: ${JSON.stringify(text)}`);
  assert.ok(text.join(" ").includes("bringing it into main."), "raw backticks are stripped");
  assert.ok(!text.join("\n").includes("`"), "no raw backticks remain");
  assert.ok(!text.join("\n").includes("│"), "no vertical box borders");
  assert.equal(lines[0]!.spans[0]!.style, "label");
});

test("renderMarkdown renders headings, lists with hanging indents, and fenced code blocks", () => {
  const md = [
    "## Summary",
    "- First item that is long enough to wrap onto a second line cleanly",
    "1. Numbered step with `npm test`",
    "```ts",
    "const x = 1;",
    "```",
  ].join("\n");
  const lines = renderMarkdown(md, 36);
  const text = lineText(lines);

  assert.equal(text[0], "Summary");
  assert.equal(lines[0]!.spans[0]!.style, "heading");
  assert.ok(text[1]!.startsWith("  • First item"));
  assert.ok(text[2]!.startsWith("    "), `expected hanging indent on wrapped bullet, got: ${JSON.stringify(text[2])}`);
  assert.ok(text.some((l) => l.includes("1. Numbered step")));
  assert.ok(text.some((l) => l === "  ts"));
  assert.ok(text.some((l) => l === "  const x = 1;"));
  assert.ok(!text.some((l) => l.includes("```")));
});

test("input-buffer supports mid-line cursor editing, Home/End, Ctrl+K, and multi-line backslash continuation", () => {
  let s = emptyInput();
  s = insertText(s, "hello world");
  s = moveLineStart(s);
  s = moveRight(s);
  s = insertText(s, "i ");
  assert.equal(s.text, "hi ello world");
  s = backspaceChar(s);
  s = backspaceChar(s);
  assert.equal(s.text, "hello world");
  s = moveLineEnd(s);
  s = moveLeft(s);
  s = killToLineEnd(s);
  assert.equal(s.text, "hello worl");

  // Backslash continuation + multi-line rendering
  s = insertText(s, "d\\");
  const cont = continueWithBackslash(s);
  assert.ok(cont);
  s = insertText(cont!, "second line");
  assert.equal(s.text, "hello world\nsecond line");
  const rendered = renderInputLines(s);
  assert.equal(rendered.length, 2);
  assert.equal(rendered[0]!.before, "hello world");
  assert.equal(rendered[0]!.cursorChar, undefined);
  assert.equal(rendered[1]!.before, "second line");
  assert.equal(rendered[1]!.cursorChar, " ");
});
