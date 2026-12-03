# Commands

The `tacet` command, its flags, and what you can type in the terminal UI and the web GUI's message box.

## `tacet` commands

| Command | What it does |
| --- | --- |
| `tacet` | Terminal UI. The web GUI is available through `/ui`. |
| `tacet serve` | Gateway and web GUI with no terminal UI. Prints a one-time sign-in link. |
| `tacet start` | The same, left running in the background. Workers keep going after you close the terminal. |
| `tacet stop` | Stops the background gateway. Workers are suspended, not lost. |
| `tacet open` | Opens the web GUI of the gateway running for this project, signed in. |
| `tacet init` | Detects agents and writes `.tacet/config.json`. `--force` overwrites. |
| `tacet doctor [agent...]` | Reports the coding agents it finds and flags missing agents named on the command line or configured for the project. Also connects once to each MCP server that is enabled and approved. Sends no prompts. |
| `tacet doctor --prompt [agent...]` | As above, then sends each agent that started, or only the ones named, one small prompt ("Reply with the single word: ready") and reports whether an answer came back and how long it took, or the error it failed with. It spends one small request per agent, and exits non-zero when an agent does not answer. An agent can start and open a session yet fail every turn, for example when its own installation is broken; only this finds that. |
| `tacet mcp list` | Shows each MCP server, where it is declared and how it stands, without starting anything. |
| `tacet mcp test <name>` | Starts one MCP server (or connects to it), lists its tools and stops it. |
| `tacet theme list` | Shows every theme, where it comes from, and any that failed to load and why. |
| `tacet theme check <file>` | Checks a theme file, prints every problem and warning, and shows its animation frames and a still of its scene. |
| `tacet theme new <id>` | Writes a starter theme to `~/.tacet/themes/<id>.json`. |
| `tacet theme preview <id\|file>` | Plays a theme's scene full screen with pretend workers until a key is pressed. |
| `tacet status` | Shows whether a gateway is running, and the open workers and cards, without starting anything. |
| `tacet help`, `tacet version` | The usage summary, and the installed version. `--help`, `-h`, `--version` and `-v` do the same. |

One gateway runs per project. If one is already running, `tacet` and `tacet serve` say so and point you to `tacet open`. A background gateway writes its log to `.tacet/local/gateway.log`.

The terminal UI needs an interactive terminal. In a script or a pipe, use `tacet serve` and the [HTTP API](http-api.md).

## Flags

Flags override the config file:

| Flag | Meaning |
| --- | --- |
| `--conductor <profile>` | Agent the conductor runs on |
| `--worker <profile\|ask\|auto>` | Default agent for workers; `ask` puts the choice on a card, `auto` lets Tacet pick per task |
| `--trust <ask\|standard\|trust>` | How permission prompts are answered |
| `--conductor-model <name>` | Model the conductor runs on; not written to the config file |
| `--cwd <dir>` | Project to work on (default: current folder) |
| `--port <n>` | Port for the API and GUI (default 4747) |
| `--memory` | Keep nothing on disk |
| `--server-config <file>` | Hosted mode for `serve` and `start`, from this server settings file (or `TACET_SERVER_CONFIG`). See [Hosted mode](hosted-mode.md). |

The port can also be set with the `TACET_PORT` environment variable or `port` in the config file; the flag wins, then the variable. Every environment variable Tacet reads is listed under [Configuration](configuration.md#environment-variables).

## In the terminal UI

| Input | Effect |
| --- | --- |
| `/` | Lists the commands, then your own workflows. Keep typing to narrow the list; Up and Down move, Tab completes, Esc closes. After a command it lists the values that fit, such as model names, schedule names and open workers. |
| a number, on an empty line | Picks that option on the card shown |
| `/help` | One line for each command |
| `/stop <worker> [now]` | Stops a worker after it writes a summary; `now` skips the summary |
| `/a <text>` | Answers the card in your own words |
| `/ui` | Opens the web GUI, signed in |
| `/files [worker]` | Lists the files workers have produced, artifacts first. The viewer itself is in the web GUI; see [Files and artifacts](workers.md#files-and-artifacts). |
| `/clear` | Starts a new conversation with the conductor. Workers, cards, rules and the ledger are kept. |
| `/model` | Shows the conductor's model |
| `/model conductor <name>` | Changes the conductor's model. `default` goes back to the agent's own default. |
| `/schedules` | Lists schedules: when they run, when each is next due, how its last run went |
| `/schedules <name>` | The last 5 runs of one schedule, with the start of what the conductor said |
| `/schedules run <name>`, `pause <name>`, `resume <name>` | Runs it now, or pauses or resumes its timer |
| `/theme` | Lists themes; the highlighted one is previewed, Esc puts the old one back. `/theme <name>` switches. |
| `/theme mode auto\|dark\|light` | Chooses the light or dark colours of the theme |
| `/motion off\|calm\|full` | How much moves (see [Themes](themes.md#motion)) |
| `/scene off\|small\|tall` | Size of the scene strip, used at motion `full` |
| Ctrl+C | Quits. Workers are suspended, not lost. |

## In the web GUI

The message box takes the same commands, apart from `/ui` and `/files`, which have screens of their own there. Type `/` to list Tacet's commands (`/help`, `/clear`, `/model`, `/schedules`, `/theme`, `/motion`, `/scene`, `/stop`, `/a`, and `/dashboard`, `/rules` and `/settings` to switch screen) and, under their own heading, your agent's workflows. The list narrows as you type, and after a command it offers the values that fit. Up and Down move, Tab completes, Enter completes when you have typed part of a name and sends otherwise, and Esc closes it.
