# Changelog

Notable changes to Tacet. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change the API or the event contract.

## Unreleased

### Added

- "How work turned out" on the Dashboard: for each agent and model, how many ended workers passed their checks first time, were sent back, and were approved first time, with the median peak context and the cost, written as counts. Task rows show the size of their briefs, their peak context and how often they were sent back. The route is `GET /v1/dashboard/outcomes`.
- Headless mode: your own MCP-capable agent or IDE can be the conductor. `tacet mcp serve --cwd <project>` is a stdio MCP server that starts, or attaches to, a background gateway with no conductor of its own (`tacet serve --headless`, `tacet start --headless`, with `--idle-minutes` to shut it down when nobody is using it). The agent gets 18 tools (25 with `--extended-tools`), among them `worker_wait`, which waits for reports, questions and cards from a typed inbox, `inbox_read` and `tacet_status`. Cards are still answered by a person in the web GUI, which opens on the Dashboard, hides Schedules and replaces the message box with a notice. A worker question nobody picks up within two minutes, or asked while no agent is attached, becomes a card. Headless mode trusts the host agent: it has a shell on your machine, so the cards are friction for a well-behaved agent, not a barrier against a hostile one.
- Landing a task in your branch. The conductor's `task_land` and a **Land in `<branch>`** button on the Dashboard's task row (next to Archive) both raise one "Merge `<task>` into `<branch>`?" card; nothing changes in your project folder until you answer it. The card says what will change, that it changes the files in your folder, how to undo it, and what the project's checks said (when they fail the button reads "Merge anyway" and starts focused on "Not now"). The merge is a merge commit that never pushes. If it cannot be done (an unfinished merge or rebase, a detached HEAD, uncommitted changes to tracked files, an open worker, a conflict) nothing is changed and the row or the chat says why in a sentence. The chat says `<task> is now in <branch> (<sha>).` when it is done, in the web GUI and the terminal.
- Decision cards can name a default option (`defaultOption`): it takes focus when the card appears, only if nothing else has focus, so typing in the message box is never interrupted, and the other options are drawn as the cautious ones. The terminal marks it "(default)".
- UI mockups in the chat. Ask the conductor to mock up a screen and it posts one `mockup` card as the work starts. The web GUI draws a wireframe while the worker builds, reveals the page when the HTML arrives, keeps each revision as a version, shows it at desktop, tablet or phone width, and opens it in a full-window view. The page runs in a sandbox with scripts off. The terminal UI names it and points to the web GUI.
- A Dashboard in the web GUI, in place of the Board: what needs you in one list, with cards answered in place and other items dismissed or their task archived; what each worker is doing now; the latest artifacts; and every task with its outcome, including work that went quiet without landing. `/board` is now `/dashboard`. See [Dashboard](docs/dashboard.md); the routes behind it are under [Dashboard](docs/http-api.md#dashboard) in the HTTP API.
- A files and artifacts viewer. Each worker has a list of the files it produced, with a Files screen in the web GUI, Files, Plan and Reports tabs on a worker, a reader that renders Markdown, Mermaid diagrams, images, tables, JSON and code, and `/files` in the terminal.
- An `artifact` tool that lets a worker name a file, or a piece of text, as something it wants you to see.
- Themes for the terminal UI and the web GUI, with `tacet theme` commands.
- Hosted mode, switched on by a server settings file (`--server-config` or `TACET_SERVER_CONFIG`) and described in [Hosted mode](docs/hosted-mode.md): a public listener with its own sign-in by site token, pass or redirect, who-did-what on events, and a company layer of MCP servers and rules.
- Rules can be edited. The Rules screen has an Edit button on each rule that can be removed, with the same fields as adding one, saved with `PUT /rules/:id`. A rule the company fixed has neither Edit nor Remove.
- Stop on the sidebar's worker rows (on hover and keyboard focus, always shown on a phone) and on each open worker in the Dashboard's Workers now. It asks first ("Stop?") and then does what the worker panel's Stop worker does: the worker writes a summary before it stops.
- Chat shows Markdown tables, in a box that scrolls sideways on a narrow screen, and `#` to `####` headings.
- The Dashboard's and the Files screen's empty states say what to do first and have a button to the Conversation screen.
- A new conversation says what was kept: workers keep running, and the earlier messages are one click away under Show earlier conversation.
- Workers are shown by their label, not only by their agent's name: the sidebar, the worker panel, the Dashboard's Workers now, the chat's workers block and mockup card, the Files screen, the Stop controls' accessible names and the terminal's worker list. A worker from before labels gets one worked out from its brief, its workflow or the worker it reviews.
- Checks say which checks ran and how long each took, and when a worker changed what a check runs in package.json ("test was ..., now ...") the chat, the worker panel and the Dashboard say so. The Dashboard item can be dismissed, and its script text is shown as typed. The terminal shows the same lines.
- The conductor's turn shows how long it has gone, in the conversation, the sidebar's conductor status and the terminal's status line. After 20 seconds without any activity it says how long it has been quiet, and after 2 minutes the conversation says it is still waiting on the agent and that you can interrupt it.

### Changed

- A task's outcome reads "In your branch" and "Not in your branch" instead of "Landed" and "Not landed", on the Dashboard and in its filter and quiet-task sentence. Hovering the label says where the work is: "Its work is on tacet/notes-app, not in master."
- The conductor now says where merged work is: it is on `tacet/<task>` and not in your branch until it is landed or a pull request is merged, and it offers both ways, rather than saying "merged" with no place.
- The worker panel says who stopped a worker ("Stopped by you", "by the conductor" or "by Tacet"), in its header and as a "Stopped by" row in Details. The sidebar and the Dashboard keep the one word "Stopped" and give the full phrase on hover and to screen readers. A worker stopped before this was recorded still reads "Stopped".
- The file viewer and the Schedules screen name a worker by its label, as "Notes API · kiro", not by its agent alone. A run's worker that the page no longer knows keeps the agent the run recorded.

### Fixed

- The Dashboard no longer shows a task that is in your branch as "Not in your branch". After a review, a worker's empty worktree could be half removed on Windows (the reviewer was still in the folder), and git then answered for the whole project when asked about that folder. A worktree is now removed once its reviewer has ended, a removal git has already done is finished off, and the Dashboard only asks about a folder that is really its own worktree.
- `.tacet/local` ignores itself with its own `.gitignore`, so Tacet's local state no longer shows in `git status` or gets picked up by a broad `git add` in a project that never ran `tacet init`.
- A worker never needs your permission to use Tacet's own tools (`report`, `ask`, `lesson`, `artifact`). Under `ask` its report used to wait on a card.
- The Dashboard's "Checks failing" item goes away once you stop that worker or its work is merged.
- Stopping an idle worker yourself tells the conductor and puts a line in the chat, as stopping a running one does. The conductor used to go on describing that work as open.
- A worker whose last report is blocked reads "Blocked", not "Reported", in the web GUI and the terminal's worker list.
- The worker panel's Stop worker and Stop now ask first, as every other Stop does.
- The "gateway is not running" banner no longer says the page reconnects by itself. A restarted gateway needs a new sign-in link, and both the banner and the "Not signed in" screen now say so and how to get one.
- The terminal UI names a worker by its label in cards and event lines, and tells you when a `/command` is not one instead of sending it to the conductor.
- A stuck worker's Stop on the Dashboard's "Needs you" list asks first ("Stop?"), as every other Stop does, rather than stopping at once.
- A message that rules an agent out ("not kiro, please", "anything but kiro", "use codex, never kiro") no longer counts as naming it, so the "Choose an agent" card is not skipped for the agent you refused. Double negation ("don't avoid kiro") is not understood and gets the card.
- Codex as the conductor can call Tacet's tools. It sends its permission request for an MCP call with no title and as an `execute` request, which Tacet refused, so even read-only tools were cancelled. Tacet now remembers the title of each of the conductor's tool calls for the turn and fills in a missing one; a request whose title names a tool on the conductor's own server or an MCP server it was given is allowed whatever its kind, and a shell command is refused as before. Confirmed with a stand-in agent, not yet with a live Codex conductor.
- The conductor no longer restarts work you stopped. When you press Stop, the report it receives says on its own line that you stopped the worker yourself and that it should not restart it, replace it or hand its work on unless you ask. Each worker records who stopped it (`stoppedBy`: `human`, `conductor` or `tacet`).
- The conductor can no longer merge work over a review that asked for changes. In the default `optional` review mode, `task_merge` raises a card, "Merge worker `<id>`'s changes although the review asked for changes?", with **Merge anyway** and **Not now** (focus on **Not now**), and nothing merges until you answer. `required` and `off` behave as before.
- The "Choose an agent" card no longer appears when your message already named one agent. If the conductor starts a worker without a `profile` and your latest message names exactly one usable agent as a whole word, the worker starts on it. The conductor's own `profile` still wins, and a message naming two agents, or none, still gets the card.
- `tacet doctor --prompt [agent...]` sends each agent one small prompt and reports whether an answer came back and how long it took, or the error it failed with, and exits non-zero when one does not answer. Plain `tacet doctor` sends no prompt and now says so, because an agent that starts can still fail every turn. A conductor or worker login failure now names the agent, includes the agent's own error, and says to check it with `tacet doctor --prompt <agent>`.
- The page no longer reconnects forever when the gateway stops or its sign-in is gone. It asks the gateway once the stream fails: a refused sign-in goes to the signed-out screen, and no answer shows a banner that the gateway is not running, with worker states dimmed and marked last known. It keeps asking with a gentle backoff and recovers by itself. The signed-out screen also says that `tacet open` and `tacet serve` give a sign-in link.
- Removing a rule asks "Really remove?" first, as removing a schedule does.
- A mistyped slash command such as `/frobnicate` is no longer sent to the conductor as chat; the message box says "Unknown command". Text like `/src/app.ts is broken` is still sent.
- Decision cards (and schedule runs and dashboard items) draw Markdown in their text instead of showing `**name**`.
- A phone mockup in a narrow chat card is fitted to the card's width and scrolls inside its frame, instead of shrinking the whole screen to about a third of its size.
- On a phone, the navigation strip fades at the edge that has more to scroll to, and scrolls the current screen's tab into view.
- A stopped worker's own status reads "Stopped" rather than "Closed". The Dashboard's lane keeps the name Closed.
- The dropdown arrow image was blocked by the content security policy, so selects showed no arrow.
- `tacet help` now lists `--worker auto`.
- A worker that brought the task's merged work into its own branch was shown other workers' files as its changes: in its file list, in the viewer's Changes tab (which then had nothing recorded), in overlap detection and to its reviewer, who reported them as a file ownership violation. What a worker changed is now measured from the newest integration commit it has, and the reviewer is told the same commit.
- A review that asked for changes kept its item in Needs you after the worker was merged. It now leaves with the merge.
- "Checks failed on worker X's branch:" ended in nothing when the checks passed but an acceptance condition was not met. It now names the unmet conditions, in the web GUI, the terminal and Needs you.
- An agent that started but failed straight afterwards was never closed, so a failing conductor left one agent process running on every retry.

## 0.0.1

Not published. The first working version: a conductor chat over ACP agents, parallel workers in their own worktrees, standing rules, question cards, trust modes, checks, reviews, schedules, MCP servers, a terminal UI and a web GUI.
