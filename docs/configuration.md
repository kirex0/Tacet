# Configuration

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
    { "name": "my-agent", "agent": "my-agent", "command": "my-agent", "args": ["acp"], "tags": ["backend"], "description": "In-house agent", "maxWorkers": 2 }
  ]
}
```

A file that is not valid JSON stops Tacet with the file's name and the parse error. Flags on the command line win over the file; see [Commands](cli.md#flags).

## Settings reference

| Key | What it sets | Default | More |
| --- | --- | --- | --- |
| `conductor` | Agent profile the conductor runs on | `kiro` | [Agents](agents-and-models.md#agents) |
| `worker` | Agent profile for workers, `ask` for a card each time, or `auto` to let Tacet pick per task | the conductor's profile | [Several agents](agents-and-models.md#several-agents) |
| `trust` | How permission prompts are answered: `ask`, `standard` or `trust` | `standard` | [Trust modes](#trust-modes) |
| `conductorModel` | Model the conductor runs on | the agent's own | [Models](agents-and-models.md#models) |
| `modelAliases` | Your own names for models, such as `{ "fast": "haiku" }` | none | [Models](agents-and-models.md#models) |
| `profiles` | Extra agent profiles, or replacements for built-in ones of the same name | none | [Agent profiles](agents-and-models.md#agent-profiles) |
| `profiles[].loads` | In a profile: globs, relative to the project, of files the agent loads by itself; a rule whose file matches one is not withheld from the brief | none | [Files an agent loads by itself](agents-and-models.md#files-an-agent-loads-by-itself) |
| `profiles[].sessionMode` | In a profile: the agent's own session mode Tacet selects when a session opens, as one name or one per trust mode | Claude Code `default`; Codex `read-only` (ask) or `workspace-write` | [Session modes](agents-and-models.md#session-modes) |
| `port` | Port for the API and GUI | `4747` | [Commands](cli.md#flags) |
| `maxWorkers` | How many workers may be open at once | `8` | |
| `budget` | `maxTurnsPerDay` and `maxTurnsPerTask`: worker turns before work pauses and you are asked | no limit | [Budgets](workers.md#budgets) |
| `alwaysHuman` | Question categories only you may answer | `acceptance_criteria`, `scope`, `destructive`, `spend_or_publish` | [Questions and cards](workers.md#questions-and-cards) |
| `checks` | Commands run on a worker's branch before its "done" is believed. `[]` turns checking off. | the `typecheck`, `lint` and `test` scripts in `package.json` | [Checks](workers.md#checks-verifying-done) |
| `checkTimeoutSeconds` | How long one check may run | `600` | [Checks](workers.md#checks-verifying-done) |
| `maxFixRounds` | Times failing checks are sent back to the worker | `1` | [Checks](workers.md#checks-verifying-done) |
| `review` | `mode` (`optional`, `required`, `off`), `agent`, `model` | `optional` | [Independent review](workers.md#independent-review) |
| `watch` | `repeatLimit`, `silentMinutes`, `maxTurnMinutes`; 0 turns a test off | `6`, `15`, `60` | [Stuck workers](workers.md#stuck-workers) |
| `pullRequests` | `remote`, `base`, `pollSeconds` | `origin`, the repository's default branch, `60` | [Pull requests](workers.md#pull-requests) |
| `notify` | `url`, `afterSeconds`, `includeBody` | off | [Notifications](automation.md#notifications) |
| `mcp` | MCP servers this project uses, by name | none | [MCP servers](mcp-servers.md) |
| `conductorRollover` | `turns`, `idleMinutes`, `contextPercent` | `40`, `20`, `70` | [Rollover](architecture.md#conductor-rollover) |

There is no default model for workers, on purpose: see [Models](agents-and-models.md#models).

## Files Tacet reads and writes

| Path | Contents | Commit it? |
| --- | --- | --- |
| `.tacet/config.json` | Settings and custom agent profiles | Yes, to share with a team |
| `.tacet/rules.json` | Standing rules and lessons | Yes |
| `.tacet/schedules.json` | Schedules | Your choice |
| `.tacet/themes/*.json` | Themes for this project | Your choice |
| `.tacet/local/` | SQLite database, worker worktrees and `gateway.log` | No. `tacet init` adds it to `.gitignore`, and Tacet writes `.tacet/local/.gitignore` (`*`) when it creates the folder, so a project that never ran `tacet init` does not show it in `git status`. |
| `~/.tacet/appearance.json` | Your theme, mode and motion choices, for every project | Not in a project |
| `~/.tacet/themes/*.json` | Your own themes | Not in a project |
| `~/.tacet/mcp.json` | MCP servers you want in every project | Not in a project |
| `~/.tacet/approved-mcp.json` | Which project MCP servers you have approved | Not in a project |

`--memory` keeps nothing on disk: no database, and no writes to the config file or your saved appearance.

## Environment variables

| Variable | Effect |
| --- | --- |
| `TACET_PORT` | Port for the API and GUI, when `--port` is not given |
| `TACET_NOTIFY_URL` | Webhook address for [notifications](automation.md#notifications); setting it is enough to turn them on |
| `TACET_ASCII` | `1` forces ASCII glyphs, borders and frames; `0` forces them off |
| `NO_COLOR` | Turns colour off |
| `NO_MOTION`, `REDUCE_MOTION` | Sets [motion](themes.md#motion) to `off` for the terminal UI |
| `SSH_CONNECTION`, `SSH_TTY` | When set, motion `full` becomes `calm` |
| `TACET_SERVER_CONFIG` | Server settings file for [hosted mode](hosted-mode.md) |

An MCP entry can read any variable with `${env:NAME}`; see [MCP servers](mcp-servers.md#secrets). Tacet also sets `TACET_URL`, `TACET_TOKEN` and `TACET_ROLE` for the tool server it gives each agent; they are not for you to set.

## Trust modes

| Mode | Reads | Other tool calls |
| --- | --- | --- |
| `ask` | Allowed | A card for each |
| `standard` (default) | Allowed | Allowed once, never as a standing grant |
| `trust` | Allowed | Allowed, including standing grants |

Reads are a tool call the agent marks as a read, a search or a fetch. The mode is set with `trust` in the config file or `--trust` on the command line.

**The blocklist is refused in every mode** and is never offered as a card. It covers:

- `git push` with `--force`, `--force-with-lease` or `-f`
- `npm publish`, `pnpm publish` and `yarn publish`
- `gh release create`
- `rm -rf` of `/` or `~`
- `format <drive>:`
- `git reset --hard origin`

Calls to the tools of an MCP server are decided separately, by that server's rules: see [Who may call what](mcp-servers.md#who-may-call-what).

In every mode the gateway also refuses the conductor's own file edits, deletes, moves and shell commands; its Tacet tools and MCP tools are not affected. This relies on the agent asking permission over ACP, which Kiro does; an agent that acts without asking is not stopped. One consequence: the conductor can no longer run `gh` in its own shell to read a ticket, and needs an MCP server or a worker for that.
