# UI mockups in chat: short design

Draft for approval, 2026-11-27. Nothing here is built. The owner chose approach 1 (a worker builds a static mockup, previewed in the chat) on 2026-11-27. Choices marked **(my call)** are proposals the owner can overturn.

## Intent

When someone asks Tacet for a UI mockup ("mock up the settings page", "what would the empty state look like?"), the mockup should appear in the chat as a picture of a real page, the way Kiro Crew shows a widget inside a chat message. The point is to see a design and react to it before anyone builds it in code (the owner did not correct this reading when it was put to them). "Make the sidebar narrower" in reply gets a revised mockup.

## Goals, non-goals and anti-goals

**Goals**

- A mockup asked for in chat appears in the web GUI's chat as a live HTML preview, with a way to see it full size.
- It looks like the project's own UI (its colours, fonts and components) when the project has one, because the worker that makes it can read the code.
- Asking for a change gives a new card. Earlier cards keep showing what they showed.
- The chat stays free while the mockup is made, as with any other work.

**Non-goals**

- Clickable prototypes: no scripts run in the preview. Hover styles, `<details>` and other CSS-only effects still work.
- Sending clicks or form input back to the conductor (Kiro's widget events). Decisions already reach the human as cards.
- A conductor-drawn mockup with no worker (approach 2). It can be added later on the same preview if speed turns out to matter.
- Drawing mockups in the terminal UI.
- Styling mockups with Tacet's own theme. A mockup is of the human's app, not of Tacet.

**Anti-goals** (would make this a failure even if it works)

- Any loosening of the HTML sandbox or the gateway's content policy.
- Mockup files landing in the project's branches, where they could be merged.
- A preview so cramped or so tall that the chat becomes hard to read.

## Constraints

- HTML from a worker is already served for preview with `default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'` (`src/server/api.ts:549`) and shown in an `<iframe sandbox="">` (`gui/src/viewer.tsx:296`). This design reuses both unchanged. So a mockup must be one self-contained file: inline CSS, images as inline SVG or `data:` URIs, system fonts. No scripts, web fonts, stylesheets or linked files, because none of them will load.
- The conductor may not write files (rule 2 of its brief), and an `artifact` chat block must name a worker's file (`src/gateway.ts:2707`). So a worker makes every mockup.
- A worker's `artifact` tool already accepts `content` with a `name` and no file behind it, up to 1 MB (`src/files/tracker.ts:218`). Declaring the same name again replaces it under the same file id.
- The artifact card already previews images and Mermaid diagrams inline (`gui/src/blocks.tsx:107`). An HTML preview sits beside them.
- The dashboard design's non-goal "agent-written HTML or JavaScript" (`design/2026-11-25-dashboard.md`) is about the dashboard's own layout. It is not crossed here: these previews are of files, sandboxed with scripts off, exactly as the file viewer already shows them.

## Approaches

1. **A worker builds it; the chat previews it, view only. Chosen.** The conductor starts a worker that writes the mockup and declares it as an artifact; the artifact card draws HTML in the existing sandbox. It can match the project's look, keeps the chat free, is the smallest change, and leaves the security model alone. It is slower than a sketch drawn on the spot, because a worker has to start.
2. **The conductor draws it.** A new `mockup` block carrying its own HTML. Fast, but generic (the conductor never reads the project) and it ties up the conductor while it writes. Left for later.
3. **Clickable, like Kiro's widgets.** Scripts allowed in an opaque-origin sandbox and a channel for clicks back to the conductor. The only option that changes the security model, and it adds little that cards do not already do. Left for later.

## The design

**1. The artifact card previews HTML** (`gui/src/blocks.tsx`, `gui/src/files.ts`)

- `previewKind` learns `"html"` for `.html` and `.htm`.
- The card draws an HTML artifact in an `<iframe sandbox="">` from `contentUrl(workerId, fileId, "preview")`, the same source and sandbox as the viewer, the full width of the card at a fixed height of about 420 px that scrolls inside **(my call)**.
- For an HTML artifact the card's button reads **Expand** and opens the file viewer on its Preview tab instead of its Source tab, so the mockup fills the reading pane, with Source and Download a tab away **(my call: one button rather than the Expand and Open pair in the sketch, since the viewer already is the full-size view)**. Other artifacts keep Open as they are.

**2. The terminal UI names the artifact** (`src/tui/blocks.ts`)

- `blockLines` has no case for artifact blocks today and shows nothing. It gets one: the title, then the path and "open it in the web GUI". This covers every artifact, not just mockups.

**3. The conductor knows how to ask for one** (`src/conductor/briefs.ts`, `src/mcp/server.ts`)

- The Blocks list in the brief gains the `artifact` type, which the tool schema already has but the brief never mentions.
- A short Mockups section tells the conductor: when the human asks to see a UI, start a worker for it. Its brief asks for one self-contained HTML file, declared with `artifact` using `content` and a `.html` name, so nothing is written into the project **(my call)**; it spells out the rules from Constraints; and it says to match the project's existing look by reading its UI code, if there is any. When the report arrives, show the mockup with an `artifact` block and say in a line what the human might react to.
- For changes, send them to the same worker with `worker_send`. It declares the revision under a new name (`settings-v2.html`), so earlier cards keep the earlier version **(my call: it needs no code, where replacing in place would silently change cards already in the chat)**.
- Mockup workers have nothing to merge. The conductor does not call `task_merge` or `review_start` for them **(my call)**.

**4. Tests**

- `test/gui-files.test.ts`: `previewKind` returns `"html"` for `.html` and `.htm`, and nothing for other text.
- `test/blocks.test.ts` (or `test/tui-render.test.ts`): `blockLines` gives lines for an artifact block.
- A gateway test with the mock agent: a worker declares HTML content, the conductor shows it as an artifact block, and its preview URL is served with the existing preview policy.
- `npm run typecheck` and `npm test` pass.

## Left to the builder

- The exact preview height, and whether to scale a wide desktop mockup down to fit the card instead of letting it reflow.
- How the viewer is told to open on Preview (an option on the open-file callback is the obvious route).
- The wording of the conductor's Mockups section, within what is said above.
- Docs: a line in `docs/workers.md` under Files and artifacts, and in the CHANGELOG.
