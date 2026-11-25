# Dashboard: analysis and draft design

Draft for approval, 2026-11-25. Nothing here is built. The owner chose widgets (approach A) on 2026-11-25. Choices marked **(my call)** are proposals the owner can overturn.

## Intent

Replace the GUI's thin Board with a dashboard that Tacet itself builds and keeps up to date, in the way Kiro Crew's bots each compose their own dashboard. It should show, on one page:

- every worker, and what each is doing right now;
- the artifacts they produced;
- what needs the human's attention;
- how older work stands: what finished, what merged, and what went quiet.

The human shapes it by asking in chat ("put pull requests at the top", "hide schedules", "show cost per agent this week"), not by editing files.

## Goals, non-goals and anti-goals

**Goals**

- One page answers: what is running, what is it doing, what needs me, what came out of it, and where older work ended up.
- Every item that needs the human can be acted on from the page.
- The conductor builds and rearranges the page when asked in chat, and nothing changes until the human keeps it.

**Non-goals**

- Agent-written HTML or JavaScript. The owner chose widgets; see [Approaches](#approaches).
- Per-person layouts. A shared hosted gateway shares one layout, as it already shares rules, schedules and models.
- Replacing the Conversation view, or the inspector that opens when you select a worker.
- Fixing the unbounded replay of the event log at page load. That is a separate follow-up (see [Risks](#risks)).

**Anti-goals: it fails, even if it works, if**

- it shows a number that is wrong or stale without saying so;
- it needs conductor turns to stay current;
- it hides an open card or a failed worker behind a layout the conductor chose. The Needs you section cannot be removed, only moved;
- it makes the GUI noticeably slower to load.

## What exists today

**The Board** (`gui/src/App.tsx:1051`) is four lanes of worker cards (Working, Waiting on you, Reported, Closed). Each card shows the task id, agent, model, turn count and last report summary. Nothing else.

**The gateway already holds far more than the Board shows.** All of these are in `WorkerInfo` or in GUI state and are never shown on the Board:

| Data | Where it lives | On the Board? |
|---|---|---|
| What the worker is doing now: latest plan entries, recent tool calls | `State.plans`, `State.tools` (GUI reducer) | No |
| Checks and acceptance results, fix rounds | `WorkerInfo.verification`, `fixRounds` | No |
| Independent review verdict | `WorkerInfo.review` | No |
| Stuck detection (repeating, silent, long turn) | `WorkerInfo.stuck` | No |
| Files that clash with another worker | `WorkerInfo.overlaps` | No |
| Merged into the task branch | `WorkerInfo.merged` | No |
| Context window use and cost | `WorkerInfo.usage` | No (inspector only) |
| Handed on to another agent | `WorkerInfo.handedTo`, `continues` | No |
| Artifacts and changed files | `GET /v1/workers/<id>/files` | No (Files screen, one worker at a time) |
| Pull requests and their checks | `GET /v1/state` → `pullRequests` | No |
| Schedule runs, including "needs you" | `State.runs` | No |
| Turns today against the budget | `GET /v1/state` → `turnsToday`, `budget` | No |
| Open cards | `State.cards` | Count only |

**Some data the GUI cannot reach at all:**

- **The conductor's ledger** (`src/gateway.ts:2204`): one entry per task with its goal, phase, next step, notes, what was ruled out and the contract. This is the best record of the status of old work, and only the conductor can read it (`ledger_read`, and the snapshot in `src/conductor/snapshot.ts`).
- **A cross-worker artifact list.** Files are listed per worker. The Files screen fans out over every worker.

**History is all there, but it is expensive to rebuild.** Ended workers are never dropped from the gateway (`live` is never pruned), and the event log is never trimmed (`docs/architecture.md:90`). The GUI rebuilds workers, cards and the conversation by replaying the whole log from `seq 0` on every page load (`gui/src/store.ts`). A dashboard over months of history must not add to that. History widgets need server-side summaries.

**Tacet deliberately never runs agent-written code in the browser.** HTML artifacts are previewed under `default-src 'none'; ... sandbox`, with scripts off (`src/server/api.ts:502`, `docs/workers.md:160`). Chat blocks are "data only: front ends render every field as text" (`src/core/types.ts`, `ChatBlock`). A live dashboard written as HTML and JavaScript by an agent would cross that line, so it has to be a deliberate decision.

**A gateway can be shared.** By default, a hosted gateway lets in everyone the sign-in rules allow. It is meant for "a team that trusts its members", who already share its rules, schedules and models (`docs/hosted-mode.md`, Owners and Security notes). A gateway per person is the longer-term plan, but its front door is not written yet. Changes that come through the API record the `Actor` who made them.

**Tacet has no idea of a task being finished.** `WorkerInfo.merged` means merged into the task's integration branch `tacet/<task>`. Tacet never merges into the project's own branch. A pull request merging is the only "landed" signal, and many projects never open one.

**Cost is a running total, not a history.** `WorkerUsage.cost` is the latest total the agent reported for its session, in its own currency or credits (`src/gateway.ts:2792`). A restarted session starts counting again, and the conductor's own cost is not tracked.

## Prior art: Kiro Crew bot dashboards

From Kiro's docs and changelog ([blog](https://kiro.dev/blog/crew-bots/), [quickstart](https://kiro.dev/docs/crew/bots/quickstart/), [changelog](https://kiro.dev/changelog/crew/), [crew-members.md](https://raw.githubusercontent.com/kirodotdev/KiroCrew/master/src/kiro_crew/docs/crew-members.md)):

- **The bot composes the page itself** with a `dashboard` skill. The page sits in a Dashboard tab beside the bot's thread.
- **You customise it by asking in chat**, for example "Add a section for open pull requests" or "Highlight tasks that need my approval".
- **Changes are staged.** You keep or discard them from the Dashboard tab.
- **Every figure has a provenance.** It comes either from the crew log or from a value the bot wrote, which is labelled "crewmate wrote this". A cost nobody measured shows a dash, not 0.
- **Staleness is visible.** A preview feature flags fields the bot has not rewritten for a day.
- **Download as HTML** saves one static file you can open offline.
- **Status lives outside the page.** The roster shows each bot as Working, Needs you, Unread or Scheduled, plus an "on watch" mark.
- **Not documented:** how the page gets live data, its storage format, and how it is sandboxed.

**What to take:** customising through chat, staged keep or discard, provenance labels, export.

**What to do better:** Kiro's figures go stale because the bot has to rewrite them. Tacet's gateway already knows every fact live. Tacet's page should bind to live gateway data, and the conductor should write only the layout and its own commentary. Nothing goes stale except the commentary, and that is labelled with its age.

## Approaches

**Picked: A, widgets.** The owner chose it on 2026-11-25. The sandboxed HTML panel that C would add later is not in this plan. It can be revisited if the catalogue proves too limiting.

### A. Tacet arranges live widgets (declarative layout, built-in renderer)

The conductor writes a dashboard **spec**: a JSON list of sections. Each section is a widget from a fixed catalogue (workers, attention, tasks, artifacts, pull requests, metrics, a note, a table), with its own filters, grouping and columns. The GUI renders the spec with its own components, live from the event stream.

- **Pro: safe.** It needs no agent-written script, which matches the existing "data only" rule for chat blocks. Untrusted text from tickets and reports is only ever shown as text.
- **Pro: always correct and live.** Every number comes from the gateway, so the conductor spends no turns refreshing it.
- **Pro: native.** It uses the GUI's themes and accessibility. The TUI can render a text version of the same spec.
- **Pro: cheap.** A layout change is one small tool call, not a worker run.
- **Con: limited.** It is only as expressive as the catalogue. A bespoke visual, such as Kiro's star-field "Issue Observatory", needs a new widget first.

### B. Tacet writes an HTML page (Kiro, literally)

A worker writes `.tacet/dashboard/index.html` with HTML, CSS and JavaScript. The GUI shows it in a sandboxed iframe (`sandbox="allow-scripts"`, opaque origin, `connect-src 'none'`). It pushes a read-only JSON snapshot in with `postMessage` on every change.

- **Pro: anything is possible.** Any visual, any layout.
- **Con: new attack surface.** It allows scripts in agent-written content. The page cannot reach the API, but text injected through a ticket or a worker report could steer it into misleading the human, for example with a fake "approve" button or wrong numbers.
- **Con: fragile.** It breaks when the data shape changes, and its quality varies from agent to agent.
- **Con: costly.** Every redesign costs a worker run. Themes, dark mode and accessibility are up to the agent. The TUI gets nothing.

### C. A first, with B as an optional panel later

Build A as the dashboard: it covers everything asked for, since all of it is gateway data. Add one more widget type later, `custom`: a sandboxed HTML panel written by a worker and fed the same read-only data as B. It is off by default, and each version has to be kept by the human.

The parts that matter most stay reliable: what needs you, and what workers are doing. Bespoke visuals still have a place, and the security line is crossed only in one labelled, opt-in panel.

**Considered and dropped:**

- **A fixed dashboard with show and hide toggles.** Tacet would not build anything, which misses the point. A's default spec is this, before anyone customises it.
- **The conductor rewriting a static page on a timer.** It goes stale between turns and burns turns. This is the weakness Kiro's staleness flag works around.

## Design

### The default dashboard (before anyone customises it)

```
Dashboard                                    layout kept 2 h ago · Customise · Reset
3 working · 1 waiting on you · 1 stuck?   turns today 41/200   cost today $4.12   PRs 2
┌ Needs you (4) ───────────────┐┌ Workers now ─────────────────────────────────────┐
│ ● Redirect or banner?   12m  ││ payments-retry                                    │
│   w-3a  [Login] [Banner]     ││  ● claude-code · opus  Writing tests (3 of 5) 14m │
│ ● w-7c may be stuck:         ││    checks ✓  review –  12 files  context 61%      │
│   same tool 6 times          ││  ● kiro  reviewing w-3a: reading the diff      2m │
│   [Open] [Stop]              ││ docs-site                                         │
│ ● PR #41: checks failing     ││  ◐ kiro  Waiting on you: which locale first?  12m │
│ ● "nightly" run needs you    │└───────────────────────────────────────────────────┘
└──────────────────────────────┘
┌ Artifacts ────────────────────────────────────────────────────────────────────────┐
│ ▤ Rollout plan · payments-retry · 5m    ◇ Auth flow diagram · login · 1h    more… │
└───────────────────────────────────────────────────────────────────────────────────┘
┌ Tasks and older work ──────────────────────────────────── open ▾   last 30 days ▾ ┐
│ payments-retry   building   next: review        2 workers  PR #41 ✗   active 2m   │
│ login-banner     merged     PR #38 merged ✓     1 worker              3 days ago  │
│ flaky-ci         quiet ⚠    branch not landed, nothing for 9 days     9 days ago  │
└───────────────────────────────────────────────────────────────────────────────────┘
```

**Pulse strip:** the conductor's state; how many workers are working, waiting and possibly stuck; turns today against the daily budget; cost today; open pull requests. Cost shows a dash when no agent reported one, as Kiro does.

**How cost is counted (my call).**

- **Cost today** is cost *incurred* today. The gateway keeps a small ledger of usage samples. Each time a worker reports usage, it records the increase since that session's previous report. A total lower than the previous one means the session restarted, and the new total is the increase.
- **History is rebuilt from the log.** On the first start after release, the ledger is built from the `worker.update` usage events already in the event log, so history is not lost.
- **Currencies are never added together.** Figures in different currencies are shown side by side, for example "$4.12 · 310 credits".
- **Workers only.** The figure covers workers, is labelled "workers", and leaves the conductor out until it reports a cost.

**Needs you:** one queue, oldest first. Each row has its own action.

| Item | From | Action |
|---|---|---|
| Open card of any kind | `State.cards` | Answer inline (reuses `DecisionCard`) |
| Worker possibly stuck | `WorkerInfo.stuck` | Open, Stop |
| Worker failed and not handed on | `state === "failed"` and no `handedTo` | Open, Ask the conductor |
| Checks still failing after fix rounds | `verification.status === "failed"` | Open checks |
| Review asked for changes, or was unclear | `review.status` | Open review |
| Files overlapping with another worker | `overlaps` | Open both |
| Pull request checks failing, or ready to merge | `pullRequests` | Open PR |
| Schedule run waiting on you, or failed | `ScheduleRun.status` | Open run |
| MCP server waiting for approval, or unavailable | `/v1/state` → `mcp` | Open settings |
| Daily turn budget over 80 % used | `turnsToday` against `budget` | Open settings |
| Quiet work (defined under Tasks and older work) | Task summary (below) | Open task, Ask the conductor, Archive |

**How an item leaves Needs you (my call).** Cards have their own lifecycle. Every other item is worked out from state that does not reset on its own: a failed worker stays failed forever. So an item leaves the queue in one of three ways:

1. **It is resolved.** The state that raised it changes: the worker is handed on, checks pass, or the review is redone. Overlaps count only while both branches are unlanded and neither task is archived.
2. **Its task is archived.** Archiving says "I'm done with this task, whatever state it is in". Only the human archives a task, from the dashboard. The conductor can suggest it with a card. Archived tasks drop out of Needs you and out of the "open" filter on Tasks, but stay under "all". They can be unarchived.
3. **The human dismisses it.** A dismissal is stored on the gateway against the item's id *and the state that raised it*, such as the failure's time or the check run. If the same thing goes wrong again, the item comes back.

Each item has a stable id, for example `failed:<workerId>:<endedAt>` or `checks:<workerId>:<verification.at>`. Open cards are not shown a second time as derived items: a stuck worker with an open `stuck` card shows once, as the card. Nothing is dismissed or archived by the conductor, so it can never hide a failure from the human (anti-goal 3).

**Workers now:** grouped by task. Each row gives the phase, agent and model, and *what it is doing now*: the plan entry in progress, else the latest tool call's title, else the last report. It also shows time in the current turn, check and review badges, files changed, artifact count and context use. The Board's four lanes become a grouping option (`groupBy: "phase"`), so nothing is lost.

**Artifacts:** declared artifacts from every worker, newest first, with a kind icon, title, task and age. A click opens the existing viewer.

**Tasks and older work:** one row per task, built from the ledger plus the task's workers and pull request. Each row gives goal, phase, next step, workers by outcome, landed or not, pull request state and checks, and last activity. It filters by open or all, and by time range. Tasks the conductor never recorded in the ledger still appear, built from their workers' task ids.

**A task's outcome (my call).** It covers both ways work leaves Tacet: through a pull request, or by someone merging the branch themselves. Each task is exactly one of these, in this order:

| Outcome | Meaning |
|---|---|
| **archived** | The human archived it. |
| **active** | At least one worker is open. |
| **waiting** | It has an open card. |
| **landed** | Its pull request merged, *or* its work is in the project's current branch. The check is `git merge-base --is-ancestor` of the tip of `tacet/<task>`, or of each worker branch with changes when there is no integration branch, against the main checkout's `HEAD`, cached per tip commit. A task whose PR closed unmerged is not landed. |
| **unlanded** | None of the above, and work is still on a branch, but something happened within the last N days. |
| **quiet** | None of the above, its work has not landed, and nothing happened for N days (default 7, set per widget). This is what "what went quiet" catches: work stranded on a branch. |
| **ended** | None of the above, and nothing is left to land. Every worker is stopped or failed, and none changed files that are still on a branch. |

"Done" and "abandoned" are dropped as outcomes. Tacet cannot tell them apart without the human, and archiving covers the human's side.

**Conductor's note (optional, not in the default).** This is free text the conductor wrote, rendered through the existing markdown renderer with raw HTML off. It carries "written by the conductor" and its age, and turns amber after a day, as Kiro's staleness flag does.

It is not in the default layout, because keeping it current would cost conductor turns. The conductor's running commentary already reaches the page for free: the goal, phase and next step it records in the ledger are shown in Tasks and older work. A note appears when the human asks for one, for example "keep a note of this week's priorities on the dashboard". **(my call)**

### The spec

```json
{
  "version": 1,
  "sections": [
    { "id": "pulse", "widget": "metrics", "measures": ["workers_open", "cards_open", "turns_today", "cost_today", "prs_open"] },
    { "id": "attention", "widget": "attention", "title": "Needs you", "width": 1 },
    { "id": "now", "widget": "workers", "title": "Workers now", "filter": { "open": true }, "groupBy": "task", "width": 2 },
    { "id": "artifacts", "widget": "artifacts", "limit": 12 },
    { "id": "tasks", "widget": "tasks", "title": "Tasks and older work", "filter": { "since": "30d" }, "quietAfterDays": 7 }
  ]
}
```

Catalogue v1: `metrics`, `attention`, `workers`, `tasks`, `artifacts`, `pull_requests`, `schedules`, `activity` (filtered event timeline), `note` and `table`. Every widget takes `id`, `title`, `width` (1 to 3 columns) and its own filters.

The measures are a fixed, gateway-computed set:

- `workers_open`, `workers_by_phase`, `cards_open`;
- `turns_today`, `cost_today`, `cost_by_agent_7d`;
- `checks_pass_rate_7d`, `median_time_to_done_7d`;
- `prs_open`, `tasks_quiet`.

The conductor cannot invent a measure, so every number on the page comes from Tacet's records. Only `note` and `table` carry text the conductor wrote, and they are labelled so.

The `attention` section can be moved and resized, but never hidden or removed. The schema refuses a spec without one, and the GUI offers no Hide on it (anti-goal 3).

The spec is validated with zod, like everything else at the gateway's edge. An invalid spec is refused with an error that names the field and lists the allowed values, so the agent can fix it on its next call.

### Customising through chat

1. **You ask.** For example: "Put pull requests at the top and hide schedules."
2. **The conductor reads the current spec.** It calls `dashboard_read`, which returns the spec and a short catalogue. The catalogue is not in the brief, so it costs tokens only when used.
3. **The conductor proposes a change.** It calls `dashboard_propose { spec, summary }`. The gateway validates it, stores it as **staged** and emits `dashboard.staged`.
4. **You see it before keeping it.** The Dashboard view shows the staged layout under a bar: *"Proposed: pull requests moved up; schedules hidden. Keep · Discard · Compare."* The conversation gets a small chat block with the same buttons. Keeping it emits `dashboard.changed` and records the `Actor`.
5. **Undo is always there.** The last 20 kept versions are stored, and "Revert" and "Reset to default" are in the view.

The conductor may also propose a layout on its own initiative, for example adding a section when a release task starts. That goes through the same staging, so nothing changes without the human. **(my call)**

A few direct edits work without a conductor turn: hide a section, move it up or down, change its width. Asking the conductor just to move a box is a waste of a turn. **(my call)**

**Note and table text skips staging (my call).** The conductor writes it with its own tool, `dashboard_note { section, text }` (or `rows` for a table), and it shows at once. Text is labelled and can neither hide nor move anything. Staging it would leave every note waiting on a Keep click, and so always stale. Adding or removing a note *section* is a layout change and is staged as usual.

**On a shared gateway (my call)**, the layout belongs to the gateway, like rules and schedules. Anyone signed in can keep, discard or edit it. Every change records its `Actor`, and the view shows "kept by Sam, 2 h ago". A proposal shows who asked for it.

### Storage

The kept spec and its history live in gateway storage (the `docs` table), alongside workers and cards. Dismissals and archived tasks are stored there too. **(my call)**

**Which layout wins (my call):**

- **Before anything is kept,** the dashboard uses `.tacet/dashboard.json` when the project has one, else the built-in default.
- **Once a layout is kept,** it wins. A later change to the team file does not overwrite it. Instead it shows as a staged proposal, "The team default changed", with Keep, Discard and Compare. A file change counts as a proposal like any other, so nothing changes without the human.
- **Reset** goes back to the team file when there is one, else to the built-in default.
- **"Save as team default"** in the Dashboard view's menu writes the current layout to `.tacet/dashboard.json`, through `POST /v1/dashboard/export`. It is in phase 2, and no slash command is needed. This is the only time Tacet writes the file, just as `PUT /v1/models` writes `.tacet/config.json` only on an explicit change. It works the same on a hosted gateway, where the checkout is the gateway's.

### Gateway and API changes

| Change | Why |
|---|---|
| `GET /v1/dashboard` → `{ spec, staged?, history }` | The layout |
| `POST /v1/dashboard/keep`, `/discard`, `/revert`, `/reset`, `/export`; `PUT /v1/dashboard` for direct edits | Staging, direct edits, saving the team default |
| `GET /v1/tasks` → task summaries (ledger + workers + PRs + outcome), with `?since=` and `?archived=` | Older work without replaying the log in the browser; makes the ledger visible to front ends at last |
| `POST /v1/tasks/<task>/archive`, `/unarchive` | Archiving, by the human only |
| `GET /v1/attention` → the Needs you items; `POST /v1/attention/<id>/dismiss` | One definition of the queue for every front end; dismissals |
| `GET /v1/artifacts` → declared artifacts across workers, newest first, paged | Cross-worker artifact list |
| `GET /v1/metrics?names=` → the measures | Computed once on the server |
| Events `task.archived` and `attention.dismissed`, each with its `Actor`; `dashboard.staged` and `dashboard.changed` in phase 2 | Live updates. The page refetches the summaries when an event it already receives could change them, such as `worker.*`, `card.*` or `pr.changed`, and once a minute for merges made outside Tacet. There are no extra signal events, because the event log keeps every event forever. |
| Conductor tools `dashboard_read`, `dashboard_propose`, `dashboard_note` | Customising through chat |
| Conductor card kind `archive_suggestion` | The conductor suggests archiving; the human decides |
| `Card.kind` / `ChatBlock` type `dashboard` | Keep or discard from the conversation |

The new logic goes in a new `src/dashboard/` folder:

- `schema.ts`: the zod spec and the catalogue;
- `defaults.ts`: the default spec;
- `data.ts`: pure functions for attention, task outcomes, artifacts and metrics, testable without a gateway;
- `usage.ts`: the cost ledger and its rebuild from the event log;
- `landed.ts`: the cached `git merge-base --is-ancestor` checks;
- `store.ts`: the kept spec, the staged spec, history, dismissals and archived tasks.

`src/gateway.ts` only wires these in. It is already 4,500 lines.

### GUI

- A new `gui/src/dashboard.tsx`, with one component per widget, reusing `StatusDot`, `DecisionCard`, the viewer and `PHASE_TONE`.
- "Board" in the side nav becomes "Dashboard". Its count is the "Needs you" total, not the open-worker count, since that is the number that asks for action. Conversation stays the home view, with a setting to open on Dashboard instead. **(my call)**
- *What it is doing now* comes from `State.plans` and `State.tools`, which the reducer already keeps. It needs no new data.

### Other surfaces

- **TUI:** `/dashboard` prints a text rendering of the pulse strip, attention and workers now. `tacet status` gains the attention list. **(my call; phase 3)**
- **Download as HTML:** the gateway renders the current dashboard to one static, script-free file, for pasting into a status update. This is Kiro's export. **(phase 3)**

## Plan

| Phase | What ships | Main files | Size |
|---|---|---|---|
| 0. Data | `src/dashboard/data.ts`, `usage.ts`, `landed.ts`; task outcomes, attention items, dismissals, archiving, the cost ledger with its rebuild; `GET /v1/tasks`, `/v1/attention`, `/v1/artifacts`, `/v1/metrics` (the pulse measures only; the rest come in phase 3) | `src/dashboard/*`, `src/server/api.ts`, `src/core/types.ts`, `gateway.ts` (wiring) | M |
| 1. Default dashboard | The Dashboard view with the default spec, replacing Board: Needs you with inline actions, Dismiss and Archive; workers now; artifacts; tasks and older work; pulse. Not customisable yet. | `gui/src/dashboard.tsx`, `App.tsx`, `styles.css` | M |
| 2. Customising | Spec storage, staging and history; `dashboard_read`, `dashboard_propose` and `dashboard_note`; keep or discard in the view and in chat; direct hide and move; the team file and "Save as team default"; the conductor's archive suggestion card | `src/dashboard/store.ts`, `gateway.ts`, `mcp/server.ts`, `conductor/briefs.ts`, the mock agent in `test/fixtures` | M–L |
| 3. Reach | Metrics widgets, activity timeline, TUI `/dashboard`, Download as HTML | `src/tui/*`, `src/dashboard/export.ts` | M |

Phase 1 alone already answers most of "leaves much to be desired". Each phase is shippable on its own.

**Tests**, in the style the repo already uses:

- `src/dashboard/data.ts` is pure, so attention, task outcome and metric rules get fixture tests: a failed worker that is dismissed and then fails again; a quiet task that lands; mixed currencies; a session restart in the cost ledger.
- `landed.ts` is tested against a real temporary git repository, as the existing worktree tests are.
- A gateway test drives `dashboard_propose` → staged → keep → `dashboard.changed`, with a new mock-agent directive.
- API tests cover the new routes, including hosted-mode actors.
- The GUI reducer handles the new events in its DOM-free tests.

Every new test file is added to the `test` script in `package.json` (`docs/architecture.md`).

**Docs:** a new `docs/dashboard.md`, plus additions to `docs/http-api.md` and `docs/cli.md`, and a CHANGELOG entry.

## Risks

- **Replaying the log at page load is already unbounded.** It is outside this work, but the dashboard must not lean on it: history widgets read `/v1/tasks` and `/v1/metrics`, not the replayed stream. A follow-up worth doing is a state snapshot with a tail replay.
- **Token cost to the conductor.** The catalogue lives in the `dashboard_read` result, not in every brief. Specs stay small.
- **Ledger gaps.** Tasks the conductor never recorded in the ledger still appear, built from their workers' task ids, but with no goal or next step.
- **Quiet-work false alarms.** N defaults to 7 days and can be set per widget, and Archive clears a task for good.
- **Landed checks on a busy repository.** One `merge-base` call per unlanded task, cached by tip commit and the main checkout's `HEAD`, is cheap. It is re-run only when either moves.
- **Cost before release.** The rebuild from the event log is only as good as what agents reported. Sessions that never reported usage show a dash, not 0.

## Decisions

**The owner's:**

- Widgets (approach A), not agent-written HTML. The optional custom HTML panel is out of this plan.

**My calls, open to change:**

- **Needs you.** An item leaves when it is resolved, when its task is archived, or when the human dismisses it. A repeat of the same problem brings it back. Only the human archives or dismisses; the conductor can suggest archiving.
- **Task outcomes.** A task is archived, active, waiting, landed (its PR merged, or its branch reached your current branch), unlanded, quiet or ended. "Done" and "abandoned" are not tracked.
- **Cost today.** It is cost incurred today, by workers, from a new usage ledger rebuilt from the event log. Currencies are never added together.
- **Conductor's note.** It is optional and not in the default layout. Note text is written directly and labelled; it is not staged.
- **Staging.** Layout changes are always staged, including ones the conductor makes on its own initiative and changes to the team file.
- **Direct edits.** Hide, move and width work in the GUI without a conductor turn. Needs you can be moved but never hidden.
- **Shared gateways.** One layout per gateway. Anyone signed in can change it, and the actor is recorded.
- **Storage.** The layout, dismissals and archives live in gateway storage. `.tacet/dashboard.json` is an optional team default, written only by "Save as team default".
- **Navigation.** "Board" becomes "Dashboard" in the nav, and its count is the Needs you total. Conversation stays the home view.
- **Phase 3.** The TUI `/dashboard` and Download as HTML come in phase 3.
