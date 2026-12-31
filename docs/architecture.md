# How Tacet works

```
   Terminal UI        Web GUI
        \               /
         \   HTTP API  /
        ┌───────────────┐
        │    Gateway    │   owns every session, the event log and all state
        └───────────────┘
         /      |       \        Agent Client Protocol over stdio
   Conductor  Worker   Worker    each an ordinary agent process
```

- The **gateway** is the only thing that holds state. Front ends send commands and render its event stream.
- The **conductor** is an ordinary agent session given a set of tools (start a worker, read one, message one, propose a rule, keep notes) through an MCP server the gateway injects.
- Each **worker** is another agent session with five tools: `report`, `ask`, `lesson`, `rule_read` and `artifact`.
- Agents are driven through the [Agent Client Protocol](https://agentclientprotocol.com), so any ACP agent can be a conductor or a worker.

Rules are applied by the gateway, not left to the conductor's memory: when a worker starts, matching rules are written into its brief, and a reviewer's brief has the rules that fit the work it reviews. The conductor's own rules are put in its first turn and at the head of any snapshot it is given, sent on a "[tacet]" line when they change, and a workflow's rules come with the note on a message that starts with it and in `worker_start`'s result. A headless conductor reads its standing rules from `tacet_status`. See [The conductor](rules-and-lessons.md#the-conductor).

## What the conductor can do

The conductor has no special powers of its own. Everything it does to workers goes through tools the gateway gives it, and the gateway checks every call.

| Tools | For |
| --- | --- |
| `worker_start`, `worker_list`, `worker_read`, `worker_send`, `worker_stop` | Starting workers and following them |
| `question_answer`, `question_escalate`, `card_raise`, `card_withdraw` | Answering a worker's question, passing it to you, asking you something itself, or taking back a card that no longer needs you |
| `rule_set`, `rule_list`, `rule_remove` | Standing rules. A new rule goes to a card. |
| `task_contract_set`, `task_merge`, `checks_run`, `review_start` | A task's shared contract, merging into its integration branch, running checks, starting a review |
| `task_land` | Merge a task's integration branch into the human's checked-out branch. Always a card, in every trust mode. |
| `pr_open`, `pr_update`, `pr_status` | Pull requests. Opening one goes to a card. |
| `schedule_set`, `schedule_list`, `schedule_runs`, `schedule_pause`, `schedule_resume`, `schedule_remove` | Schedules. A new schedule goes to a card. |
| `ledger_record`, `ledger_read` | Its own record of each task: goal, phase, next step, notes. This is what lets a task survive a restart or a long conversation. |
| `model_list`, `workflow_list`, `mcp_list` | What the agents offer, and which MCP servers exist |
| `chat_block` | A structured block in the conversation, such as a worker list or a plan |

A worker's tools are fewer: `report` (done, blocked or progress), `ask` (a question, with a category), `lesson` (a fact about the project worth keeping), `rule_read` (one standing rule in full, with the file it points to) and `artifact` (something it wants you to see).

Each agent session gets its own token for calling these tools, and a worker's token cannot call the conductor's.

## State and recovery

State is kept in a SQLite file, `.tacet/local/tacet.db`: the event log, workers, cards, the ledger, schedule runs and file lists. Rules and schedules are JSON files in `.tacet/` so they can be committed.

When Tacet stops, workers are suspended. On the next start the gateway resumes each agent session it can, and the work carries on. The front ends hold nothing: they replay the event log and then follow it live, which is why the terminal UI and the web GUI always agree and can be open together.

`--memory` swaps the SQLite file for memory. Storage, sign-in and the process runner are interfaces in `src/providers/`; only the local implementations exist.

## Conductor rollover

> The front ends do not show a rollover yet, and the context-window trigger has not been verified with a real agent.

A conductor's conversation only grows. When its session has taken 40 turns, or uses 70 percent of the agent's context window, and has been idle for 20 minutes, Tacet replaces it with a fresh session before the next message. Nothing is in flight then and the agent's prompt cache has expired anyway, so this costs nothing extra.

The new session is given the brief and a snapshot built from Tacet's own state: the ledger, the open workers with their last report, checks and review, the open cards and pull requests, and the last 8 messages. It is cut to about 12000 characters, oldest ledger tasks first. You see no break in the chat and nothing is cleared; the log records a `conductor.rollover` event.

The same snapshot is given when you type `/clear` (without the old messages) and when Tacet restarts and cannot resume the conductor's session. To tune or turn it off, set the numbers in `.tacet/config.json`; 0 turns a test off, and with `turns` and `contextPercent` both 0 it never happens:

```json
{ "conductorRollover": { "turns": 40, "idleMinutes": 20, "contextPercent": 70 } }
```

## Security

Tacet runs coding agents on your machine with your credentials. What it does about that:

- In local mode the gateway listens on loopback only. The API needs a session cookie from a one-time sign-in link, or a bearer token, and requests from other origins or with a non-loopback `Host` header are refused.
- Each agent session gets its own token for calling back into the gateway, on a loopback listener that a hosted gateway's public listener never serves. A worker's token cannot use conductor tools.
- A new rule always needs your confirmation, so text in a ticket or a worker's report cannot install a standing instruction.
- An MCP server declared in a project starts only after you approve it, and its secrets are never shown. See [MCP servers](mcp-servers.md#approving-a-projects-servers).
- A worker's files are served by an id from its own list, never by a path, and never as something the page can run.
- A [blocklist](configuration.md#trust-modes) of destructive and publishing commands is refused in every trust mode.
- Themes are data: a theme file cannot send escape codes or run anything.

To report a security problem, see `SECURITY.md` at the root of the repository. Do not open a public issue.

[Hosted mode](hosted-mode.md) adds a public listener with its own sign-in. What to know about it:

- It is off unless you name a server settings file. Nothing in `.tacet/config.json` can turn it on or loosen a check, and the terminal UI is always local.
- Anyone allowed on a hosted gateway can make agents run commands on its machine, with its logins and tokens. A shared gateway is for a team that trusts its members; people with their own credentials get a gateway each. Put it behind HTTPS.
- Hosted sessions and tokens cannot be ended early: they end at expiry, or for everyone when the session secret is changed. Agents run as the gateway's account and can read its session secret however it is supplied, so change the secret whenever you remove a person. Running agents under another account or in their own containers is not in this version.
- `policy.mcpSources` limits the MCP servers Tacet runs, not those an agent loads from its own configuration files.

The full notes are in [Hosted mode](hosted-mode.md#security-notes); read them before opening a gateway to anyone but yourself.

## Limitations

- **Worktrees are not a sandbox.** They stop workers overwriting each other. They do not stop an agent running any command it is allowed to.
- **Budgets count turns, not money.** Cost is shown only when the agent reports it: per worker, and as today's total for workers on the [Dashboard](dashboard.md#how-cost-is-counted).
- **The event log is never trimmed.**
- **Cards cannot be answered remotely in local mode.** Notifications tell you one is waiting; answering needs the machine Tacet runs on, or a [hosted](hosted-mode.md) gateway.
- **Hosted mode is server-side only.** [Hosted mode](hosted-mode.md) covers the listener, sign-in and the company layer. The web GUI under a path or inside another site is not built, storage is still local files, and workers still run on the gateway's machine. A hosted gateway has one shared chat and one set of workers for everyone signed in to it.
- **macOS and Linux are untested,** and so are the OpenCode and Goose profiles. Codex and Antigravity have only had short runs.
- **Not on npm.** Tacet installs from a clone.
- In the web GUI's Settings screen only Appearance can be changed; the rest is shown read-only and is changed in `.tacet/config.json`.
- The conductor's messages are rendered with paragraphs, lists, bold and inline code only; full Markdown is rendered in the files reader.
- MCP servers have limits of their own: see [MCP servers](mcp-servers.md#limits).

## Development

```bash
npm test             # all tests; no real agent needed
npm run typecheck    # gateway and GUI
npm run build:gui    # build the web GUI into dist/gui
npm run build        # the GUI and the compiled package, as `npm pack` produces it
npm run dev:gui      # GUI dev server, proxying to a gateway on port 4747
npm run chat -- "message" "next message"    # scripted conductor chat, no UI
npm run spike        # two mock workers through the gateway
```

In a clone the source runs through `tsx`. An installed package runs compiled JavaScript from `dist` and needs neither `tsx` nor TypeScript. A scripted mock agent in `test/fixtures` lets the whole gateway run without credentials: `tacet --conductor kiro --worker mock`.

```
src/
  gateway.ts        sessions, workers, conductor, cards, rules, recovery
  adapters/         AgentAdapter interface and the ACP implementation
  providers/        auth, storage (memory, SQLite) and runner interfaces
  server/           HTTP server, public API, sign-in
  mcp/              the MCP server injected into every agent session
  conductor/        briefs for the conductor and workers
  policy/           trust modes and the blocklist
  rules/            the standing-rule store and scope matching
  git/              worktrees, changes and integration-branch merges
  files/            the per-worker file list, kept copies and file kinds
  dashboard/        task outcomes, landing checks, what needs you and the cost ledger
  theme/            theme schema, loading, appearance and the scene engine
  core/             shared types, events and the slash-command list
  commands/         init, doctor, mcp, theme and the background gateway
  tui/              terminal UI (Ink)
gui/                web GUI (React, Vite)
themes/             built-in themes
test/               tests, with a scripted mock agent in test/fixtures
docs/               this documentation
```

A new test file must be added to the `test` script in `package.json`. `CONTRIBUTING.md` at the root of the repository says what a pull request needs.
