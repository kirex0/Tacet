<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tacet-banner-dark.svg">
    <img alt="Tacet: one conductor, every agent, every workflow" src="docs/assets/tacet-banner-light.svg" width="760">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/kirex0/Tacet/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/kirex0/Tacet/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="Licence: MIT" src="https://img.shields.io/badge/licence-MIT-2f7df6.svg"></a>
  <a href="docs/getting-started.md#requirements"><img alt="Node.js 22.13 or later" src="https://img.shields.io/badge/node-%E2%89%A5%2022.13-4fcf8b.svg"></a>
  <a href="docs/agents-and-models.md#agents"><img alt="Agents: any ACP agent" src="https://img.shields.io/badge/agents-any%20ACP%20agent-c58af9.svg"></a>
</p>

<p align="center">
  <a href="docs/getting-started.md"><b>Getting started</b></a>
  &nbsp;·&nbsp;
  <a href="docs/README.md">Documentation</a>
  &nbsp;·&nbsp;
  <a href="docs/cli.md">Commands</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a>
  &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<br>

Tacet runs your coding agents, and every workflow you have already built for them, in parallel from one chat. The slash commands, skills and subagents you use in Claude Code, Kiro, Codex or any other ACP agent work as they are: there is nothing to port, and Tacet lists every agent's workflows in one place.

You talk to one conductor. It hands work to worker agents, each in its own git worktree, and reports back. Your chat stays free while they work, and you are interrupted only when a decision is yours to make.

The name is the musical marking for "stays silent": the mascot is the multi-bar rest that tells a player to wait while the rest of the orchestra plays.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tui-dark.svg">
    <img alt="The terminal UI: you ask for two tasks, the conductor starts a worker for each, one worker is running and the other waits on a card asking whether an expired session should redirect to login or show a banner." src="docs/assets/tui-light.svg" width="100%">
  </picture>
</p>

> [!NOTE]
> **Early and moving fast.** Tacet works end to end with Kiro CLI and Claude Code on Windows, and Codex and Antigravity have done shorter runs there. Windows is the only platform it has been run on. It is not on npm yet; it installs from a clone.

## Features

- **Every workflow you already have, in one place.** The `/` menu lists the workflows of every agent you have installed, side by side. Type `/review the payments change`, or ask the conductor to run it, and it starts as a worker with that workflow's own subagents, skills and models, exactly as it would in that agent. Name a workflow only one agent has and the worker starts on that agent. [More on workflows](docs/automation.md#running-your-own-workflows).
- **All of them in parallel.** Ask for several things, or start several workflows at once, on different agents if you like; each becomes a worker in its own git worktree and branch. Give an agent profile an `entry` and every worker on it starts on that workflow.
- **Questions reach you as cards.** A worker that needs a decision asks instead of guessing. Acceptance criteria, scope, destructive actions and spending always come to you.
- **"Done" is verified.** Your project's checks run on a worker's branch before its report is believed, and a second agent can review the changes cold.
- **Standing rules.** Say "from now on, only use Angular Material for UI" once, confirm it, and every matching worker is told. Rules can also route work to an agent or a model.
- **A trust policy answers permission prompts.** Routine tool approvals never reach you. A blocklist (force-push, `npm publish` and similar) is refused in every mode.
- **Pull requests followed to the end.** Failing checks and review comments come back to the conductor, and fixes are pushed to the same pull request.
- **Tools set up once.** MCP servers are run once and offered to every agent, with your rules on what each may call.
- **Survives restarts.** State is kept in a local SQLite file. Stop Tacet mid-task and it picks the work up on the next start.
- **Two front ends, one gateway.** A terminal UI and a web GUI show the same state and can be open together.

## Meet the conductor

The mascot sits beside the chat in both front ends and shows what Tacet is doing at a glance. In the terminal he is one line of text, `┣━•━•━┫`; in the web GUI he is drawn.

<table>
  <tr>
    <td align="center" width="20%"><img src="docs/assets/mascot-conducting.svg" width="112" alt="The mascot conducting with a baton"></td>
    <td align="center" width="20%"><img src="docs/assets/mascot-thinking.svg" width="112" alt="The mascot looking aside, thinking"></td>
    <td align="center" width="20%"><img src="docs/assets/mascot-bow.svg" width="112" alt="The mascot taking a bow"></td>
    <td align="center" width="20%"><img src="docs/assets/mascot-waiting.svg" width="112" alt="The mascot waiting, blinking"></td>
    <td align="center" width="20%"><img src="docs/assets/mascot-asleep.svg" width="112" alt="The mascot asleep"></td>
  </tr>
  <tr>
    <td align="center"><b>Conducting</b><br><sub>Workers are running</sub></td>
    <td align="center"><b>Thinking</b><br><sub>The conductor is working something out</sub></td>
    <td align="center"><b>Bowing</b><br><sub>A worker has just finished</sub></td>
    <td align="center"><b>Waiting</b><br><sub>Nothing to do; ready for you</sub></td>
    <td align="center"><b>Asleep</b><br><sub>Quiet for a while; any activity wakes him</sub></td>
  </tr>
</table>

He follows your motion setting, and a theme can give him frames of its own. See [Themes](docs/themes.md#mascot).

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

```mermaid
flowchart TB
    tui["Terminal UI"] -- HTTP API --> gw
    gui["Web GUI"] -- HTTP API --> gw
    gw["<b>Gateway</b><br/>owns every session, the event log and all state"]
    gw -- "ACP over stdio" --> conductor["Conductor"]
    gw -- "ACP over stdio" --> w1["Worker<br/>own worktree"]
    gw -- "ACP over stdio" --> w2["Worker<br/>own worktree"]
    classDef hub fill:#2f7df6,stroke:#1f63d6,color:#ffffff
    classDef agent fill:#eef4ff,stroke:#2f7df6,color:#17171b
    class gw hub
    class conductor,w1,w2 agent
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
| [Research reports](reports/README.md) | Where a cloud Tacet's workers would run, and how to test it against a mock AWS |

## Limitations

> [!WARNING]
> **Worktrees are not a sandbox.** They stop workers overwriting each other, not an agent running a command it is allowed to.

- **Local unless you host it.** The gateway listens on loopback only, and cards cannot be answered from another machine. [Hosted mode](docs/hosted-mode.md) opens one gateway to people signed in through a login you already run; it is new and covers the server side only.
- **macOS and Linux are untested, and so are the OpenCode and Goose profiles.** Codex and Antigravity have only had short runs.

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

<br>

<p align="center">
  <img src="docs/assets/mascot-asleep.svg" width="88" alt="">
  <br>
  <sub>Tacet: the part that stays silent while the others play.</sub>
</p>
