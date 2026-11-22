# Tacet

**One chat that runs your coding agents in parallel.**

Tacet is a conductor layer over coding agents such as Kiro, Claude Code and Codex. You talk to one conductor. It hands work to worker agents, each in its own git worktree, and reports back. Your chat stays free while they work, and you are interrupted only when a decision is yours to make.

The name is the musical marking for "stays silent".

```
┌─ Tacet · conductor kiro · workers kiro ─────────────────┐┌─ Workers ───────────────┐
│ you: Start on PROJ-142 and look into BUG-77             ││ running  PROJ-142 kiro  │
│ worker 4044be57 started on PROJ-142 (kiro)              ││ waiting  BUG-77   kiro  │
│ worker 9c1d22aa started on BUG-77 (kiro)                ││                         │
│ conductor: Started both. I'll report as they finish.    ││                         │
└─────────────────────────────────────────────────────────┘└─────────────────────────┘
╭─────────────────────────────────────────────────────────────────────────────────────╮
│ Worker 9c1d22aa on BUG-77 asks (acceptance criteria)                                │
│ Should an expired session redirect to login or show a banner?                       │
│ 1. Redirect   2. Banner                       press a number or type /a <answer>    │
╰─────────────────────────────────────────────────────────────────────────────────────╯
 > _                                              conductor idle · 1 running · 1 card
```

## Status

Early and moving fast. It works end to end with **Kiro CLI and Claude Code on Windows**, which are the only agents and platform it has been run on so far. Everything else below is marked as untested where that is the case. It is not published to npm yet; it installs from a clone.

## What it does

- **Parallel work from one chat.** Ask for several things; each becomes a worker in its own git worktree and branch.
- **Standing rules.** Say "from now on, only use Angular Material for UI" once. After you confirm it, Tacet adds it to the brief of every matching worker. Rules can also route work to a particular agent or model.
- **Questions reach you as cards.** A worker that needs a decision asks instead of guessing. Questions about acceptance criteria, scope, destructive actions and spending always come to you; others the conductor may answer.
- **A trust policy answers permission prompts.** Routine tool approvals never reach you. A blocklist (force-push, `npm publish` and similar) is refused in every mode.
- **Several agents on one task.** A shared contract goes into each worker's brief, and finished work merges into a per-task integration branch. Conflicts are reported, never forced.
- **Survives restarts.** State is kept in a local SQLite file. Stop Tacet mid-task and it picks the work up again on the next start.
- **Two front ends, one gateway.** A terminal UI and a web GUI show the same state and can be open together.
- **Your existing workflows run unchanged.** A worker is a normal agent session in your repo, so it loads that agent's own subagents, skills and steering files. Ask the conductor to run one of your slash commands and the worker is started on it. When the workflow asks you something, the question arrives as a card and your answer goes straight back to it.

## Requirements

- Node.js 22.13 or later
- git
- At least one supported coding agent, installed and logged in (see [Agents](#agents))

## Getting started

Tacet is not on npm yet, so it is installed from a clone. Build the package and install it:

```bash
git clone https://github.com/kirex0/Tacet.git
cd Tacet
npm install
npm pack
npm install -g ./tacet-0.0.1.tgz
```

That puts the `tacet` command on your PATH. The installed copy is self-contained: you can delete the clone afterwards.

To work on Tacet itself, link the clone instead of installing it. A linked clone runs the TypeScript source directly, so changes take effect without a build:

```bash
npm run build:gui
npm link
```

Then, in the project you want to work on:

```bash
tacet doctor     # checks each agent starts and can open a session; sends no prompts
tacet init       # writes .tacet/config.json; asks which agent to use if several are ready
tacet            # opens the terminal UI
```

In the terminal UI, type a message and press Enter. Type `/ui` to open the web GUI in your browser.

The project should be a git repository with at least one commit. Without one, workers share your working folder instead of getting their own worktrees, and Tacet says so.

## Commands

| Command | What it does |
| --- | --- |
| `tacet` | Terminal UI. The web GUI is available through `/ui`. |
| `tacet serve` | Gateway and web GUI with no terminal UI. Prints a one-time sign-in link. |
| `tacet start` | The same, left running in the background. Workers keep going after you close the terminal. |
| `tacet stop` | Stops the background gateway. Workers are suspended, not lost. |
| `tacet open` | Opens the web GUI of the gateway running for this project, signed in. |
| `tacet init` | Detects agents and writes `.tacet/config.json`. `--force` overwrites. |
| `tacet doctor` | Checks every agent profile: installed, starts, opens a session. |
| `tacet status` | Shows whether a gateway is running, and the open workers and cards, without starting anything. |

One gateway runs per project. If one is already running, `tacet` and `tacet serve` say so and point you to `tacet open`. A background gateway writes its log to `.tacet/local/gateway.log`.

Flags, which override the config file:

| Flag | Meaning |
| --- | --- |
| `--conductor <profile>` | Agent the conductor runs on |
| `--worker <profile\|ask>` | Default agent for workers; `ask` puts the choice on a card |
| `--trust <ask\|standard\|trust>` | How permission prompts are answered |
| `--conductor-model <name>` | Model the conductor runs on; not written to the config file |
| `--cwd <dir>` | Project to work on (default: current folder) |
| `--port <n>` | Port for the API and GUI (default 4747) |
| `--memory` | Keep nothing on disk |

In the terminal UI:

| Input | Effect |
| --- | --- |
| a number, on an empty line | Picks that option on the card shown |
| `/a <text>` | Answers the card in your own words |
| `/ui` | Opens the web GUI, signed in |
| `/clear` | Starts a new conversation with the conductor. Workers, cards, rules and the ledger are kept. |
| `/model` | Shows the conductor's model |
| `/model conductor <name>` | Changes the conductor's model. `default` goes back to the agent's own default. |
| `/schedules` | Lists schedules: when they run, when each is next due, how its last run went |
| `/schedules <name>` | The last 5 runs of one schedule, with the start of what the conductor said |
| `/schedules run <name>`, `pause <name>`, `resume <name>` | Runs it now, or pauses or resumes its timer |
| Ctrl+C | Quits. Workers are suspended, not lost. |

## How it works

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
- Each **worker** is another agent session with two tools: `report` and `ask`.
- Agents are driven through the [Agent Client Protocol](https://agentclientprotocol.com), so any ACP agent can be a conductor or a worker.

Rules are applied by the gateway, not left to the conductor's memory: when a worker starts, matching rules are written into its brief.

## Agents

Profiles are built in for these agents. Add your own in the config file.

| Profile | Started with | State |
| --- | --- | --- |
| `kiro` | `kiro-cli acp` | Works. Used for all end-to-end testing. |
| `claude-code` | bundled `claude-agent-acp` adapter | Handshake works; not run with a logged-in account. |
| `codex` | `codex-acp` (`npm i -g @agentclientprotocol/codex-acp`) | Untested |
| `opencode` | `opencode acp` | Untested |
| `goose` | `goose acp` | Untested |
| `gemini` | `gemini --acp` | Untested |

`tacet doctor` tells you which of these are ready on your machine and what the others need.

## Configuration

`tacet init` writes `.tacet/config.json`. Every field is optional.

```json
{
  "conductor": "kiro",
  "worker": "kiro",
  "trust": "standard",
  "conductorModel": "sonnet",
  "modelAliases": { "fast": "haiku", "best": "claude-fable-5-2" },
  "maxWorkers": 8,
  "budget": { "maxTurnsPerDay": 200, "maxTurnsPerTask": 30 },
  "profiles": [
    { "name": "my-agent", "agent": "my-agent", "command": "my-agent", "args": ["acp"], "tags": ["backend"] }
  ]
}
```

| Path | Contents | Commit it? |
| --- | --- | --- |
| `.tacet/config.json` | Settings and custom agent profiles | Yes, to share with a team |
| `.tacet/rules.json` | Standing rules | Yes |
| `.tacet/local/` | SQLite database and worker worktrees | No. `tacet init` adds it to `.gitignore`. |

`conductorModel` chooses the conductor's model, `review.model` (see Independent review) the one reviewers use, and `modelAliases` gives your own names to models. All are optional; without them each agent uses its own default. There is no default model for workers, on purpose (see below).

### Models

Each agent has its own names for its models. Claude Code, for example, offers `default`, `opus`, `claude-fable-5-2`, `sonnet`, `haiku` and many more. You do not need the exact id: name a model loosely and Tacet picks the one the agent offers. An exact id wins; otherwise the first model, in the agent's own order, that has your word as a whole part of its id (`fable` gives `claude-fable-5-2`; `son` matches nothing). A name in `modelAliases` is looked up first. If nothing matches, the request fails and Tacet lists what the agent offers.

Say it in chat: "write the doc with fable, then review it with sonnet". The conductor starts one worker on one model, then a review on the other. Ask "which models are available?" to see what the agent offers. A worker's model is fixed when it starts.

**Your agent's own configuration is the base, and Tacet only goes over it where you said so.** A worker runs on whatever your agent and your workflows are already set up to use, exactly as when you use the agent directly. Tacet selects a model for a worker in three cases only, first that applies wins:

1. You named one for that piece of work in chat.
2. A routing rule you confirmed names one for work of that kind ("implementation work uses fable").
3. It is a reviewer and `review.model` is set.

There is no blanket model for all workers. If you want one, set it in the agent itself, or write a routing rule with scope `all`, which is then visible on the Rules screen. The conductor uses `conductorModel`.

A model Tacet does select is the session's model. Tested on Claude Code: a skill or subagent that pins its own model keeps it whatever the session runs on, and only parts that inherit the session's model follow it. Kiro's ACP mode offered no choice of model when tested, so Tacet cannot select one there.

While Tacet runs, `PUT /v1/models` with `{ "conductorModel": "sonnet" }` changes the conductor's model (`null` goes back to the agent's default) and writes the change to `.tacet/config.json`. `GET /v1/models` shows the current settings and what each agent offers. A new conductor model applies after its current turn and the conversation is kept.

The web GUI's Settings screen has a Models group with a select for the conductor's model, listing what its agent offers. In the terminal UI, use `/model`.

### Checks: verifying "done"

When a worker reports that it is done, Tacet runs your project's checks on that worker's branch before anyone is told. The result comes from the commands' exit codes, not from the worker's account.

- **Passed:** the report is delivered, with a line saying which checks passed.
- **Failed:** the failing output is sent back to the worker to fix, once. If it still fails, the conductor is told the work is not done, with the output.
- **Not checked:** the report says so and why, for example because the worker changed no files.

Work whose checks fail cannot be merged into the task's integration branch.

Checks are listed in `.tacet/config.json`. If you list none, Tacet uses the `typecheck`, `lint` and `test` scripts it finds in `package.json`. An empty list turns checking off.

```json
{
  "checks": [
    { "name": "typecheck", "command": "npm run typecheck" },
    { "name": "test", "command": "npm test" }
  ],
  "checkTimeoutSeconds": 600,
  "maxFixRounds": 1
}
```

Check runs are done one at a time across workers, since test suites often share ports and caches.

### Pull requests

When a task's work is merged into its integration branch, the conductor can open a pull request for it, and Tacet then follows the pull request to the end.

- **Opening is your call.** The conductor proposes a title and description; you get a card and nothing is pushed until you agree. You can open it as a draft.
- **Failing checks come back.** Tacet reads the pull request once a minute. When a check fails, the conductor is told which one, with the end of its log, and sends a worker to fix it. The fix is merged and pushed to the same pull request.
- **Review comments come back.** New comments and reviews are passed to the conductor as information. Changes within the task are made and pushed; anything that changes what the task is goes to you.
- **You are told when it is ready,** when all checks pass, and when it is merged or closed.

This uses the GitHub CLI, `gh`, which you sign in to yourself; Tacet holds no token. Install it from https://cli.github.com and run `gh auth login`.

```json
{ "pullRequests": { "remote": "origin", "base": "main", "pollSeconds": 60 } }
```

### Overlapping work

When several workers run in parallel, Tacet watches which files each one changes. If two workers change the same file before either is merged, the conductor is told at once, while it is still cheap to sort out: merge one and bring the other up to date, or tell one to leave the file to the other. Both workers show the shared files in their panel.

Running workers are compared once a minute and at the end of every turn. Work that is already merged into the task's integration branch is not counted.

### Independent review

Checks show that work runs. A review asks whether it is right. The conductor can have a second agent review a worker's finished changes before they are merged.

- The reviewer starts with none of the first worker's conversation. It is told what the work was meant to do, reads the changes cold, and looks for what is wrong.
- Its report begins with a verdict, `approve` or `request changes`, followed by findings with file and line.
- On `request changes` the conductor sends the findings back to the original worker and has the result reviewed again.
- A review is of the changes as they were. If the worker changes them afterwards, the review no longer counts.
- A reviewer does not change files, and it closes itself once its verdict is in.

```json
{ "review": { "mode": "required", "agent": "codex", "model": "sonnet" } }
```

`mode` is `optional` (the default: the conductor decides when work needs a review), `required` (nothing is merged without an approving review) or `off`. `agent` names the profile that reviews; without it the reviewer is the same agent as the worker. `model` is the model reviewers run on; without it they run on the agent's own default. A routing rule for `phase:review` also works, for example "reviews go to Codex".

### Stuck workers

Tacet watches every running worker, so one that is going nowhere does not burn turns unnoticed.

- **Repeating itself:** after the same tool call six times in a row, with the same arguments, the worker is interrupted and told to try something else. If it does it again, you get a card.
- **Silent:** after 15 minutes with no output, you get a card that says what it last started.
- **One very long turn:** after 60 minutes in a single turn, you get a card.

The card offers three answers: keep waiting, interrupt it and ask where it is, or stop it and get a summary. You can also type a message, which interrupts the worker and is put to it straight away. A worker that is waiting on you is never counted as silent.

```json
{ "watch": { "repeatLimit": 6, "silentMinutes": 15, "maxTurnMinutes": 60 } }
```

Set a limit to 0 to turn that test off.

### Running your own workflows

Tell the conductor which workflow to use, for example "run /review on the payments change". It starts a worker on that command, with your request as its arguments. Ask "which workflows are available?" to see what your agent offers.

- A question the workflow asks through the agent's own prompt (Claude Code's question prompt, for example) becomes a card. The worker waits for your answer.
- A workflow that stops without finishing is shown as waiting. Its last message is on a card: type a reply to continue, or mark it as finished.
- These questions never go to the conductor. A workflow's questions are yours to answer.

To start every worker of a profile on a workflow, give the profile an `entry`:

```json
{ "name": "sdlc", "agent": "claude-code", "command": "node", "args": ["..."], "entry": "/ai-sdlc" }
```

### Notifications

When a card has waited a minute with no answer, you are probably not at your desk. Tacet can post a message to a webhook so you find out: a Slack or Discord incoming webhook, an [ntfy](https://ntfy.sh) topic for a phone notification, or any address that takes JSON.

```json
{ "notify": { "url": "https://ntfy.sh/your-topic", "afterSeconds": 60 } }
```

A webhook address is usually a secret, and the config file may be committed. You can leave `url` out and set the `TACET_NOTIFY_URL` environment variable instead.

The message carries the project name and the card's title. Set `"includeBody": true` to include the card's text too; it is off by default because a card can quote code or a command. Nothing is sent if you answer within the delay.

Notifications only tell you. To answer, you go back to Tacet: the gateway listens on this machine only, so cards cannot be answered from a phone yet.

### Schedules

Ask the conductor to do something regularly and it sets up a schedule: "every weekday at 9, check the open pull requests and tell me what needs me", "every two hours, run the dependency audit and fix what is safe to fix". You confirm each schedule on a card.

A schedule is a prompt sent to the conductor on a timer, either every so often (`30m`, `2h`, `1d`; five minutes at least) or at a time of day, optionally on certain days. When it comes due the conductor does the work as if you had just asked. Anything that publishes, spends or deletes still comes to you on a card.

Every time a schedule fires, Tacet keeps a record of the run: what the conductor was sent, what it said, which workers it started and what they reported, and whether the run is still going, waiting on one of your cards, done or failed. Workers started for a scheduled prompt, and the conductor's replies to their reports, are counted as part of the same run. The last 30 runs of each schedule are kept, and removing a schedule removes its runs. You can ask the conductor what a schedule did ("what did the morning check find?") and it answers from the record.

You can run a schedule now, whether or not it is due, pause it, and resume it. A paused schedule does not fire on its timer; resuming it does not make up the runs it missed. The same controls, and the run history, are available over the HTTP API:

| Route | What it does |
| --- | --- |
| `GET /v1/schedules` | Every schedule, with when it runs, when it is next due, whether it is paused and how its last run went |
| `GET /v1/schedules/<name>/runs` | A schedule's runs, newest first |
| `POST /v1/schedules/<name>/run` | Run it now |
| `POST /v1/schedules/<name>/pause`, `.../resume` | Pause or resume it |
| `DELETE /v1/schedules/<name>` | Remove it and its runs |

Names are URL-encoded. There is no route to create a schedule: the conductor proposes one in chat and you confirm it on a card.

The web GUI's Schedules screen shows each schedule with its next run and last result, buttons to run, pause and remove it, and its run history; a worker in a run opens like any other. The navigation count is the runs that finished since you last opened the screen. In the terminal UI, use `/schedules`.

Schedules run only while Tacet is running, so they go with `tacet start`. A time of day that passes while Tacet is stopped runs once when it next starts that day. Schedules are stored in `.tacet/schedules.json`; their run records are kept with Tacet's other state.

### Lessons

Workers find things out about a project that are written down nowhere: the tests need a build first, the API client is generated and must not be edited by hand. Normally the next worker finds it out all over again.

A worker can record such a fact as a lesson. You get a card for each one, and can keep it, drop it, or keep it in your own words. Kept lessons are given to every later worker, as notes rather than orders. They are stored with your standing rules in `.tacet/rules.json`, so a team can commit and share them, and they are listed and removed on the Rules screen. One worker can propose at most three.

You can also tell the conductor directly: "remember that the integration tests need Docker running".

### Trust modes

| Mode | Reads | Other tool calls |
| --- | --- | --- |
| `ask` | Allowed | A card for each |
| `standard` (default) | Allowed | Allowed once, never as a standing grant |
| `trust` | Allowed | Allowed, including standing grants |

### Rule scopes

`all`, `tag:<name>`, `agent:<name>` or `phase:<name>`. The conductor tags each worker when it starts one. Manage rules by asking the conductor, or on the Rules screen of the web GUI.

## Limitations

- **Worktrees are not a sandbox.** They stop workers overwriting each other. They do not stop an agent running any command it is allowed to.
- **Budgets count turns, not money.** Cost is shown per worker only when the agent reports it.
- **The event log is never trimmed.**
- **Cards cannot be answered remotely.** Notifications tell you one is waiting; answering needs the machine Tacet runs on.
- **Local and single-user only.** The auth, storage and runner layers are pluggable interfaces, but only the local implementations exist.
- **macOS and Linux are untested.**
- The web GUI's settings screen is read-only, and it shows the conductor's Markdown as plain text.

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
  git/              worktrees and integration-branch merges
  commands/         init, doctor, and the background gateway
  tui/              terminal UI (Ink)
gui/                web GUI (React, Vite)
test/               tests by milestone
```

## Security notes

- The gateway listens on loopback only.
- The API needs a session cookie from a one-time sign-in link, or a bearer token. Requests from other origins, or with a non-loopback `Host` header, are refused.
- Each agent session gets its own token for calling back into the gateway. A worker's token cannot use conductor tools.
- A new rule always needs your confirmation, so text in a ticket or a worker's report cannot install a standing instruction.

## Licence

[MIT](LICENSE)
