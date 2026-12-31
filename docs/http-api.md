# HTTP API

The gateway serves one API, and both front ends use nothing else: anything the terminal UI or the web GUI does, a script can do. This page lists every route.

Tacet is pre-1.0. A minor version may change the API or the event contract.

## Address and sign-in

The gateway listens on `http://127.0.0.1:4747` by default (`--port`, `TACET_PORT`, or `port` in the config file). It is up while `tacet`, `tacet serve` or `tacet start` is running.

Every `/v1` route needs one of:

- **The session cookie**, set by opening a one-time sign-in link. `tacet serve` prints one, and `tacet open` and `/ui` make a fresh one and open it.
- **A bearer token**: `Authorization: Bearer <token>`. For a script on the same machine, the token of the running gateway is in `.tacet/local/gateway.json`, a file only your account can read.

Requests whose `Host` header is not `127.0.0.1`, `localhost` or `[::1]`, and requests with an `Origin` other than the gateway's own, are refused with 403.

```bash
TOKEN=$(node -p "require('./.tacet/local/gateway.json').token")
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:4747/v1/state
```

## Responses

A JSON route answers `{ "ok": true, "result": ... }`. A failure answers `{ "ok": false, "error": "<what was wrong>" }` with a status of 400 (a bad request), 401 (not signed in), 403 (refused) or 404 (no such thing).

## State and events

| Route | What it does |
| --- | --- |
| `GET /v1/state` | The gateway's settings and standing state: project, trust mode, agent profiles, models, checks, budget, rules, schedules, pull requests, MCP servers and appearance |
| `GET /v1/events` | The event stream, as server-sent events |

Workers, cards and the conversation are not in `GET /v1/state`: a front end builds them from the event stream. `GET /v1/events` replays history and then stays open. Each event has an `id`, its sequence number; reconnect with a `Last-Event-ID` header, or `?after=<n>`, to get only what came later. After the history the stream sends a named `ready` event, so a client can tell replay from live. A named `appearance` event carries the theme settings whenever they change. A comment line is sent every 25 seconds to keep the connection open.

Events are JSON objects with a `type`, such as `chat.message`, `worker.started`, `worker.report`, `worker.checks`, `card.raised`, `card.resolved`, `rule.changed`, `schedule.ran` and `pr.changed`. Each also has `seq` and `at`, the time it happened. The full list is the `GatewayEventBody` type in `src/core/types.ts`.

## Conversation

| Route | Body | What it does |
| --- | --- | --- |
| `POST /v1/chat/messages` | `{ "text" }` | Sends a message to the conductor |
| `POST /v1/chat/interrupt` | | Interrupts the conductor's current turn |
| `POST /v1/chat/clear` | | Starts a new conversation. Workers, cards, rules and the ledger are kept. |
| `POST /v1/cards/<id>/answer` | `{ "optionId" }` or `{ "text" }` | Answers a card with one of its options, or in your own words |

## Workers and files

| Route | Body | What it does |
| --- | --- | --- |
| `GET /v1/workers/<id>` | | One worker: its record (state, task, agent, branch, last report, checks, review), the end of its output and its last ten tool calls |
| `POST /v1/workers/<id>/messages` | `{ "text" }` | Sends the worker a message from you |
| `POST /v1/workers/<id>/stop` | `{ "now": true }` to skip the summary | Stops the worker. Answers at once; the summary can take a minute. |
| `GET /v1/workers/<id>/files` | | The files the worker produced, and whether the list was cut at 300 |
| `GET /v1/workers/<id>/files/<fileId>` | | The file's bytes. `?download=1` sends it as a download; `?preview=1` serves an HTML file as a sandboxed page. |
| `GET /v1/workers/<id>/files/<fileId>/diff` | | The diff of a changed text file |

A file is found by its id in the worker's own list, never by a path. Inline text is cut at 2 MB, with an `x-tacet-truncated: 1` header; a download is the whole file. Audio and video accept `Range` requests. See [Files and artifacts](workers.md#files-and-artifacts).

There is no route that starts a worker. Workers are started by the conductor: send it a message.

A worker may have a `kind` (`frontend`, `backend`, `tests`, `docs`, `bugfix` or `refactor`) and, when Tacet or the conductor chose its agent in `auto` mode, a `choice`: `why` (`lead`, `retry`, `pick` or `learning`) and `text`, the sentence shown in the chat. An option on an `agent_choice` card may have a `detail`, the agent's record in a line, and `lead: true` on the one that is clearly best. See [Choosing by track record](agents-and-models.md#choosing-by-track-record).

## Dashboard

| Route | What it does |
| --- | --- |
| `GET /v1/tasks` | Every task with the goal, phase and next step the conductor recorded, its workers by how they ended, its pull request, whether its work landed (`landing`: `landed`, `unlanded` or `nothing`), whether it can be landed now and in which branch (`canLand`, and `landBranch` when `canLand` is true), its outcome (active, landed, quiet and so on) and last activity. `?since=<date>` keeps tasks active since then; `?archived=1` includes archived tasks; `?quietDays=<n>` sets how many days of silence make a task quiet (default 7). |
| `POST /v1/tasks/<task>/archive`, `.../unarchive` | Hides a task from the list, or brings it back. Answers `{ "archived" }`; 404 if there is no such task. |
| `POST /v1/tasks/<task>/land` | Asks to merge the task's integration branch into the branch checked out in the project folder. It only asks: it raises a card of kind `land` and merges nothing until the card is answered with `POST /v1/cards/<id>/answer`. Answers `{ "pending_card": "<id>" }`, with the open card's id if there already is one; or `{ "checking": true }` when the project's checks are being run on the integration branch first, and the card appears (`card.raised`) when they finish. 404 if there is no such task. 409 with the reason in `error` when it cannot be done: the folder is not on a branch, is in the middle of a merge, rebase, cherry-pick, revert or bisect, has uncommitted changes to tracked files, the task has no integration branch, is already in the branch, or still has an open worker with unmerged changes. See [Landing a task in your branch](workers.md#landing-a-task-in-your-branch). |
| `GET /v1/attention` | What needs you: failed or stuck workers, open cards, pull requests with failing checks or ready to merge, schedule runs that failed or are waiting, MCP servers that are unavailable, 80 % or more of the day's turn budget used, quiet tasks |
| `POST /v1/attention/<id>/dismiss` | Dismisses one item. Answers `{ "dismissed": true }`; 404 if nothing that needs you has that id. |
| `GET /v1/artifacts` | The files workers declared as artifacts, newest first. `?limit=<n>` (default 50, at most 200); `?before=<date>` pages back. |
| `GET /v1/dashboard/outcomes` | How ended workers turned out, one row per agent and model, largest first. Each row has counts (`workers`, `checked`, `passedFirst`, `sentBack`, `reviewed`, `approvedFirst`, `failed`), `medianPeakContext` when any worker reported one, `cost` per currency, and `small` when fewer than five workers are behind it. Reviewers and open workers are left out. A task in `GET /v1/tasks` has a `measure` (`briefChars`, `peakContext`, `sentBack`) when any of its workers was measured. |
| `GET /v1/metrics` | Workers open, waiting and stuck; open cards; turns today against the daily limit; cost today per currency; open pull requests; quiet tasks |

Task ids and item ids are URL-encoded. Cards are not dismissable: dismissing a `card:` id is a 400, because a card is answered (`POST /v1/cards/<id>/answer`). `limit` and `quietDays` must be positive whole numbers and `since` and `before` must be dates, or the answer is a 400 naming the parameter. A date can be in any form JavaScript reads, such as `2026-11-25` or an ISO time. Days are UTC. Cost counts workers only, and currencies are never added together.

Two events are new: `task.archived` (`task`, `archived`, `actor`) and `attention.dismissed` (`id`, `actor`).

Landing has a card and two events. The card has `kind: "land"`, the task in `taskId`, and the options `merge` ("Merge into master", or "Merge anyway" when the project's checks fail on the integration branch) and `no` ("Not now"). When the checks fail the card also has `defaultOption: "no"`, the option to focus first; a client may ignore it, and it never answers for you. `task.landed` (`task`, `branch`, `sha`) is emitted once the merge commit exists. `task.land_failed` (`task`, `branch` when known, `reason`, `files`, `restored`) is emitted when you agreed and it did not happen: `reason` is a sentence for the chat, `files` the conflicting or blocking files, and `restored` is false only if git could not put the folder back as it was.

## Rules

| Route | Body | What it does |
| --- | --- | --- |
| `POST /v1/rules` | `{ "text", "when", "title", "doc", "kind", "agent", "model" }` | Adds a rule. `when` is an object with the optional lists `roles`, `tags`, `phases`, `agents`, `paths` and `commands`; leave it out for every worker and reviewer. An older `scope` string (`all`, `tag:<name>`, `agent:<name>`, `phase:<name>`) is still read when there is no `when`. `title` is optional text. `doc` is optional: a file in the project, as a relative path, read as the rule's full text. `kind` is `instruction` (default) or `routing`; `agent` and `model` are for routing rules. A bad field is a 400 that names it, such as `when.tags`. See [Rules and lessons](rules-and-lessons.md#when-a-rule-applies). |
| `PUT /v1/rules/<id>` | `{ "text", "when", "title", "doc", "kind", "agent", "model" }` | Edits a rule in place, with the same body and checks as `POST`. The rule keeps its id, creation time and place in the list, and the updated rule comes back. A field left out is cleared. A company rule is refused with 403, an unknown id with 404. |
| `DELETE /v1/rules/<id>` | | Removes a rule or a lesson |

Rules are read from `GET /v1/state`. A rule added here is active at once, because the request comes from you; a rule the conductor proposes still goes to a card. See [Rules and lessons](rules-and-lessons.md).

## Models and workflows

| Route | Body | What it does |
| --- | --- | --- |
| `GET /v1/models` | | The current model settings and what each agent in use offers, with the agent's own name for each model |
| `GET /v1/models?profile=<name>` | | What one agent profile offers |
| `PUT /v1/models` | `{ "conductorModel" }` | Changes the conductor's model and writes it to `.tacet/config.json`. `null` goes back to the agent's default. |
| `GET /v1/commands` | | The workflows the worker agents offer. The first call can take a few seconds; the answer is then cached for five minutes. |

See [Models](agents-and-models.md#models) and [Running your own workflows](automation.md#running-your-own-workflows).

## Schedules

| Route | What it does |
| --- | --- |
| `GET /v1/schedules` | Every schedule, with when it runs, when it is next due, whether it is paused and how its last run went |
| `GET /v1/schedules/<name>/runs` | A schedule's runs, newest first |
| `POST /v1/schedules/<name>/run` | Runs it now |
| `POST /v1/schedules/<name>/pause`, `.../resume` | Pauses or resumes it |
| `DELETE /v1/schedules/<name>` | Removes it and its runs |

Names are URL-encoded. There is no route to create a schedule: the conductor proposes one in chat and you confirm it on a card. See [Schedules](automation.md#schedules).

## Appearance

| Route | Body | What it does |
| --- | --- | --- |
| `GET /v1/themes` | | Every theme, where it comes from, and any that failed to load |
| `GET /v1/appearance` | | The current theme, mode, motion and scene settings |
| `PUT /v1/appearance` | any of `theme`, `mode`, `motion`, `scene`, `idleMinutes`, `paintBackground`, `accent` | Changes them, for every open front end |

See [Themes](themes.md).

## For other `tacet` commands

| Route | What it does |
| --- | --- |
| `POST /v1/login-link` | Makes a fresh one-time sign-in link. `tacet open` uses it. |
| `POST /v1/shutdown` | Asks the gateway to stop cleanly. `tacet stop` uses it. |
| `GET /auth/<code>` | Trades a sign-in link's code for the session cookie and redirects to the GUI. Works once. |

## Who did what, and hosted mode

- `GET /v1/meta` needs no sign-in and returns the API version and the mode (`local` or `hosted`).
- Events caused by an API request carry an `actor` (`{ "userId": "local" }` locally), and these event types record a request: `worker.message`, `worker.stop_requested` and `conductor.interrupt_requested`. A hosted gateway also records each sign-in as `session.started`.
- A hosted gateway adds `POST /v1/passes`, `POST /v1/session/end`, `GET <base>/healthz` and the `/auth/login` and `/auth/callback` routes. See [Hosted mode](hosted-mode.md).
