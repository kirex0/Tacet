/**
 * The chat's Markdown: how a reply is split into paragraphs, lists and fenced code, and what Prose draws from it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseProse } from "../gui/src/prose.js";
import { Prose } from "../gui/src/prose-view.js";

const html = (text: string) => renderToStaticMarkup(createElement(Prose, { text }));
const COMMAND = "while ps -p 15861 >/dev/null; do sleep 5; done; echo gone";

test("the reply that showed its backticks: a fence indented under an ordered item is code inside the item", () => {
  const text = ["1. Wait for it to exit:", "", "   ```", `   ${COMMAND}`, "   ```"].join("\n");
  assert.deepEqual(parseProse(text), [
    {
      type: "list",
      ordered: true,
      start: 1,
      items: [
        [
          { type: "paragraph", text: "Wait for it to exit:" },
          { type: "code", text: COMMAND, language: undefined },
        ],
      ],
    },
  ]);
  const out = html(text);
  assert.ok(!out.includes("```"), out);
  assert.match(out, /<ol><li><p>Wait for it to exit:<\/p><div class="code-block"><pre class="code" tabindex="0"><code>while ps -p 15861 &gt;\/dev\/null; do sleep 5; done; echo gone<\/code><\/pre><button type="button" class="icon-button code-copy" aria-label="Copy code"/);
});

test("an unindented fence still works, with or without a language", () => {
  assert.deepEqual(parseProse("Run:\n```\nnpm test\n```\nThen look."), [
    { type: "paragraph", text: "Run:" },
    { type: "code", text: "npm test", language: undefined },
    { type: "paragraph", text: "Then look." },
  ]);
  assert.deepEqual(parseProse("```bash\necho hi\n\necho there\n```"), [{ type: "code", text: "echo hi\n\necho there", language: "bash" }]);
  assert.deepEqual(parseProse("~~~ts title=x\nconst a = 1;\n~~~"), [{ type: "code", text: "const a = 1;", language: "ts" }]);
});

test("fences indented by up to three spaces are code and lose that indent; four is not a fence", () => {
  for (const pad of ["", " ", "  ", "   "]) {
    assert.deepEqual(parseProse(`${pad}\`\`\`bash\n${pad}  echo hi\n${pad}\`\`\``), [{ type: "code", text: "  echo hi", language: "bash" }], `indent ${pad.length}`);
  }
  assert.equal(parseProse("    ```\n    x\n    ```")[0]!.type, "paragraph");
});

test("a fence closes only on its own kind and at least its length", () => {
  assert.deepEqual(parseProse("````\n```\nstill code\n````"), [{ type: "code", text: "```\nstill code", language: undefined }]);
  assert.deepEqual(parseProse("```\n~~~\n```"), [{ type: "code", text: "~~~", language: undefined }]);
  // Backticks in the info string make it inline code, not a fence.
  assert.equal(parseProse("``` a ` b")[0]!.type, "paragraph");
});

test("an unclosed fence runs to the end, as while a reply streams in", () => {
  assert.deepEqual(parseProse("1. Do:\n   ```bash\n   echo hi"), [
    { type: "list", ordered: true, start: 1, items: [[{ type: "paragraph", text: "Do:" }, { type: "code", text: "echo hi", language: "bash" }]] },
  ]);
});

test("fences with a language inside bullet items, and a fence right after the marker", () => {
  assert.deepEqual(parseProse("- Install:\n  ```bash\n  npm i\n  ```\n- Done"), [
    {
      type: "list",
      ordered: false,
      start: 1,
      items: [[{ type: "paragraph", text: "Install:" }, { type: "code", text: "npm i", language: "bash" }], [{ type: "paragraph", text: "Done" }]],
    },
  ]);
  assert.deepEqual(parseProse("* ```sh\n  ls\n  ```"), [{ type: "list", ordered: false, start: 1, items: [[{ type: "code", text: "ls", language: "sh" }]] }]);
});

test("numbering carries on across a nested code block and blank lines between items", () => {
  const text = ["1. Stop it:", "", "   ```bash", "   kill 15861", "   ```", "", "2. Wait for it to exit:", "", "   ```", `   ${COMMAND}`, "   ```", "3. Start again."].join("\n");
  const blocks = parseProse(text);
  assert.equal(blocks.length, 1);
  const list = blocks[0]!;
  assert.equal(list.type, "list");
  assert.equal(list.type === "list" && list.items.length, 3);
  const out = html(text);
  assert.equal(out.match(/<ol/g)?.length, 1, out);
  assert.equal(out.match(/<li>/g)?.length, 3, out);
  assert.equal(out.match(/class="code-block"/g)?.length, 2, out);
});

test("a list that restarts after other text keeps its own first number", () => {
  const out = html("1. One\n\nSome words.\n\n2. Two");
  assert.match(out, /<ol><li>One<\/li><\/ol><p>Some words.<\/p><ol start="2"><li>Two<\/li><\/ol>/);
});

test("a fence indented too little for its item ends the list; the code is still code", () => {
  assert.deepEqual(parseProse("1. Run:\n  ```\n  ls\n  ```\n2. Then"), [
    { type: "list", ordered: true, start: 1, items: [[{ type: "paragraph", text: "Run:" }]] },
    { type: "code", text: "ls", language: undefined },
    { type: "list", ordered: true, start: 2, items: [[{ type: "paragraph", text: "Then" }]] },
  ]);
});

test("plain lists and paragraphs read as before", () => {
  assert.equal(html("Hello **there** and `code`."), "<div class=\"prose\"><p>Hello <strong>there</strong> and <code>code</code>.</p></div>");
  assert.equal(html("- a\n- b\n\n1. c\n2. d"), '<div class="prose"><ul><li>a</li><li>b</li></ul><ol><li>c</li><li>d</li></ol></div>');
  // A line that is not indented continues the item's text, as CommonMark's lazy lines do.
  assert.deepEqual(parseProse("- a long\nline"), [{ type: "list", ordered: false, start: 1, items: [[{ type: "paragraph", text: "a long\nline" }]] }]);
  // Nested lists.
  assert.deepEqual(parseProse("- a\n  - b"), [
    { type: "list", ordered: false, start: 1, items: [[{ type: "paragraph", text: "a" }, { type: "list", ordered: false, start: 1, items: [[{ type: "paragraph", text: "b" }]] }]] },
  ]);
  // Bold at the start of a line is not a bullet.
  assert.equal(parseProse("**Note** this")[0]!.type, "paragraph");
});

test("tabs and Windows line endings indent like spaces", () => {
  assert.deepEqual(parseProse("1. Run:\r\n\r\n\t```\r\n\tls\r\n\t```"), [
    { type: "list", ordered: true, start: 1, items: [[{ type: "paragraph", text: "Run:" }, { type: "code", text: "ls", language: undefined }]] },
  ]);
});

test("a fence with a language is drawn as code with a labelled copy button", () => {
  const out = html("```bash\necho hi\n```");
  assert.equal(out, '<div class="prose"><div class="code-block"><pre class="code" tabindex="0"><code>echo hi</code></pre><button type="button" class="icon-button code-copy" aria-label="Copy code" title="Copy code"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2.25"></rect><path d="M15.5 8.5v-1.75A2.25 2.25 0 0 0 13.25 4.5h-6.5A2.25 2.25 0 0 0 4.5 6.75v6.5a2.25 2.25 0 0 0 2.25 2.25H8.5"></path></svg></button></div></div>');
});

const table = (text: string) => parseProse(text).find((block) => block.type === "table");

test("a pipe table has a header, a delimiter row with alignments, and rows", () => {
  const text = ["| Name | Count | Note |", "| :--- | ---: | :---: |", "| a | 1 | x |", "| b | 22 | y |"].join("\n");
  assert.deepEqual(parseProse(text), [
    { type: "table", align: ["left", "right", "center"], header: ["Name", "Count", "Note"], rows: [["a", "1", "x"], ["b", "22", "y"]] },
  ]);
  const out = html(text);
  assert.ok(out.includes("<table>") && out.includes("<thead>") && out.includes("<tbody>"), out);
  assert.ok(out.includes('class="prose-table"'), "the table scrolls inside its own wrapper");
  assert.ok(out.includes('text-align:right'), out);
  assert.ok(!out.includes("|"), out);
});

test("a table needs no outer pipes, unescapes an escaped pipe in a cell, and pads or trims a row to the header", () => {
  const found = table(["a | b", "--- | ---", "x \\| y | z", "only", "p | q | r | s"].join("\n"));
  assert.deepEqual(found, { type: "table", align: [undefined, undefined], header: ["a", "b"], rows: [["x | y", "z"]] }, "a body row with no pipe ends the table");
  const more = table(["| a | b |", "|---|---|", "| 1 |", "| 1 | 2 | 3 |"].join("\n"));
  assert.deepEqual(more?.type === "table" && more.rows, [["1", ""], ["1", "2"]]);
});

test("a block that looks like a table but has no delimiter row stays a paragraph", () => {
  const text = ["| a | b |", "| 1 | 2 |"].join("\n");
  assert.deepEqual(parseProse(text), [{ type: "paragraph", text }]);
  // The delimiter must have as many cells as the header, and a line of dashes alone is not one.
  assert.equal(table(["| a | b |", "| --- |"].join("\n")), undefined);
  assert.equal(table(["a", "---"].join("\n")), undefined);
  assert.equal(table(["| a | b |", "| -x- | --- |"].join("\n")), undefined);
});

test("a table ends at a blank line, and text before it is its own paragraph", () => {
  const blocks = parseProse(["Results:", "| a | b |", "| - | - |", "| 1 | 2 |", "", "Done."].join("\n"));
  assert.deepEqual(blocks.map((block) => block.type), ["paragraph", "table", "paragraph"]);
});

test("inline formatting works in cells and headings, and nothing is raw HTML", () => {
  const out = html(["## The **plan**", "", "| `x` | **y** |", "| - | - |", "| <b>z</b> | **w** |"].join("\n"));
  assert.ok(out.includes("<strong>plan</strong>"), out);
  assert.ok(out.includes("<code>x</code>") && out.includes("<strong>y</strong>"), out);
  assert.ok(out.includes("&lt;b&gt;z&lt;/b&gt;"), "markup in a cell is text");
});

test("ATX headings, one to four hashes, are headings; five, no space and a bare hash are not", () => {
  assert.deepEqual(parseProse("# One\n## Two ##\n### Three\n#### Four"), [
    { type: "heading", level: 1, text: "One" },
    { type: "heading", level: 2, text: "Two" },
    { type: "heading", level: 3, text: "Three" },
    { type: "heading", level: 4, text: "Four" },
  ]);
  for (const text of ["##### Five", "#nospace", "#", "#hashtag is a tag"]) assert.deepEqual(parseProse(text), [{ type: "paragraph", text }], text);
  assert.deepEqual(parseProse("Intro\n## Next\nafter"), [
    { type: "paragraph", text: "Intro" },
    { type: "heading", level: 2, text: "Next" },
    { type: "paragraph", text: "after" },
  ], "a heading ends the paragraph before it");
  assert.deepEqual(parseProse("```\n## not a heading\n```"), [{ type: "code", text: "## not a heading", language: undefined }]);
  const out = html("## Heading");
  assert.ok(out.includes('role="heading"') && !out.includes("<h1") && !out.includes("<h2"), "modest, and not a page title");
});

test("a heading and a table inside a list item are still blocks of that item", () => {
  const [list] = parseProse(["- Item:", "", "  | a | b |", "  | - | - |", "  | 1 | 2 |"].join("\n"));
  assert.equal(list?.type, "list");
  assert.deepEqual(list?.type === "list" && list.items[0]!.map((block) => block.type), ["paragraph", "table"]);
});
