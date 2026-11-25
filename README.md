# Tacet

[![CI](https://github.com/kirex0/Tacet/actions/workflows/ci.yml/badge.svg)](https://github.com/kirex0/Tacet/actions/workflows/ci.yml) [![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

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

> **Status: early and moving fast.** Tacet works end to end with Kiro CLI and Claude Code on Windows, the only agents and platform it has been run on. It is not on npm yet; it installs from a clone.

## Features

- **Parallel work from one chat.** Ask for several things; each becomes a worker in its own git worktree and branch.
- **Questions reach you as cards.** A worker that needs a decision asks instead of guessing. Acceptance criteria, scope, destructive actions and spending always come to you.
- **"Done" is verified.** Your project's checks run on a worker's branch before its report is believed, and a second agent can review the changes cold.
- **Standing rules.** Say "from now on, only use Angular Material for UI" once, confirm it, and every matching worker is told. Rules can also route work to an agent or a model.
- **A trust policy answers permission prompts.** Routine tool approvals never reach you. A blocklist (force-push, `npm publish` and similar) is refused in every mode.
- **Pull requests followed to the end.** Failing checks and review comments come back to the conductor, and fixes are pushed to the same pull request.
- **Your workflows and tools, unchanged.** A worker is a normal agent session in your repo, so it loads that agent's own subagents, skills and slash commands. MCP servers are run once and offered to every agent.
- **Survives restarts.** State is kept in a local SQLite file. Stop Tacet mid-task and it picks the work up on the next start.
- **Two front ends, one gateway.** A terminal UI and a web GUI show the same state and can be open together.

## Requirements

- Node.js 22.13 or later
- git
- At least one [supported coding agent](docs/agents-and-models.md#agents), installed and logged in

## Install

```bash
git clone https://github.com/kirex0/Tacet.git
cd Tacet
npm install
npm pack
npm install -g ./tacet-0.0.1.tgz
```

That puts the `tacet` command on your PATH. The installed copy is self-contained: you can delete the clone afterwards.

## Quick start

In the project you want to work on, which should be a git repository with at least one commit:

```bash
tacet doctor     # checks each agent starts and can open a session; sends no prompts
tacet init       # writes .tacet/config.json; asks which agent to use if several are ready
tacet            # opens the terminal UI
```

Type a message and press Enter. Answer a card by pressing its number, type `/` to list the commands, and type `/ui` to open the web GUI. [Getting started](docs/getting-started.md) walks through a first task.

| Command | What it does |
| --- | --- |
| `tacet` | Terminal UI |
| `tacet serve` | Gateway and web GUI, no terminal UI |
| `tacet start`, `tacet stop` | The same in the background, so workers keep going after you close the terminal |
| `tacet open` | Opens the web GUI of the running gateway |
| `tacet status` | What is running, and the open workers and cards |
| `tacet doctor` | Checks every agent and MCP server |

Every command, flag and slash command is in [Commands](docs/cli.md).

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

The gateway is the only thing that holds state. The conductor and the workers are ordinary agent sessions, driven through the [Agent Client Protocol](https://agentclientprotocol.com) and given a small set of tools by the gateway. More in [How Tacet works](docs/architecture.md).

## Documentation

| | |
| --- | --- |
| [Getting started](docs/getting-started.md) | Install, first run, your first task |
| [Commands](docs/cli.md) | The `tacet` command, flags, and slash commands |
| [Workers](docs/workers.md) | Worktrees, cards, checks, review, pull requests, files and artifacts |
| [Agents and models](docs/agents-and-models.md) | Supported agents, your own profiles, how a model is chosen |
| [Rules and lessons](docs/rules-and-lessons.md) | Standing rules, routing, and what workers learn about your project |
| [Workflows, schedules and notifications](docs/automation.md) | Your agent's workflows, prompts on a timer, webhooks |
| [MCP servers](docs/mcp-servers.md) | Giving workers tools, and deciding what they may call |
| [Themes](docs/themes.md) | Choosing a look and writing your own |
| [Hosted mode](docs/hosted-mode.md) | One gateway for people signed in through your own login |
| [Configuration](docs/configuration.md) | Every setting, file and environment variable; trust modes |
| [HTTP API](docs/http-api.md) | Every route, and the event stream |
| [How Tacet works](docs/architecture.md) | Architecture, security, limitations |
| [Troubleshooting](docs/troubleshooting.md) | Common messages and what to do |

## Limitations

- **Worktrees are not a sandbox.** They stop workers overwriting each other, not an agent running a command it is allowed to.
- **Local unless you host it.** The gateway listens on loopback only, and cards cannot be answered from another machine. [Hosted mode](docs/hosted-mode.md) opens one gateway to people signed in through a login you already run; it is new and covers the server side only.
- **macOS, Linux and agents other than Kiro and Claude Code are untested.**

The full list is in [How Tacet works](docs/architecture.md#limitations), with the [security notes](docs/architecture.md#security).

## Development

```bash
npm install
npm run build:gui
npm link             # a `tacet` command that runs this clone's source; no build needed after changes

npm test             # all tests; no real agent needed
npm run typecheck    # gateway and GUI
npm run build        # the GUI and the compiled package
```

The source layout and the other scripts are under [Development](docs/architecture.md#development).

## Contributing

Bug reports, fixes and reports from other platforms and agents are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up and what a pull request needs, and [CHANGELOG.md](CHANGELOG.md) for what has changed. Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Licence

[MIT](LICENSE)
