# The mockup card: design

Draft for approval, 2026-11-27. Nothing here is built. It builds on [UI mockups in chat](2026-11-27-chat-mockups.md), which is built on this branch, and replaces parts of it (see [What this replaces](#10-what-this-replaces)). The owner asked for an in-depth pass on how mockups look and behave, with "a nice animation while the HTML is being built". They chose approach A on 2026-11-27, after seeing the audit and before the prototype. Choices marked **(my call)** are proposals the owner can overturn.

A prototype of the card was sent to the owner alongside this document. It is kept at [`design/prototypes/2026-11-27-mockup-card.html`](prototypes/2026-11-27-mockup-card.html) as the reference for geometry, keyframes and curves. Where it and this document disagree, this document wins. A builder check read this document cold, and its questions are answered in the sections below.

Revised 2026-11-30 after a review of this document and the prototype against the branch's code. Four things changed, each marked **(review)** where it appears:
- a worker that takes over a mockup shows as Revising (section 3);
- the Revising time counts from when the revision began (section 3);
- a version declared again under the same name is shown, not missed (section 2);
- HTML artifacts that are not mockups keep their natural width (section 4).

## Intent

A mockup should feel like one object in the chat, from the moment it is asked for to the last revision. That means one card that:
- shows the mockup being drawn while the worker works;
- turns into the page when the HTML arrives;
- takes each revision in place.

You should see the whole design at a glance, see it at real size when you want, and never meet a broken or blank state that leaves you guessing.

## What the audit found

The card as first built was checked in a browser at desktop and phone sizes, light and dark, loading and failing:

1. **While it is being built** the chat shows only "Worker … started". Nothing says a mockup is coming.
2. **A desktop-width mockup is cropped.** Half the layout hides behind a sideways scroll.
3. **Expand opens a side panel narrower than the card** at 1280 to 1500 px wide. On a phone, Expand lands under the worker's file list.
4. **Loading** is a blank white box.
5. **A missing file** shows raw JSON from the gateway, with the browser's own "Pretty-print" box.
6. **A link inside a mockup** navigates the frame to a 404, and the card stays blank until the page is reloaded.

The branch review added:
- the 420 px frame is too tall on phones;
- the gateway's error text for a bad `file_id` points the conductor at a list it cannot see (`src/gateway.ts:2710`);
- the viewer-key fix has no committed test.

The review also found that revisions would go to a stopped worker. That is already fixed on the branch: the conductor keeps a mockup worker open.

## Goals, non-goals and anti-goals

**Goals**

- One card per mockup, posted when the work starts, that shows it being drawn, then the page, then each revision.
- The whole layout is visible in the card at the screen size the mockup was made for, and full size in a full-window view.
- Every state says what is happening in plain words: building, waiting on you, revising, ready, no mockup, cannot be shown.
- Motion that means something: a drawing while it builds, a reveal when it lands, a grow when it expands. All of it follows the person's motion setting.
- No regressions for the other artifacts (images, diagrams, documents) and for opening files from the Dashboard, the Files screen and the inspector.

**Non-goals**

- Showing the HTML as the worker writes it. The worker hands it over in one call.
- Clickable prototypes. No scripts run; links do nothing.
- Remembering the device or version picked in a card across page reloads.
- Several mockups from one worker. One worker makes one mockup; a second mockup card for the same worker shows the same versions.
- A gallery of mockups. They stay in the chat, on the Dashboard's artifact list and on the Files screen as they are today.

**Anti-goals**

- Any loosening of the sandbox (`sandbox=""`) or of the gateway's preview policy.
- Motion when the person's motion setting is Off, or the reveal replaying for finished mockups when the page is reloaded.
- The card changing height as it moves from building to ready, which would shove the chat around while someone reads it.
- A card that can end up blank with no explanation.

## Constraints

- **The preview frame is sandboxed with scripts off and a different origin.** The GUI cannot read anything inside it: not the page's size, not its links. All it can see is the frame's `load` event, and the gateway's answer to a request for the same URL.
- **A worker's files are not part of the event stream.** A `worker.files` event moves `state.filesSeq[workerId]`, and the list is read with `GET /v1/workers/:id/files`. `useFileLists` in `gui/src/files.tsx` already does exactly this.
- **What a worker is doing** is already reduced to one line by `doingNow(worker, plan, tools)` in `gui/src/dashboard.ts`, from `state.plans` and `state.tools`.
- **Motion** is already one value, `off`, `calm` or `full`, from `MotionContext` in `gui/src/scene.tsx`. It folds in `prefers-reduced-motion` unless the person set `/motion` explicitly.
- **Nothing animates during replay.** `state.ready` is false until the event stream has caught up (`gui/src/reducer.ts`).
- **No DOM test harness.** Logic that can be pure goes in `.ts` files and is unit-tested. Behaviour in the browser is checked with Playwright against the built GUI, as on this branch so far.
- **Existing visual language.** Cards, `.label` eyebrows, `.segmented` controls, `Tile` icons, the `--accent`, `--border-strong` and `--neutral-tint` tokens, and Geist. The card must look like part of Tacet in both themes.

## Approaches

- **A. A `mockup` block posted when the work starts. Chosen.** The conductor posts the card in the same turn it starts the worker. The card follows the worker: it draws while there is no HTML, reveals the first version, and takes each revision. It needs a new block type, but the conductor no longer has to learn a `file_id` from the worker's report, which was the most fragile step of the first design.
- **B. Keep the artifact card and infer "building" in the GUI** from how the worker was started. It needs less gateway work, but the inference is fragile and the finished mockup still arrives as a second card.
- **C. Animate only the page's own loading.** This is the smallest change, but it misses the minutes of building the owner asked about.

## The design

### 1. The `mockup` block

- The conductor calls `chat_block("mockup", { worker_id, title, device? })`.
  - `worker_id` is required and must be a worker the gateway knows. The rule is the same as for `artifact`.
  - `title` is required, at most 80 characters.
  - `device` is `"desktop"`, `"tablet"` or `"phone"`. It defaults to `"desktop"`.
- The stored block is `{ id, type: "mockup", workerId, title, device }`. `BLOCK_TYPES`, `parseBlock`, `resolveBlock`, the `ChatBlock` union in `src/core/types.ts` and the `chat_block` tool's schema and descriptions in `src/mcp/server.ts` all gain it.
- The `artifact` block stays as it is, for every other file.

### 2. The card's workers, and its versions

A card follows its mockup from worker to worker **(my call)**:
- It starts at the block's `workerId` and follows each worker's `handedTo`, which the GUI already holds in `state.workers`, to the end of the chain.
- The newest worker in the chain drives the state, the live strip, the worker named in the header, and **Open worker**.
- A worker that fails as unusable and is handed off with `worker_handoff` therefore carries on in the same card.
- If the mockup worker was stopped and the human then asks for a change, the conductor hands it off with `worker_handoff` rather than starting a new worker, so the change lands in the same card (section 9). The new worker cannot see the earlier HTML, so it works from the conductor's brief.

A card's versions are the files, across every worker in its chain, that:
- have `artifact` set;
- are HTML (`previewKind(path) === "html"`);
- are not deleted.

They are ordered by `updatedAt`, oldest first, and numbered v1, v2 and so on.
- A file the gateway can no longer read (`available: false`) keeps its number, so the numbers never shift. Choosing it shows the Can't show notice (section 3).
- **A file declared again under the same name (review).** A file's id is a hash of its path, so a worker that ignores the brief and reuses the name replaces the file: same id, new content, later `updatedAt`. The card treats that as the same version with new content:
  - it keeps its number, and no new version button appears;
  - the frame is keyed on the file id and `updatedAt` together, so it is remounted and shows the new content. Without this the URL is unchanged and the old page stays;
  - it counts as an arrival, so the reveal runs and the card announces "Version N of <title> is ready" again (sections 5 and 7).

  The earlier content is gone, which is why the brief still asks for a new name (section 9).
- The card shows the latest version unless the person picked another in this card. If they did, a new version does not take over: its button pulses once instead **(my call)**.
- The version switch appears once there are two versions. With more than 6 it becomes a native `<select>` **(my call)**.

### 3. The card's states

Each state comes from the worker and the versions, through a pure function in `gui/src/mockup.ts`:

| State | When | The stage shows | The strip along the bottom of the stage |
|---|---|---|---|
| Building | no versions; the newest worker is working | the drawing (section 5) | beat dots, `doingNow`, time since the first worker started |
| Waiting | no versions; the newest worker is waiting on the person | the drawing, held still | "Waiting for your answer", and an **Open worker** button |
| Ready | at least one version, and no revision under way | the page | none |
| Revising | at least one version; the newest worker is working or waiting, and it either reported after the latest version or started after it | the page | beat dots, "Revising: " and `doingNow` (or "Waiting for your answer", with an **Open worker** button), time since the revision began |
| No mockup | no versions; the newest worker has reported, stopped or failed, or is unknown | a short notice: **No mockup came back**, then the worker's last report line or error, then **Open worker** | none |
| Can't show | the chosen version cannot be read: the gateway refuses it, or it is not available | a short notice: **This mockup can't be shown**, then the gateway's reason as a sentence | none |

- **Revising after a hand-off (review).** A worker that took the mockup over with `worker_handoff` has no report yet, so "reported after the latest version" alone would leave the card at Ready while it works. "Started after it" (`startedAt` later than the latest version's `updatedAt`) covers that. The first worker is not caught by it: it started before its own first version, so the card goes to Ready when v1 lands, as before.
- **When a revision began (review).** The time in the Revising strip counts from the newest worker's latest `worker.turn_started` event, not from its last report, which may be many minutes older than the request for a change. The reducer keeps that event's `at` for each worker. Events are replayed from the start on connect, so the time survives a reload. If there is no such event for the worker, the strip counts from its `startedAt`.
- **The strip is drawn over the bottom of the stage**, never below it. There is no footer row in any state, so the card's height does not change between Building, Waiting, Ready, Revising and Can't show **(my call, answering the builder check)**.
- **The stage's height:** `min(420px, 50vh)`, and `min(340px, 45vh)` at 600 px wide or less, which gives 340 px on a 390 × 844 phone. It keeps that height in every state except No mockup, which is as tall as its text **(my call)**.
- **The header:** the `.label` "Mockup", a tile with a mockup icon, the title, and the newest worker's agent and id under it. On the right are the version switch, the device switch and **Expand**. The header wraps below 600 px.
- **When the controls show:**
  - The controls depend on whether there are versions, not on the state. With versions, the switches stay in every state, so in Can't show the person can switch to a version that works.
  - Expand is disabled until there is a version, and while the chosen version can't be shown.
  - No mockup has no versions and hides the controls.
- Times read `m:ss`, and `h:mm:ss` from an hour.

### 4. Drawing a page: `PageFrame`

One component, used by the mockup card, by HTML artifact cards and by the full-window view:

- **Frame.** An `<iframe sandbox="">` from `contentUrl(workerId, fileId, "preview")`, exactly as today.
- **Sizes.** The page is drawn at its device's width and scaled to fit. Desktop is 1280 × 800, tablet 834 × 1112, phone 390 × 844 **(my call)**. The maths is a pure function in `gui/src/mockup.ts`:
  - desktop and tablet in a card: scale is the stage width over the device width, at most 1. The frame starts top left, and its height is the stage height over the scale, so the page fills the stage and scrolls inside it.
  - phone in a card: scale fits the whole 390 × 844 screen in the stage with 12 px around it, at most 1. It is centred, in a rounded phone outline, on a `--neutral-tint` ground.
  - full-window: desktop and tablet are scaled to the room's width less 48 px, at most 1, and centred, 24 px from the top. Phone is fitted as in a card.
  - natural, for HTML that is not a mockup: no device and no scaling. In a card the frame is the stage's width and height, as today. Full-window, it is the room's width less 48 px, at most 1280 px, centred, 24 px from the top, and as tall as the room below that.
  - a device's frame is one scrollbar wider than the device, as wide as this browser draws one **(found in the first real run)**. A page that scrolls down then still gets the device's full width. Without it, a page made exactly 1280 px wide scrolls sideways as well.
  - The size is re-measured with a `ResizeObserver`.
- **Loading.** A shimmer covers the stage until the frame's `load` event. It does not move when motion is Off. In a mockup card's first reveal, the drawing covers it instead (section 5).
- **Can't show.** Before mounting the frame, the component requests the same URL. If the answer is not OK, it shows the Can't show notice with the gateway's `error` text instead of the frame. The extra request is the cost of never showing raw JSON **(my call)**.
- **Links.** The first `load` is the page. Any later `load` means the frame went somewhere else, so the frame is put back (remounted), and the card shows "Links in a mockup don't go anywhere." for 3 seconds. The worker is also told to write links as `href="#"`, which does not reload the frame.
- **HTML artifact cards** use `PageFrame` in its natural mode, and their **Expand** opens the full-window view (section 6) with one version and no device switch **(review)**.
  - An HTML artifact is often a report or a document, not a screen. Today it reflows to the card's width and can be read there. Drawn at 1280 px and scaled to fit, it would be at about half size, which the goal of no regressions for other artifacts rules out.
  - These cards still gain the stage's height, the loading shimmer, the Can't show notice and the link handling.
  - Device sizes and scaling belong to mockup cards only.

### 5. Motion: the drawing, the reveal, the grow

**The drawing** is the one bold element. While the worker builds, a wireframe page draws itself in the stage, one region per beat, in a four-beat bar. It is a nod to the conductor:
- beat 1: page outline and top bar;
- beat 2: navigation, with the current item in the accent colour;
- beat 3: heading, text and avatar;
- beat 4: fields and the primary button, in the accent colour.

It holds for three beats, fades on the eighth, and starts again. A beat is 600 ms **(my call)**.
- Strokes are `--border-strong` and fills `--neutral-tint`, so the drawing fits either theme.
- A wide variant serves desktop and tablet, and a narrow single-column one serves phone. It follows the device switch.
- Four beat dots in the live line light in time with it.

By motion setting:

| | Full | Calm | Off |
|---|---|---|---|
| Drawing | strokes draw in, region by region | whole wireframe, breathing slowly (3.2 s) | whole wireframe, still |
| Beat dots | light in turn | first dot breathes | still |
| Reveal (first and each new version) | the page develops: opacity, a 10 px blur and colour come up over 700 ms while the drawing fades over 450 ms | 300 ms crossfade | instant |
| New version button | one pulse ring | one pulse ring | none |
| Full-window open | grows from the card's stage to the window (320 ms), backdrop fades | 200 ms fade | instant |

- The reveal runs only when a version appears, or the shown version's content is replaced (section 2), while the card is on screen and `state.ready` is true. A page loaded later shows finished mockups as they are, with no reveal.
- Keyframes live in `gui/src/styles.css`, keyed on a `data-motion` attribute on the card, the same pattern the mascot uses.
- The prototype's timings and curves are the reference.

### 6. The full-window view

- A native `<dialog>` opened with `showModal()`. It gives focus trapping, Esc to close and an inert page behind it.
- It fills the window less 16 px on each side, and all of it at 600 px wide or less.
- The header has the title, the version switch, the device switch, **Open in Files** (closes the dialog and opens the file in the inspector as today), and **Close**.
- The body is a `PageFrame` in full-window mode on a `--neutral-tint` ground.
- Focus goes to Close when it opens and back to Expand when it closes.
- The dialog and its card share one device and version choice.
- This replaces Expand-to-the-inspector's-Preview-tab.

### 7. Words, and what is announced

- The copy is the sentences quoted in sections 3 and 4.
- A visually hidden polite live region in each card announces, once each:
  - "<title> mockup is ready";
  - "Version N of <title> is ready";
  - "No mockup came back for <title>".

  The live line itself is not announced. It changes too often.

### 8. The terminal UI

`blockLines` gives a mockup block two lines:
- `Mockup: <title> (<device>)`
- `  open it in the web GUI`

### 9. The conductor and the worker

The brief's Blocks list gains the `mockup` entry. The Mockups section becomes:

- When the human asks to see a UI, start a worker. In the same turn, call `chat_block("mockup", …)` with its `worker_id`, a short title, and the device the human meant: "phone" for a mobile or app screen, "tablet" if they say so, otherwise "desktop". The card shows the mockup being drawn and then the page, and it takes revisions by itself. Do not also show it with an `artifact` block.
- If `worker_start` returns a pending card (the human is choosing an agent), there is no worker yet. Post the mockup block in the turn where you are told the worker started, and find its id with `worker_list` by task **(my call)**.
- Tell the worker to:
  - make one self-contained HTML file, sized for that device's width (1280, 834 or 390 px);
  - declare it with `artifact`, giving the HTML as content and a name ending in ".html";
  - use inline CSS, with images as inline SVG or `data:` URIs;
  - use no scripts, web fonts, stylesheets or linked files;
  - write links as `href="#"`;
  - let the page fill the width it is given, not fix it to a pixel width. A page fixed at 1280 px scrolls sideways once the frame's own scrollbar takes its share **(found in the first real run)**;
  - match the project's look if it has a UI.

  The worker no longer needs to report a `file_id`.
- When the report arrives, say in a line what the human might react to.
- Give the mockup worker no `accept` conditions **(found in the first real run)**. The mockup is handed over as content and is not written into the project, so a `file` or `changed` condition can never be met. The gateway would send the worker back to fix nothing, and the card would show Revising straight after v1.
- Revisions, keeping the worker open, and no merge or review stay as they are on the branch. One addition: if the mockup worker has been stopped and the human asks for a change, continue it with `worker_handoff` and a note saying what to change, so the change lands in the same card.

`src/gateway.ts:2710` stops telling the conductor to look in a file list it cannot see. It says instead to ask the worker for the `file_id` its artifact call returned.

### 10. What this replaces

- **Expand on an HTML artifact card.** It now opens the full-window view, not the viewer's Preview tab. `Reading.preview`, `Reading.expanded`, the `expands` counter in `App.tsx` and the `Viewer` `preview` prop go, since nothing uses them any more. That also settles the review's missing test for the viewer key.
- **The fixed 420 px frame and its CSS.** They give way to `PageFrame` and the stage.
- **The brief's mockup steps.** The `artifact` block and the `file_id` in the report give way to the `mockup` block.
- **Docs.** The first design's entries in `docs/workers.md` and the CHANGELOG are rewritten to match.

### 11. The prototype

[`design/prototypes/2026-11-27-mockup-card.html`](prototypes/2026-11-27-mockup-card.html) is the reference for the wireframe's geometry, the keyframes and the curves, and for what the document leaves unstated:
- the phone outline is a 6 px `#1d1d22` bezel in both themes;
- at Calm, the first beat dot breathes over 2.4 s;
- the dialog's backdrop fades over 240 ms.

It was updated after the builder check so that its strip and its Can't show state match section 3. Where it still differs from this document, the document wins.

### 12. Tests

- **`test/blocks.test.ts`:**
  - a valid `mockup` call, with and without `device`;
  - each rule (missing or unknown `worker_id`, missing or long `title`, bad `device`) refused with an error that names the field;
  - the terminal's two lines, fitting a 22-column pane.
- **`test/gui-mockup.test.ts`** (new, added to `npm test`):
  - the version rule;
  - every row of the state table, including revising only after a report newer than the latest version, and the newest worker of a hand-off chain driving the state;
  - a hand-off worker with no report, started after the latest version, giving Revising while it works, and the first worker still giving Ready when v1 lands;
  - the Revising time counted from the latest turn start, and from `startedAt` when there is none;
  - versions gathered across a hand-off chain, and an unavailable file keeping its number;
  - a file declared again under the same name keeping its number, and its frame key changing with `updatedAt`;
  - the fit maths for each device and mode, and for the natural mode, at a few sizes;
  - the time format.
- **`test/files.test.ts`:** the brief test is updated for the `mockup` entry and the new steps.
- **A Playwright check against the built GUI, not committed:**
  - each state;
  - the drawing at Full, and no movement at Off;
  - the reveal on a new version, and no reveal on reload;
  - Expand grows, Esc closes and focus returns;
  - a link click recovers;
  - a refused version shows the notice;
  - a phone viewport, with the stage at 340 px;
  - a refused version with the switch still usable;
  - dark mode;
  - a revision by a hand-off worker showing the Revising strip, with its time starting near 0:00;
  - a version declared again under the same name showing the new page;
  - an HTML artifact card still working, at the card's own width and not scaled.

  Screenshots of each go to the owner.

## Left to the builder

- Component and file names other than `PageFrame` and `gui/src/mockup.ts`, and how the card gets `plans`, `tools` and `filesSeq` (passing them through `Block` is the obvious route).
- The exact wireframe geometry and the mockup, desktop, tablet and phone icons, within the prototype's look.
- How the link note and the pulse are timed out, and how a remount is forced.
- The wording of the brief, within section 9.
