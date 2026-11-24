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

## Status

Early and moving fast. It works end to end with **Kiro CLI and Claude Code on Windows**, which are the only agents and platform it has been run on so far. Everything else below is marked as untested where that is the case. It is not published to npm yet; it installs from a clone.

## What it does

- **Parallel work from one chat.** Ask for several things; each becomes a worker in its own git worktree and branch.
- **Standing rules.** Say "from now on, only use Angular Material for UI" once. After you confirm it, Tacet adds it to the brief of every matching worker. Rules can also route work to a particular agent or model.
- **Questions reach you as cards.** A worker that needs a decision asks instead of guessing. Questions about acceptance criteria, scope, destructive actions and spending always come to you; others the conductor may answer.
- **A trust policy answers permission prompts.** Routine tool approvals never reach you. A blocklist (force-push, `npm publish` and similar) is refused in every mode.
- **Several agents on one task.** A shared contract goes into each worker's brief, and finished work merges into a per-task integration branch. Conflicts are reported, never forced.
- **Survives restarts.** State is kept in a local SQLite file. Stop Tacet mid-task and it picks the work up again on the next start. If the conductor's session cannot be resumed, its replacement is given a snapshot of where things stand.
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
| `tacet doctor` | Checks every agent profile: installed, starts, opens a session. Also connects once to each MCP server that is enabled and approved. |
| `tacet mcp list` | Shows each MCP server, where it is declared and how it stands, without starting anything. |
| `tacet mcp test <name>` | Starts one MCP server (or connects to it), lists its tools and stops it. |
| `tacet theme list` | Shows every theme, where it comes from, and any that failed to load and why. |
| `tacet theme check <file>` | Checks a theme file, prints every problem and warning, and shows its animation frames and a still of its scene. |
| `tacet theme new <id>` | Writes a starter theme to `~/.tacet/themes/<id>.json`. |
| `tacet theme preview <id\|file>` | Plays a theme's scene full screen with pretend workers until a key is pressed. |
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
| `/` | Lists the commands, then your own workflows. Keep typing to narrow the list; Up and Down move, Tab completes, Esc closes. After a command it lists the values that fit, such as model names, schedule names and open workers. |
| a number, on an empty line | Picks that option on the card shown |
| `/help` | One line for each command |
| `/stop <worker> [now]` | Stops a worker after it writes a summary; `now` skips the summary |
| `/a <text>` | Answers the card in your own words |
| `/ui` | Opens the web GUI, signed in |
| `/clear` | Starts a new conversation with the conductor. Workers, cards, rules and the ledger are kept. |
| `/model` | Shows the conductor's model |
| `/model conductor <name>` | Changes the conductor's model. `default` goes back to the agent's own default. |
| `/schedules` | Lists schedules: when they run, when each is next due, how its last run went |
| `/schedules <name>` | The last 5 runs of one schedule, with the start of what the conductor said |
| `/schedules run <name>`, `pause <name>`, `resume <name>` | Runs it now, or pauses or resumes its timer |
| `/theme` | Lists themes; the highlighted one is previewed, Esc puts the old one back. `/theme <name>` switches. |
| `/theme mode auto\|dark\|light` | Chooses the light or dark colours of the theme |
| `/motion off\|calm\|full` | How much moves (see [Themes](#themes)) |
| `/scene off\|small\|tall` | Size of the scene strip, used at motion `full` |
| Ctrl+C | Quits. Workers are suspended, not lost. |

The web GUI's message box does the same. Type `/` to list Tacet's commands (`/help`, `/clear`, `/model`, `/schedules`, `/theme`, `/motion`, `/scene`, `/stop`, `/a`, and `/board`, `/rules` and `/settings` to switch screen) and, under their own heading, your agent's workflows. The list narrows as you type, and after a command it offers the values that fit. Up and Down move, Tab completes, Enter completes when you have typed part of a name and sends otherwise, and Esc closes it.

## Themes

A theme sets the colours, borders, glyphs and animation of both the terminal UI and the web GUI from one JSON file. Eight come with Tacet:

| Id | Look |
| --- | --- |
| `tacet` | Near black with a blue accent. The default; no scene. |
| `safe` | ANSI colours and ASCII only, for SSH and old consoles. |
| `aquarium` | Deep blues. Workers are fish in a tank. |
| `forest` | Dark greens. Workers are birds among pines. |
| `night-sky` | Indigo. Workers are comets. |
| `rainy-city` | Slate greys. Workers are traffic on a rainy street. |
| `campfire` | Warm browns. Workers are lanterns above a fire. |
| `deep-space` | Near-black violet. Workers are ships over a starfield. |

### Choosing a theme

In the terminal UI or the web GUI's message box, type `/theme` to see the list (the highlighted theme is previewed live, and Esc restores the old one) and `/theme <name>` to switch. `/theme mode auto|dark|light` picks the dark or light colours; `auto` asks the terminal for its background, or the browser for its colour scheme. `/motion` and `/scene` are described below. In the web GUI, Settings has an Appearance section with the same choices, and the accent picker there overrides the theme's accent.

The choice is shared by the terminal UI and the web GUI and by every project, and is saved in `~/.tacet/appearance.json`:

```json
{ "theme": "aquarium", "mode": "auto", "motion": "calm", "scene": "small",
  "idleMinutes": 5, "paintBackground": false, "accent": null }
```

`paintBackground` makes the terminal UI paint the theme's `bg` and `surface` colours; by default it keeps your terminal's own background. `accent` replaces the theme's `accent` colour. A running Tacet picks up a change made by another Tacet, or by editing the file. If the chosen theme cannot be found, for example a project theme seen from another project, the `tacet` theme is shown and the file is left alone. A throwaway run (`--memory`) starts from your saved look but never writes it: what you change there lasts until it closes.

### Motion

| Level | What moves |
| --- | --- |
| `off` | Nothing. Static glyphs only. |
| `calm` (default) | The worker glyph beside each active worker, the conductor's thinking indicator, and a finish flourish of at most 1.2 seconds on a worker's row. When no worker is active and the conductor is idle, nothing redraws. |
| `full` | Everything in `calm`, plus the scene strip above the panes, visitors, celebrations, and an idle screen that fills the terminal after `idleMinutes` without a key press (`0` turns it off; any key brings the normal view back). |

The mascot follows the same levels in the terminal: still at `off`, moving only while he conducts, thinks or bows at `calm`, and also blinking and snoring at `full`. In the web GUI the built-in mascot moves in every state at `calm` and `full`, since its animation is CSS and costs no redraws, and is still at `off`.

Colours, glyphs and borders apply at every level, and every worker keeps its state word, so nothing depends on the animation. The strip is hidden in a terminal smaller than 80 by 30; `tall` drops to `small` under 40 rows.

Tacet lowers the level for one surface when it has reason to: a reduced-motion signal (`NO_MOTION` or `REDUCE_MOTION` set, `TERM=dumb`, or `prefers-reduced-motion` in the browser) gives `off`, and over SSH (`SSH_CONNECTION` or `SSH_TTY` set) `full` becomes `calm`. Typing `/motion <level>` saves the level and lifts both rules on that surface until it closes. Replayed history never animates: only things that happen after you open Tacet play.

Colour and ASCII support are detected once at start. `NO_COLOR` turns colour off; `TACET_ASCII=1` forces ASCII glyphs, borders and frames, and `TACET_ASCII=0` forces them off. A scene with a character the terminal cannot draw is not shown in ASCII mode.

### Where themes live

| What | Where |
| --- | --- |
| Built-in themes | `themes/*.json` in the package |
| Your themes | `~/.tacet/themes/*.json` |
| A project's themes | `<project>/.tacet/themes/*.json` |

A project theme replaces a user theme of the same id, which replaces a built-in one. The id is the file name: lower-case letters, digits and hyphens, at most 40 characters. The folders are watched while Tacet runs, so a saved change shows within a second. A file that fails to load keeps its last good version in use, and Tacet says so with one line naming the file and the first problem, in the terminal UI and in the web GUI's chat. A broken file in `~/.tacet/themes` or a project does not hide the working theme of the same id below it: that one stays listed and usable, with the problem shown beneath it.

### Writing a theme

```bash
tacet theme new mine          # writes ~/.tacet/themes/mine.json
tacet theme check ~/.tacet/themes/mine.json
tacet theme preview mine      # the scene, full screen, with pretend workers
```

`new` starts from the `tacet` theme's colours and motion plus a minimal scene. `check` prints `ok` or each problem as `error <path>: <message>`, then each warning, then every animation's frames in brackets and a still of the scene after six seconds. It exits 0 when there are no errors (warnings allowed), 1 when there are, and 2 when it could not read the file. `list` shows every theme and where it comes from, and a line for each file that could not be loaded, including one that is being overridden by a working theme of the same id. `new` refuses ids that are device names on Windows (`con`, `prn`, `aux`, `nul`, `com1` to `com9`, `lpt1` to `lpt9`), so a theme made on one machine works on another.

Files are plain JSON, with no comments. A backslash in art is written `\\` (two characters). This is a complete theme that passes `tacet theme check`:

<!-- theme-example -->
```json
{
  "tacetTheme": 1,
  "name": "Pond",
  "description": "Cool teal; workers are fish.",
  "author": "You",
  "colors": {
    "dark": {
      "bg": "#101820", "surface": "#17222b", "raised": "#1d2b36",
      "border": "#2a3844", "borderStrong": "#46606f",
      "text": "#e8eef2", "textMuted": "#a9b7c1", "textFaint": "#7d8c97",
      "accent": "#4cc9f0", "success": "#5fd38d", "warning": "#f0b454", "danger": "#f27b6f",
      "accent2": "#9bdeac"
    }
  },
  "borders": "round",
  "motion": {
    "thinking": { "frames": [".  ", ".. ", "..."] },
    "worker": {
      "starting": { "frames": [" o ", " O "], "interval": 400 },
      "running":  { "frames": [">< ", " ><", "><>"], "interval": 220 },
      "waiting":  { "frames": [" @ ", " o "], "interval": 900 },
      "stopping": { "frames": [" O ", " o "], "interval": 300 },
      "idle":     { "frames": [" O "] },
      "done":     { "frames": [" v "] },
      "failed":   { "frames": [" x "] },
      "stopped":  { "frames": [" - "] }
    }
  },
  "mascot": {
    "color": "accent2",
    "conducting": { "frames": ["\\o/", "-o-"], "interval": 300 }
  },
  "scene": {
    "layers": [
      { "art": ["~^~~^~~^~~"], "color": "textFaint", "place": "top", "repeat": "tile" },
      { "art": ["|", "|"], "color": "accent2", "place": "bottom", "repeat": "scatter", "gap": [8, 20] }
    ],
    "effects": [
      { "type": "rise", "glyphs": ".oO", "color": "accent", "density": 0.2, "speed": 3 }
    ],
    "actors": {
      "path": "swim",
      "label": true,
      "sprites": [ { "art": ["><>"], "left": { "art": ["<><"] }, "color": "accent" } ],
      "leave": { "done": "dart", "failed": "sink" }
    }
  }
}
```

#### Reference

**Top level.** `tacetTheme` (always `1`), `name` (at most 60 characters), optional `description` (at most 200) and `author` (at most 60), all one line of printable, one-cell characters like the art below, `colors`, optional `ansi16`, `borders`, optional `glyphs` and `glyphsAscii`, `motion`, optional `mascot`, optional `scene`. Unknown keys are ignored with a warning, so a file written for a later version still loads; a `tacetTheme` above 1 is refused.

**Colours.** `colors` has `dark`, `light` or both; a theme with one is offered only in that mode. Each set needs these roles:

| Role | Used for |
| --- | --- |
| `bg` | Page background. The terminal UI paints it only with `paintBackground`. |
| `surface`, `raised` | Cards, panels and popups; fields and hover (web GUI). |
| `border`, `borderStrong` | Pane borders; the focused or active border. |
| `text`, `textMuted`, `textFaint` | Body text; secondary text; hints and info lines. |
| `accent` | What you can act on, the prompt, your messages, a worker that is working. |
| `success`, `warning`, `danger` | Done or ready; waiting on you; failed. |
| `accent2` | Optional, defaults to `accent`. A second colour for decoration such as scene art. Never the only sign of a state. |

A value is `#rrggbb`, one of the 16 ANSI names (`black`, `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white` and the `bright` forms such as `brightBlue`), or `default`, the terminal's own colour. `ansi16` names the ANSI colour to use for a role on a 16-colour terminal; without it the nearest one is used. Contrast is checked and reported as a warning: against `bg`, `text` should reach 7:1, `textMuted` 4.5:1, and `textFaint` and the status colours 3:1.

**Borders and glyphs.** `borders` is `single`, `round`, `double`, `heavy` or `ascii`; ASCII mode turns every style into `+ - |`. `glyphs` may set `prompt`, `bullet`, `separator`, `planDone`, `planDoing`, `planTodo` and `more`, each one line of at most 4 cells. `glyphsAscii` gives their plain-ASCII replacements; a key left out uses Tacet's own.

**Motion.** An animation is `{ "frames": [...], "asciiFrames": [...], "interval": 200 }`. `interval` is milliseconds per frame, at least 80. `thinking` is the conductor's indicator. `worker` needs all eight states: `starting`, `running`, `waiting`, `stopping`, `idle`, `done`, `failed` and `stopped`. `finish.done` and `finish.failed` are optional and play once when a worker ends, for at most 1.2 seconds, before the row settles on that state's frames. Every frame of every `worker` and `finish` animation has the same width, at most 8 cells; `thinking` frames share one width, at most 8. A frame with any non-ASCII character needs `asciiFrames` of the same widths. With motion `off` the first frame of each state is shown.

**Mascot.** A one-line conductor, `┣━•━•━┫`, who shows what Tacet is doing. `mascot` is optional and so is every key in it; an animation you leave out uses the built-in one. He is coloured by what he is doing: `accent` while waiting or conducting, `accent2` while thinking, `success` for the bow and `textFaint` asleep. `color` is a role name such as `warning` used instead while he is waiting, conducting or thinking. The animations are written like the ones under Motion, and these six are the only ones:

| Animation | Plays |
| --- | --- |
| `waiting` | The still pose, when nothing is happening. |
| `blink` | Once every 4 seconds while waiting, at motion `full` only. |
| `conducting` | While any worker is working. |
| `thinking` | While the conductor is thinking and no worker is working. |
| `bow` | Once, for at most 1.2 seconds, when the last working worker ends `done`. The GUI's built-in figure takes 3.2 seconds over it. |
| `asleep` | After 5 minutes without activity; any activity wakes him. |

Frames are at most 16 cells wide and an animation has at most 16 frames. Each animation's frames share one width, but animations may differ: the shorter ones are padded on the right with spaces, so the line never shifts. A frame with any non-ASCII character needs `asciiFrames` of the same count and widths. At motion `calm` he moves only while conducting, thinking or bowing; `full` adds the blink and the drifting z's; at `off` he is a still face whose pose follows the state. The web GUI draws the built-in mascot as a vector figure; a theme that defines its own mascot frames is shown as that text in both the terminal and the GUI.

**Scene.** The scene is used at motion `full`. It is built from these parts, all optional:

- **Sprites.** Wherever a sprite is wanted it is `{ "art": [...lines] }` or `{ "frames": [[...lines], ...], "interval": 700 }`, with optional `color`, `mask` and `left`. A space in the art is transparent. `mask` has the same shape as the art; each letter names an entry of `palette`, and a space in the mask means the sprite's `color` (default `text`). `left` is the art used when moving left; without it the same art is used both ways. A `left` sprite has no `left` of its own.
- **`palette`.** Single characters mapped to a role, a colour, or `{ "dark": ..., "light": ... }`. Wherever a scene takes a `color`, the value is a palette letter, a role or a colour.
- **`layers`.** Drawn in order, later ones in front. `place` is `top` or `bottom` and `offset` moves the layer that many rows away from that edge. `repeat` is `once` (with `align` of `left`, `center` or `right`), `tile`, or `scatter` (with `gap`, a range of columns between copies, fixed for the session). A layer is skipped when the strip is shorter than its `minHeight`, by default the art's height plus `offset`. `frames` and `interval` animate it in place; `scroll` moves it sideways in cells per second.
- **`effects`.** Four built-in particle systems, each with `color`, `glyphs`, `density` (0 to 1), `speed` (cells per second), and `span` and `area` (horizontal and vertical extent as fractions of the strip):

  | Type | Behaviour |
  | --- | --- |
  | `rise` | Particles drift up, stepping through `glyphs`: bubbles, embers. |
  | `fall` | Particles fall; `slant` is -1, 0 or 1: rain, snow, leaves. |
  | `twinkle` | Fixed points cycle through `glyphs`; `drift: true` lets them wander: stars, fireflies. |
  | `waves` | `pattern` scrolls along one row, `row` being `top` or `bottom`: water, grass. |

- **`actors`.** The workers. Each active worker gets one of `sprites`, chosen by a hash of its id so it keeps it. `path` is `swim` (back and forth anywhere), `walk` (along the bottom row), `float` (slow drift in the upper half) or `still`; a waiting worker stops moving. `leave.done` and `leave.failed` say how it goes when its worker ends: `dart`, `sink`, `fly`, `fall` or `fade`. A worker that is stopped fades out. With `label: true` the task id is drawn beside the sprite when there is room. At most 12 actors are drawn.
- **`visitors`.** Pass through now and then: `{ "sprite": ..., "path": "cross", "from": "either", "every": [90, 240] }`. `every` is a range in seconds; `path` is `cross`, `rise` or `fall`; `from` is `left`, `right` or `either`, and when it is left out it is `either` if the sprite has `left` art and `left` if it does not.
- **`celebrate`.** Runs when a pull request merges or a worker's checks pass: `{ "sprite": ..., "path": "cross", "count": 9 }` sends `count` copies (1 to 50) through the strip once, in under 2 seconds. `path` is `cross`, `rise` or `fall`, as for visitors.

Scene art should be plain ASCII.

**Limits.** A file is at most 256 KB. A theme has at most 16 layers, 8 effects, 8 actor sprites and 4 visitors. A sprite is at most 60 by 16 cells and 16 frames. A mascot animation is at most 16 cells wide and 16 frames. Every character in art, frames and glyphs must be printable and one cell wide: control characters (including ESC), combining marks, emoji and East Asian wide or fullwidth characters are rejected, which is what stops a theme from sending escape codes or breaking alignment. Characters of ambiguous width such as `●` and `°` are allowed.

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

**Rollover.** A conductor's conversation only grows. When its session has taken 40 turns, or uses 70 percent of the agent's context window, and has been idle for 20 minutes, Tacet replaces it with a fresh session before the next message. Nothing is in flight then and the agent's prompt cache has expired anyway, so this costs nothing extra. The new session is given the brief and a snapshot built from Tacet's own state: the ledger, the open workers with their last report, checks and review, the open cards and pull requests, and the last 8 messages. It is cut to about 12000 characters, oldest ledger tasks first. You see no break in the chat and nothing is cleared; the log records a `conductor.rollover` event. The same snapshot is given when you type `/clear` (without the old messages) and when Tacet restarts and cannot resume the conductor's session. To tune or turn it off, set the numbers in `.tacet/config.json`; 0 turns a test off, and with `turns` and `contextPercent` both 0 it never happens:

```json
{ "conductorRollover": { "turns": 40, "idleMinutes": 20, "contextPercent": 70 } }
```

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

Tacet asks each agent what it offers and shows exactly that; it keeps no model list of its own. An agent gives each model an id, which is what selects it, and usually a name. The two can look unrelated: Claude Code selects its newest models by bare aliases, so the id `opus` is the model it names "Opus 5.5", while an older one keeps a full id such as `claude-opus-4-8` ("Opus 4.8"). Tacet shows the agent's name wherever it shows a model, so you can see which model an id really is, and which one the agent's own default is today.

You do not need the exact id. Name a model the way you would say it and Tacet finds it, in this order:

1. A name in `modelAliases`.
2. An exact id: `sonnet`.
3. The agent's own name for it: `Sonnet 5.5`, `opus 4.8`, `claude sonnet 5`. A version picks that version.
4. A word that is a whole part of an id, taking the first in the agent's own order: `deepseek` gives `deepseek-3.2`; `son` matches nothing.
5. A full id saved earlier whose model the agent now lists under a short name, when the version agrees.

If nothing matches, the request fails and Tacet lists what the agent offers, with its names.

Say it in chat: "write the doc with fable, then review it with sonnet". The conductor starts one worker on one model, then a review on the other. Ask "which models are available?" to see what the agent offers. A worker's model is fixed when it starts.

**Your agent's own configuration is the base, and Tacet only goes over it where you said so.** A worker runs on whatever your agent and your workflows are already set up to use, exactly as when you use the agent directly. Tacet selects a model for a worker in three cases only, first that applies wins:

1. You named one for that piece of work in chat.
2. A routing rule you confirmed names one for work of that kind ("implementation work uses fable").
3. It is a reviewer and `review.model` is set.

There is no blanket model for all workers. If you want one, set it in the agent itself, or write a routing rule with scope `all`, which is then visible on the Rules screen. The conductor uses `conductorModel`.

A model Tacet does select is the session's model. Tested on Claude Code: a skill or subagent that pins its own model keeps it whatever the session runs on, and only parts that inherit the session's model follow it. Kiro and any other agent that reports its models over ACP work the same way: Tacet reads the list the agent sends, whether flat or grouped by provider, with the new session or a moment after it, and selects a model by the agent's own id.

While Tacet runs, `PUT /v1/models` with `{ "conductorModel": "sonnet" }` changes the conductor's model (`null` goes back to the agent's default) and writes the change to `.tacet/config.json`. `GET /v1/models` shows the current settings and what each agent offers. A new conductor model applies after its current turn and the conversation is kept.

In the web GUI, the conductor's model is chosen with the select under the message box on the Conversation screen, listing what its agent offers. In the terminal UI, use `/model`.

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

#### Conditions for one task

Your checks are the same for every task. The conductor can also state what "done" means for one worker, when starting it. Tacet checks these itself when the worker reports done. It never runs a command for them; it only looks at files.

- `file`: a path, such as `docs/plan.md`, that must exist in the worker's directory.
- `changed`: at least one file the worker changed must match a pattern, such as `src/auth/**`.
- `only`: every file the worker changed must match one of a list of patterns, such as `src/auth/**` and `test/**`. A worker that changed nothing passes.

In a pattern, `**` matches any run of characters including `/`, `*` matches any run without `/`, and `?` matches one character that is not `/`. Paths are compared with forward slashes and the case must match.

A condition that is not met is handled like a failing check: the worker is sent back to fix it, using the same limit (`maxFixRounds`), and then the conductor is told the work is not done and which condition failed. A worker with conditions is checked even when your project has no checks and even when it changed no files. `changed` and `only` need the worker to have its own worktree; without one they count as not met. Work with an unmet condition cannot be merged.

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

You can also start a message with one of your workflows, for example `/review the payments change`. Tacet hands the message to the conductor with a note that you typed that command yourself, so it starts a worker on it. This only applies to commands your agent actually offers; any other message starting with `/` is sent as plain text. `GET /v1/commands` returns `{ "workflows": [{ "name", "description" }], "agent": "claude-code" }` for the default worker agent (names without the slash; an agent that cannot be asked gives an empty list). The first call can take a few seconds; after that the answer is cached for five minutes.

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

### MCP servers

You may already rely on MCP servers: Figma, a database, a design tool. Tacet runs them for you, once, and offers them to its agents the same way whichever agent a worker runs on. The conductor sees one line per server and chooses which workers get which, so a worker carries only the tools it needs.

Servers are declared in two places. A project entry replaces a user entry of the same name.

| File | For | Commit it? |
| --- | --- | --- |
| `mcp` in `.tacet/config.json` | Servers this project uses | Yes. Each needs your approval on every machine (see below). |
| `~/.tacet/mcp.json` | Servers you want in every project. The same shape as the `mcp` object, with the names at the top level. | It is not in the project |

```json
{
  "mcp": {
    "figma": {
      "description": "Read Figma designs and their components",
      "url": "https://mcp.figma.com/mcp",
      "headers": { "Authorization": "Bearer ${env:FIGMA_TOKEN}" },
      "tools": { "allow": ["get_*"], "card": ["*"] }
    },
    "postgres": {
      "description": "Query the dev database (read-only role)",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-postgres", "${env:DEV_DB_URL}"],
      "concurrency": 1,
      "attach": { "tags": ["backend", "data"] }
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `description` | Required. One line. It is all the conductor sees of the server, so it decides when the server is chosen. |
| `command`, `args`, `env` | A server Tacet starts on this machine. |
| `url`, `headers` | A remote server. Tacet tries Streamable HTTP, then the older SSE transport. Exactly one of `command` and `url` is required. |
| `runs` | `"gateway"` (default): Tacet runs it. `"agent"` is accepted, but such a server is listed as unavailable until agent placement is built. |
| `roles` | Who may be given it: `"conductor"`, `"worker"`. Default `["worker"]`. |
| `attach` | When it is given without being asked for: `"always"`, or `{ "tags": [...] }` for workers with any of those tags. |
| `tools` | Permission rules: lists of tool-name patterns `allow`, `card`, `deny`, and `readOnly` for tools you vouch for as read-only. |
| `concurrency` | A whole number of 1 or more: how many calls to this server run at once, across everyone. Calls beyond it wait their turn. Left out: no limit. Use 1 for a server with one shared state, such as a desktop app, a browser or a database session. |
| `timeoutSeconds` | How long one call may run. Default 120. |
| `enabled` | `false` keeps the entry without using it. |

Names are lowercase letters, digits and hyphens, at most 31 characters. `tacet-worker` and `tacet-conductor` are reserved. An entry that is wrong does not stop Tacet: it is listed as unavailable with what is wrong with it. A call that waits more than 120 seconds for its turn fails with "<server> is busy". Text in a result is cut at 200,000 characters, with a line saying how much was dropped.

**Secrets.** Any string in an entry may contain `${env:NAME}`, which is filled in from Tacet's environment when the server is started. If the variable is not set the server is unavailable with the reason "NAME is not set" and nothing is started. Filled-in values are never shown in a listing, an event, a card or an error message. Keep tokens out of `.tacet/config.json`; put them in your environment.

**Servers declared in a project need your approval.** `.tacet/config.json` is meant to be committed, so a cloned repository could otherwise make Tacet run commands and read your environment just by being opened. A server from the project stays `needs approval` and nothing is started, connected or read for it until you allow it on a card. The card shows where it is declared, the exact command and arguments or the address (with `${env:...}` left as written), the names of the headers and the variables it reads. Your approval is kept in `~/.tacet/approved-mcp.json`, outside the project, against a hash of its `command`, `args`, `env`, `url` and `headers`. Change any of those and you are asked again; changing the description, `attach`, `tools`, `roles`, `concurrency` or `enabled` does not. Servers in your own `~/.tacet/mcp.json` are trusted and start at once.

**Where servers run.** The gateway starts every enabled, approved server when it starts, with the project folder as its working directory, and keeps it up. A server that exits is started again after 1 second, then 5, then 30, then every 5 minutes, and calls made meanwhile fail at once with "<server> is not available" and the reason. It is stopped when Tacet stops. In this version servers run in your main checkout, not in a worker's worktree, so a server that writes files to the project is not a good fit. Servers that need an interactive sign-in are not supported yet: a remote server that answers with a sign-in request is listed as unavailable.

`tacet mcp list` shows every server, whether it is declared in the project or in your file, and its status. `tacet mcp test <name>` starts one, lists its tools and stops it; for a project server you have not approved it asks on the terminal, and when there is no terminal it refuses and says how to approve. `tacet doctor` checks every enabled, approved server the same way.

**How an agent gets a server.** The conductor chooses. `mcp_list` shows it each server with its description, status and tool count (never the tools), and `worker_start` and `review_start` take `mcp: ["figma", ...]`. A worker carries only the tools of the servers it was given, so give a worker only what its task needs. Three things decide the set, and the result is stored on the worker (`worker_list` and `worker_read` show it):

- the servers the conductor names;
- every server with `attach: "always"`, and every server whose `attach.tags` matches one of the worker's tags;
- limited to servers whose `roles` include `"worker"` (a reviewer counts as a worker). A server with `"conductor"` in `roles` is given to the conductor when its session opens, and not to workers unless it also lists `"worker"`.

A name that is unknown, unavailable, waiting for your approval or disabled makes `worker_start` fail with the reason, and nothing starts. A server that would only have been attached, and cannot be used, is left out, and the worker's brief says so. The brief of every worker that has servers names each one with its description, and tells it to say in its report which server it lacked instead of working around it. A running worker's servers cannot be changed; the conductor starts a new worker for that. A resumed worker gets the same set, minus any server that has since been removed, disabled or has failed: its next message says which, and an event is recorded.

**Tools look the same as they do natively.** Each server is given to the agent as an MCP server of its own, named exactly as in your config, with the server's own tool names, descriptions and schemas; the agent cannot tell it is going through Tacet. Calls go through the gateway, which runs the one connection to the server. If the server is still starting, the agent's first request for its tools waits up to 20 seconds; after that the server is left out of the session and the worker is told in its next message. The tool list is fixed for the life of a session.

A server declared both in the agent's own config (for example Claude Code's `.mcp.json`) and in Tacet under the same name will clash or appear twice. Declare it in one place.

**Who may call what.** Tacet decides every call to a server's tools, the same way for every agent. Some agents never ask permission for these tools themselves, so this decision is often the only check. The `tools` rules of an entry are lists of tool-name patterns, where `*` is the only wildcard, it matches any run of characters, and the whole name must match (case matters):

```json
"tools": {
  "deny": ["delete_*"],
  "allow": ["get_*", "list_*"],
  "card": ["create_*", "update_*"],
  "readOnly": ["search_*"]
}
```

The first list with a matching pattern wins, in the order `deny`, `allow`, `card`. `deny` refuses the call and the tool result says so ("figma › delete_file is not allowed by this project's rules for figma"). `allow` forwards it. `card` asks you first. `readOnly` is not a verdict by itself: it lists tools you vouch for as read-only, for servers that do not mark their tools.

**With no matching rule**, a tool is trusted only as far as it says it is read-only. A tool the server marks `readOnlyHint: true`, or one in your `readOnly` list, is allowed in every trust mode. Any other tool needs a card in `ask` and `standard` mode, and is allowed in `trust` mode. So a server you have written no rules for can read freely and cannot change anything without you, unless you chose `trust`.

**Approval cards for tool calls.** A call that needs your approval raises a card, "Worker 3f2a wants to call figma › create_frame", with the tool's description and the arguments shortened to 500 characters. The call is not held open: agents give up on tool calls at different, often short, times. The tool returns at once and tells the worker to end its turn, and the result arrives as the worker's next message. The card offers three answers:

- **Allow once** makes the call and sends the worker its result (text as it is, an image or other non-text item as a line saying what it was).
- **Allow this tool for this worker** does the same and remembers it for that worker: later calls of that tool go straight through and their results come back in the tool call as normal. It also settles any other open cards for that worker and tool, making each call. Another worker still gets its own card.
- **Refuse** tells the worker not to retry and to carry on without it or report that it is blocked.

If the worker ended or was stopped before you answered, the card expires and nothing is called. Cards and grants survive a restart of Tacet. The same call from the same worker with the same arguments does not raise a second card while the first is open.

**Reviewers are read-only.** A reviewer is shown only the tools that are marked `readOnlyHint: true` or listed in `readOnly`; the others are left out of its context, and if it calls one anyway it is told that a reviewer may not use a tool that can change things. For a server that marks nothing, list its read tools under `readOnly` or its reviewers will see none.

**The conductor cannot wait on a card.** A call from the conductor that would need one is refused with "start a worker for it or ask the human with card_raise". `deny` and `allow` rules work for it as for workers.

**Every call is recorded**, with who made it, the server and tool, whether it was allowed, sent to a card or denied, how long it took and whether it failed. Arguments and results are never recorded, because they can hold secrets or personal data. The card you decide on is the one place the arguments are shown.

If the agent does ask permission for a forwarded tool, Tacet answers for it when the whole title of the request is exactly the tool as that agent names it (Claude Code shows `figma: get_file`), because the real decision is made when the call is forwarded. A command that merely mentions a tool's name still gets its own card, and the blocklist always applies.

**Limits.**

- No sign-in flow yet: servers that need an interactive OAuth sign-in are unavailable. Use a header or an environment variable.
- Tools only. Resources and prompts of a server are not offered.
- Servers run in your main checkout, not in a worker's worktree, so one that writes files should wait for agent placement.
- A session's servers are fixed when it opens. A running worker cannot be given another server, and a tool a server adds later shows up in sessions opened afterwards.

### Trust modes

| Mode | Reads | Other tool calls |
| --- | --- | --- |
| `ask` | Allowed | A card for each |
| `standard` (default) | Allowed | Allowed once, never as a standing grant |
| `trust` | Allowed | Allowed, including standing grants |

In every mode the gateway refuses the conductor's own file edits, deletes, moves and shell commands; its Tacet tools and MCP tools are not affected. This relies on the agent asking permission over ACP, which Kiro does; an agent that acts without asking is not stopped.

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

## Contributing

Bug reports, fixes and reports from other platforms and agents are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up and what a pull request needs, and [CHANGELOG.md](CHANGELOG.md) for what has changed. Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Security notes

- The gateway listens on loopback only.
- The API needs a session cookie from a one-time sign-in link, or a bearer token. Requests from other origins, or with a non-loopback `Host` header, are refused.
- Each agent session gets its own token for calling back into the gateway. A worker's token cannot use conductor tools.
- A new rule always needs your confirmation, so text in a ticket or a worker's report cannot install a standing instruction.

## Licence

[MIT](LICENSE)
