# UI mockups in chat: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A UI mockup a worker makes appears in the web GUI's chat as a live, sandboxed HTML preview, can be expanded to the file viewer's Preview tab, and is named in the terminal UI.

**Architecture:** No new block type. A worker declares the mockup with its existing `artifact` tool (HTML given as `content` with a `.html` name, so nothing is written into the project), the conductor shows it with the existing `artifact` chat block, and the GUI's artifact card learns to draw HTML in the same `<iframe sandbox="">` and `?preview=1` URL the file viewer already uses. The conductor's brief tells it how to ask for one.

**Tech Stack:** TypeScript, React (Vite) for `gui/`, Ink for the terminal UI, `node:test` run through `tsx`, Playwright (pre-installed) for the one browser check.

**Spec:** `design/2026-11-27-chat-mockups.md`

## Global Constraints

- The HTML sandbox and content policy do not change: every preview iframe has `sandbox=""` (empty), and `src/server/api.ts` is not edited. The preview policy stays `default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'`.
- No new dependencies.
- The card's label stays "Artifact". For an HTML artifact its button reads "Expand"; other artifacts keep "Open".
- Preview height in the card: 420 px, scrolling inside the frame.
- Commit messages follow the repo's style (a plain imperative sentence, no `feat:` prefix) and end with these two lines:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01M6kLg4cK5NDNffEogrAB1p
  ```
- `npm run typecheck` and `npm test` pass at the end of every task. New tests go in existing test files, which `npm test` already lists.

## Review Focus

1. **A mockup given as content has a bare name for its path** (`settings.html`, no folder). Both `previewKind` in the GUI and the gateway's preview check must still treat it as HTML. Pinned in Task 1 (`previewKind("settings.html")`) and Task 3 (gateway test).
2. **The conductor cannot list a worker's files.** `worker_read` returns no files, so the conductor only learns the mockup's `file_id` if the worker puts it in its report. The brief must say so. Pinned in Task 3 (brief test).
3. **A revision must not change a card already in the chat.** Declaring the same name again reuses the file id (`src/files/tracker.ts:226`). A new name must give a new id, and the old id must keep serving the old HTML. Pinned in Task 3 (gateway test).
4. **Clicking Expand on a mockup already open in the viewer on its Source tab** must switch to Preview. The viewer is keyed by file id, so without a change to the key it keeps its tab. Covered by the key change in Task 1 and checked in a real browser in Task 4 (the repo has no DOM test harness).
5. **A mockup that includes a `<script>` or an external stylesheet** must render without either, and without breaking the chat. Pinned in Task 3 (the mockup in the gateway test carries a script, and the policy header is checked) and checked in a real browser in Task 4 (the script must not have run).

---

### Task 1: The chat card draws HTML artifacts

**Files:**
- Modify: `gui/src/files.ts:212-217` (`previewKind`)
- Modify: `gui/src/blocks.tsx` (`OpenFile` type at line 8, `Artifact` at lines 130-150)
- Modify: `gui/src/files.tsx:17` (`Reading`), `gui/src/files.tsx:245` (where `WorkerPanels` renders `<Viewer>`)
- Modify: `gui/src/viewer.tsx:320-323` (`Viewer` props and initial mode)
- Modify: `gui/src/App.tsx:312` (`onOpenFile` prop type)
- Modify: `gui/src/styles.css` (next to `.artifact-preview`, about line 3155)
- Modify: `docs/workers.md` (Files and artifacts, about line 147)
- Test: `test/gui-files.test.ts`

**Interfaces:**
- Produces: `previewKind(path: string): "image" | "diagram" | "html" | undefined`
- Produces: `type OpenFile = (workerId: string, file: { id?: string; path?: string; preview?: boolean }) => void` in `blocks.tsx`, and the same `file` shape on `onOpenFile` in `App.tsx`
- Produces: `Reading` gains `preview?: boolean`. `Viewer` gains the prop `preview?: boolean`.

- [ ] **Step 1: Write the failing test** in `test/gui-files.test.ts`. Add `previewKind` to the import from `../gui/src/files.js`.

```ts
test("previewKind draws HTML in the chat as well as images and diagrams", () => {
  assert.equal(previewKind("settings.html"), "html", "a mockup declared as content has a bare name");
  assert.equal(previewKind("mockups/Settings.HTM"), "html");
  assert.equal(previewKind("flow.svg"), "image");
  assert.equal(previewKind("flow.mmd"), "diagram");
  assert.equal(previewKind("notes.md"), undefined);
  assert.equal(previewKind("page.html.txt"), undefined);
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `node --import tsx --test --test-name-pattern="previewKind" test/gui-files.test.ts`
Expected: FAIL, `previewKind("settings.html")` is `undefined`, not `"html"`.

- [ ] **Step 3: Make `previewKind` return `"html"` for the extensions `html` and `htm`** in `gui/src/files.ts`, using the existing `extensionOf`.

- [ ] **Step 4: Run it and see it pass**

Run: `node --import tsx --test --test-name-pattern="previewKind" test/gui-files.test.ts`
Expected: PASS.

- [ ] **Step 5: Draw the preview and the Expand button** in `Artifact` in `gui/src/blocks.tsx`:
  - When `previewKind(block.path) === "html"`, render under the head: `<iframe className="artifact-frame" sandbox="" src={contentUrl(block.workerId, block.fileId, "preview")} title={`Preview of ${block.title}`} loading="lazy" />`.
  - For HTML the button's text is `Expand`, its `aria-label` is `` `Expand ${block.title}` ``, and it calls `onOpenFile(block.workerId, { id: block.fileId, preview: true })`. Every other artifact keeps `Open` and calls `onOpenFile` as it does now.
  - Widen `OpenFile` (blocks.tsx) and the `onOpenFile` prop type (App.tsx:312) to take `preview?: boolean`. App.tsx:164-166 already spreads `file` into `setReading`, so it carries through with no other change there.

- [ ] **Step 6: Open the viewer on Preview when asked**:
  - `Reading` (files.tsx:17) gains `preview?: boolean`.
  - In `WorkerPanels`, pass `preview={reading.preview}` to `<Viewer>`, and change its key to `` `${open.id}:${reading.preview ? "preview" : ""}` ``. Expand on a file already open on Source then remounts the viewer on Preview (Review Focus 4).
  - `Viewer` takes `preview?: boolean`, and its first state is `useState<Mode>(preview ? "rendered" : defaultMode(viewer))`. The existing `modes.includes(chosen)` fallback covers a file with no rendered mode.

- [ ] **Step 7: Style the frame** in `gui/src/styles.css`, next to `.artifact-preview`. Add `.artifact-frame` with `display: block; width: 100%; height: 420px; margin-top: 12px; border: 1px solid var(--border); border-radius: 12px; color-scheme: light; background: Canvas;`. It is drawn light whatever the theme, as `.viewer-frame` is, with the same comment.

- [ ] **Step 8: Document it.** In `docs/workers.md`, under Files and artifacts, add one sentence after the paragraph about the `artifact` tool: "When the conductor shows an HTML artifact in the chat, such as a UI mockup, the web GUI draws it in place, in the same sandbox with scripts off; Expand opens it full size."

- [ ] **Step 9: Typecheck and run the whole suite**

Run: `npm run typecheck && npm test`
Expected: both exit 0.

- [ ] **Step 10: Commit**

```bash
git add gui/src/files.ts gui/src/blocks.tsx gui/src/files.tsx gui/src/viewer.tsx gui/src/App.tsx gui/src/styles.css docs/workers.md test/gui-files.test.ts
git commit -m "Draw HTML artifacts in the chat and open them on the viewer's Preview tab" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01M6kLg4cK5NDNffEogrAB1p"
```

---

### Task 2: The terminal UI names artifact blocks

**Files:**
- Modify: `src/tui/blocks.ts:46-99` (`blockLines`)
- Test: `test/blocks.test.ts` (the test at line 370, "the terminal renders every block as plain lines that fit the pane")

**Interfaces:**
- Consumes: the existing `wrap` and `hang` in `src/tui/blocks.ts`, and the `artifact` member of `ChatBlock` (`src/core/types.ts:369`).

- [ ] **Step 1: Write the failing test.** Add to the end of the existing test at `test/blocks.test.ts:370`, before the "unknown type" assertion:

```ts
const artifact: ChatBlock = { id: "b7", type: "artifact", workerId: "w1", fileId: "f1", title: "Settings page", path: "settings.html", kind: "document" };
assert.deepEqual(blockLines(artifact, [], 60), ["Artifact: Settings page", "  settings.html (open it in the web GUI)"]);
for (const line of blockLines(artifact, [], 22)) assert.ok(line.length <= 22, `"${line}" fits in 22`);
```

- [ ] **Step 2: Run it and see it fail**

Run: `node --import tsx --test --test-name-pattern="the terminal renders every block" test/blocks.test.ts`
Expected: FAIL, `blockLines` returns `[]` for the artifact block.

- [ ] **Step 3: Add `case "artifact"` to `blockLines`.** It returns `wrap(`Artifact: ${block.title}`, width)` followed by `hang("  ", `${block.path} (open it in the web GUI)`, width)`.

- [ ] **Step 4: Run it and see it pass**

Run: `node --import tsx --test --test-name-pattern="the terminal renders every block" test/blocks.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck, run the suite, commit**

Run: `npm run typecheck && npm test`. Expected: both exit 0.

```bash
git add src/tui/blocks.ts test/blocks.test.ts
git commit -m "Name artifact blocks in the terminal UI and point to the web GUI" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01M6kLg4cK5NDNffEogrAB1p"
```

---

### Task 3: The conductor knows how to have a mockup made

**Files:**
- Modify: `src/conductor/briefs.ts:96-104` (the Blocks list, and a new Mockups section right after it)
- Modify: `src/mcp/server.ts:336-344` (the `chat_block` tool's description and `data` description)
- Modify: `CHANGELOG.md` (Unreleased, Added)
- Test: `test/files.test.ts` (next to "the plain worker brief says the tool exists", about line 715)
- Test: `test/files-api.test.ts` (a new last test)

**Interfaces:**
- Consumes: `CONDUCTOR_BRIEF` from `src/conductor/briefs.ts`; the existing worker `artifact` tool and conductor `chat_block` tool through `gateway.handleTool`.

- [ ] **Step 1: Write the failing brief test** in `test/files.test.ts`. Add `CONDUCTOR_BRIEF` to its import from `../src/conductor/briefs.js`.

```ts
test("the conductor brief says how to show an artifact and how to have a mockup made", () => {
  assert.match(CONDUCTOR_BRIEF, /"artifact", data \{ worker_id, file_id \}/);
  assert.match(CONDUCTOR_BRIEF, /\nMockups:\n/);
  for (const phrase of [/self-contained HTML file/, /a name ending in "\.html"/, /No scripts/, /put the file_id that artifact returned in its report/, /worker_send/, /"settings-v2\.html"/, /Do not call task_merge or review_start/]) {
    assert.match(CONDUCTOR_BRIEF, phrase);
  }
});
```

- [ ] **Step 2: Write the gateway test** as the last test in `test/files-api.test.ts`. Add `existsSync` to its `node:fs` import.

```ts
test("a mockup given as content is previewed as a page, is shown as a block, and is written nowhere in the worktree", async () => {
  const page = `<!doctype html><title>Settings</title><style>button{color:teal}</style><p>Settings</p><button>Save</button><script>document.title = "ran"</script>`;
  const made = (await gateway.handleTool(caller(), "artifact", { title: "Settings page", content: page, name: "settings.html" })) as { file_id: string };
  assert.equal(gateway.listWorkerFiles(worker.id).files.find((f) => f.id === made.file_id)?.path, "settings.html");

  const preview = await get(`/v1/workers/${worker.id}/files/${made.file_id}?preview=1`);
  assert.equal(preview.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(preview.headers.get("content-security-policy"), "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'");
  assert.equal(await preview.text(), page);

  const shown = (await gateway.handleTool({ role: "conductor" }, "chat_block", { type: "artifact", data: { worker_id: worker.id, file_id: made.file_id } })) as { shown: boolean };
  assert.equal(shown.shown, true);

  assert.equal(existsSync(join(worker.cwd, "settings.html")), false);
  assert.doesNotMatch(git(worker.cwd, "status", "--porcelain"), /settings/);

  const revised = (await gateway.handleTool(caller(), "artifact", { title: "Settings page", content: page.replace("Save", "Save changes"), name: "settings-v2.html" })) as { file_id: string };
  assert.notEqual(revised.file_id, made.file_id);
  assert.equal(await (await get(`/v1/workers/${worker.id}/files/${made.file_id}?preview=1`)).text(), page, "the first card still shows the first version");
});
```

- [ ] **Step 3: Run both and see what fails**

Run: `node --import tsx --test --test-name-pattern="conductor brief says how" test/files.test.ts && node --import tsx --test --test-name-pattern="a mockup given as content" test/files-api.test.ts`
Expected: the brief test FAILS (there is no `"artifact", data` entry and no `Mockups:` section). The gateway test is expected to PASS already, because it pins behaviour the feature relies on. If it fails, stop and report: that would be a gap the spec did not foresee.

- [ ] **Step 4: Add the `artifact` entry to the brief's Blocks list**, after the `"table"` entry in `src/conductor/briefs.ts`, with this copy:

```
  - "artifact", data { worker_id, file_id }: a file a worker made or declared with its artifact tool, shown with a preview. Images and diagrams are drawn, and an HTML file is drawn as a page. You cannot list a worker's files, so the worker must tell you the file_id its artifact call returned.
```

- [ ] **Step 5: Add the Mockups section** after the Blocks section's last line ("Do not restate in prose what a block already shows."), with a blank line before it, and with this copy:

```
Mockups:
- When the human asks to see a UI (a mockup, a screen, "what would this look like"), start a worker for it. You cannot draw it yourself.
- Tell the worker to make one self-contained HTML file and declare it with artifact, giving the HTML as content and a name ending in ".html", so that nothing is written into the project. Inline CSS only, and images as inline SVG or data: URIs. No scripts, web fonts, stylesheets or links to other files: the preview runs and loads none of them. If the project has a UI, the worker reads its code and matches its look: colours, fonts, spacing and components. Have it put the file_id that artifact returned in its report.
- When the report arrives, show the mockup with an "artifact" block and say in a line what the human might want to react to.
- For changes, use worker_send to the same worker. Ask it to declare the revision under a new name, such as "settings-v2.html", so the earlier card keeps showing the earlier version, and to report the new file_id.
- A mockup worker has nothing to merge. Do not call task_merge or review_start for it.
```

- [ ] **Step 6: Bring the tool's own descriptions in line** in `src/mcp/server.ts`:
  - The `description` becomes: "Attach a structured block to your reply: a live worker list, a plan checklist, a summary of changed files, a link, a small table, or an artifact with its preview. It is shown under the reply of the turn you call it in. At most 4 per turn."
  - In the `data` description, the artifact part becomes: "artifact: { worker_id, file_id }, a file or diagram a worker made or declared, shown with a preview (an HTML file is drawn as a page); the worker gives you the file_id its artifact call returned." This replaces "the ids are in the worker's file list in the Tacet app", which the conductor cannot see.

- [ ] **Step 7: Record it in the changelog.** Under Unreleased, Added in `CHANGELOG.md`, add: "UI mockups in the chat. Ask the conductor to mock up a screen and a worker makes it as a self-contained HTML artifact, matching the project's own look where it has one; the web GUI draws it in the chat in a sandbox with scripts off, and Expand opens it full size. The terminal UI names it and points to the web GUI."

- [ ] **Step 8: Run both tests and see them pass**

Run: the two commands from Step 3.
Expected: both PASS.

- [ ] **Step 9: Typecheck, run the suite, commit**

Run: `npm run typecheck && npm test`. Expected: both exit 0.

```bash
git add src/conductor/briefs.ts src/mcp/server.ts CHANGELOG.md test/files.test.ts test/files-api.test.ts
git commit -m "Tell the conductor how to have a UI mockup made and shown in the chat" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01M6kLg4cK5NDNffEogrAB1p"
```

---

### Task 4: Check it in a real browser

Nothing in this task is committed unless the check finds something to fix. A fix goes back through the task that owns the code.

**Files:**
- Create (not committed): `$CHECK_DIR/mockup-check.ts`, where `$CHECK_DIR` is a directory outside the repo (the session's scratchpad if it has one). Import Tacet's modules by absolute path.

**Interfaces:**
- Consumes: everything from Tasks 1 to 3. `POST /login-link` (bearer token) returns `{ url }`, a sign-in link for the GUI (`src/commands/background.ts:72`). The gateway serves the built GUI from `dist/gui`.

- [ ] **Step 1: Build the GUI**

Run: `npm run build:gui`
Expected: exit 0, and `dist/gui/index.html` exists.

- [ ] **Step 2: Write the check script** `$CHECK_DIR/mockup-check.ts`. Start the gateway the way `test/files-api.test.ts` does in `before()`: a temporary git repo, the same idle fake adapter, `MemoryStorage`, `gateway.listen()`, one `startWorker`. Then:
  - declare a content artifact `settings.html` whose page has visible text "Settings", a teal button, and `<script>document.body.dataset.ran = "yes"</script>`;
  - call `chat_block` as the conductor with that artifact;
  - fetch the sign-in link from `POST ${gateway.url}/login-link` with `authorization: Bearer ${auth.token}`;
  - with the pre-installed Playwright (load it with `createRequire(import.meta.url)("playwright")`, since a bare ESM import may not find it; do not install another), `chromium.launch()`, viewport 1280×900, `deviceScaleFactor: 1`), go to the link and wait for `iframe.artifact-frame`;
  - assert that the frame's body text includes "Settings", and that `document.body.dataset.ran` inside the frame is not `"yes"`;
  - screenshot the page to `$CHECK_DIR/mockup-chat.png`;
  - click the button named `Expand Settings page`, and assert the viewer's segmented control has `Preview` with `aria-pressed="true"`;
  - click `Source`, click `Expand Settings page` in the chat again, and assert `Preview` is pressed again (Review Focus 4);
  - screenshot to `$CHECK_DIR/mockup-expanded.png`, then close the browser and the gateway.

- [ ] **Step 3: Run it**

Run: `npx tsx $CHECK_DIR/mockup-check.ts`
Expected: exit 0 with every assertion passing.

- [ ] **Step 4: Look at both screenshots.** Check that the mockup sits inside its card at 420 px without overflowing the chat column, and that the expanded view fills the reading pane on the Preview tab. Describe what you see in your report. If a screenshot shows a problem, fix it in the task that owns the code, then rerun Steps 1 to 4.
