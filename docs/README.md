# Tacet documentation

New here? Read [Getting started](getting-started.md), then come back for whatever you need next.

## Start

| Page | What is in it |
| --- | --- |
| [Getting started](getting-started.md) | Requirements, install, first run, your first task |
| [Commands](cli.md) | The `tacet` command and its flags; what you can type in the terminal UI and the web GUI |
| [Troubleshooting](troubleshooting.md) | What common messages mean and what to do about them |

## Using Tacet

| Page | What is in it |
| --- | --- |
| [Workers](workers.md) | Worktrees and branches, questions and cards, checks, review, overlap, stuck workers, pull requests, files and artifacts, budgets |
| [Agents and models](agents-and-models.md) | Supported agents, your own agent profiles, several agents at once, how a model is chosen |
| [Rules and lessons](rules-and-lessons.md) | Standing rules, routing rules, scopes, and facts workers learn about your project |
| [Workflows, schedules and notifications](automation.md) | Running your agent's own workflows, prompts on a timer, a message when a card is waiting |
| [MCP servers](mcp-servers.md) | Giving workers Figma, a database or another tool, and deciding what they may call |
| [Themes](themes.md) | Choosing a look, motion levels, and writing a theme of your own |

## Reference

| Page | What is in it |
| --- | --- |
| [Configuration](configuration.md) | Every key of `.tacet/config.json`, the files Tacet reads and writes, environment variables, trust modes and the blocklist |
| [HTTP API](http-api.md) | Every route of the gateway, sign-in, and the event stream |
| [How Tacet works](architecture.md) | The gateway, the conductor's tools, state and recovery, security, limitations, the source layout |

## Not merged yet

These describe open pull requests. They are written so the documentation is ready when the code lands, and each is marked where it appears.

| Feature | Pull request | Where it is documented |
| --- | --- | --- |
| Hosted mode: a public listener, sign-in through a site's own login, owners, company standards | [kirex0/Tacet#5](https://github.com/kirex0/Tacet/pull/5) | [Hosted mode](hosted-mode.md), and notes in [MCP servers](mcp-servers.md), [Rules and lessons](rules-and-lessons.md), [HTTP API](http-api.md#coming-with-hosted-mode) and [Commands](cli.md#flags) |
| Conditions for one task | [kirex0/Tacet#6](https://github.com/kirex0/Tacet/pull/6) | [Workers](workers.md#conditions-for-one-task) |
| Conductor rollover | [kirex0/Tacet#6](https://github.com/kirex0/Tacet/pull/6) | [How Tacet works](architecture.md#conductor-rollover) |
| The conductor changes nothing itself | [kirex0/Tacet#6](https://github.com/kirex0/Tacet/pull/6) | [Trust modes](configuration.md#trust-modes) |

When a pull request merges, remove its "Not merged yet" notes and its row here.

## Project

At the root of the repository: `CONTRIBUTING.md` (setting up, and what a pull request needs), `CHANGELOG.md`, `SECURITY.md` (reporting a vulnerability) and `LICENSE`.
