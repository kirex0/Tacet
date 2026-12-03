# Themes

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

## Choosing a theme

In the terminal UI or the web GUI's message box, type `/theme` to see the list (the highlighted theme is previewed live, and Esc restores the old one) and `/theme <name>` to switch. `/theme mode auto|dark|light` picks the dark or light colours; `auto` asks the terminal for its background, or the browser for its colour scheme. `/motion` and `/scene` are described below. In the web GUI, Settings has an Appearance section with the same choices, and the accent picker there overrides the theme's accent.

The choice is shared by the terminal UI and the web GUI and by every project, and is saved in `~/.tacet/appearance.json`:

```json
{ "theme": "aquarium", "mode": "auto", "motion": "calm", "scene": "small",
  "idleMinutes": 5, "paintBackground": false, "accent": null }
```

`paintBackground` makes the terminal UI paint the theme's `bg` and `surface` colours; by default it keeps your terminal's own background. `accent` replaces the theme's `accent` colour. A running Tacet picks up a change made by another Tacet, or by editing the file. If the chosen theme cannot be found, for example a project theme seen from another project, the `tacet` theme is shown and the file is left alone. A throwaway run (`--memory`) starts from your saved look but never writes it: what you change there lasts until it closes.

### Colours apart from the theme

A theme is a style (borders, glyphs, animations, scene) together with a set of colours. The two can be chosen separately. `appearance.json` takes two more fields, both optional; a file without them looks exactly as it did before:

```json
{ "theme": "aquarium", "palette": "from:forest",
  "customPalettes": [{ "id": "mine", "name": "Mine", "colors": { "dark": { "bg": "#101010", "accent": "#ff00aa" } } }] }
```

`palette` is `"theme"` (the theme's own colours, the default), `"from:<theme id>"` (another theme's colours) or `"custom:<id>"` (one of your `customPalettes`, up to 24, each colour `#rrggbb`). A colour a custom palette leaves out comes from the theme; a palette with no light set leaves light mode to the theme. `accent` still replaces the accent of whichever colours are in use. A choice that points at a theme that fails to load is drawn in the theme's own colours and kept, so it returns when the theme does. Scene colours follow the colours in use, so any theme's scene is drawn in any palette; a `{ "dark": ..., "light": ... }` pair in a theme's `scene.palette` may name a role as well as a colour. In the web GUI, Settings has a Colours section with a tile for each choice and a **Make your own** editor that flags unreadable colours as you edit; in the terminal, `/theme colors theme|<theme id>|<your palette id>`.

## Motion

| Level | What moves |
| --- | --- |
| `off` | Nothing. Static glyphs only. |
| `calm` (default) | The worker glyph beside each active worker, the conductor's thinking indicator, and a finish flourish of at most 1.2 seconds on a worker's row. When no worker is active and the conductor is idle, nothing redraws. |
| `full` | Everything in `calm`, plus the scene strip above the panes, visitors, celebrations, and an idle screen that fills the terminal after `idleMinutes` without a key press (`0` turns it off; any key brings the normal view back). |

The mascot follows the same levels in the terminal: still at `off`, moving only while he conducts, thinks or bows at `calm`, and also blinking and snoring at `full`. In the web GUI the built-in mascot moves in every state at `calm` and `full`, since its animation is CSS and costs no redraws, and is still at `off`.

Colours, glyphs and borders apply at every level, and every worker keeps its state word, so nothing depends on the animation. The strip is hidden in a terminal smaller than 80 by 30; `tall` drops to `small` under 40 rows.

Tacet lowers the level for one surface when it has reason to: a reduced-motion signal (`NO_MOTION` or `REDUCE_MOTION` set, `TERM=dumb`, or `prefers-reduced-motion` in the browser) gives `off`, and over SSH (`SSH_CONNECTION` or `SSH_TTY` set) `full` becomes `calm`. Typing `/motion <level>` saves the level and lifts both rules on that surface until it closes. Replayed history never animates: only things that happen after you open Tacet play.

Colour and ASCII support are detected once at start. `NO_COLOR` turns colour off; `TACET_ASCII=1` forces ASCII glyphs, borders and frames, and `TACET_ASCII=0` forces them off. A scene with a character the terminal cannot draw is not shown in ASCII mode.

## Where themes live

| What | Where |
| --- | --- |
| Built-in themes | `themes/*.json` in the package |
| Your themes | `~/.tacet/themes/*.json` |
| A project's themes | `<project>/.tacet/themes/*.json` |

A project theme replaces a user theme of the same id, which replaces a built-in one. The id is the file name: lower-case letters, digits and hyphens, at most 40 characters. The folders are watched while Tacet runs, so a saved change shows within a second. A file that fails to load keeps its last good version in use, and Tacet says so with one line naming the file and the first problem, in the terminal UI and in the web GUI's chat. A broken file in `~/.tacet/themes` or a project does not hide the working theme of the same id below it: that one stays listed and usable, with the problem shown beneath it.

## Writing a theme

```bash
tacet theme new mine          # writes ~/.tacet/themes/mine.json
tacet theme check ~/.tacet/themes/mine.json
tacet theme preview mine      # the scene, full screen, with pretend workers
```

`new` starts from the `tacet` theme's colours and motion plus a minimal scene. `check` prints `ok` or each problem as `error <path>: <message>`, then each warning, then every animation's frames in brackets and a still of the scene after six seconds. It exits 0 when there are no errors (warnings allowed), 1 when there are, and 2 when it could not read the file. `list` shows every theme and where it comes from, and a line for each file that could not be loaded, including one that is being overridden by a working theme of the same id. `new` refuses ids that are device names on Windows (`con`, `prn`, `aux`, `nul`, `com1` to `com9`, `lpt1` to `lpt9`), so a theme made on one machine works on another.

Files are plain JSON, with no comments. Every key is described in the [Reference](#reference). A backslash in art is written `\\` (two characters). This is a complete theme that passes `tacet theme check`:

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

### Reference

#### Top level

`tacetTheme` (always `1`), `name` (at most 60 characters), optional `description` (at most 200) and `author` (at most 60), all one line of printable, one-cell characters like the art below, `colors`, optional `ansi16`, `borders`, optional `glyphs` and `glyphsAscii`, `motion`, optional `mascot`, optional `scene`. Unknown keys are ignored with a warning, so a file written for a later version still loads; a `tacetTheme` above 1 is refused.

#### Colours

`colors` has `dark`, `light` or both; a theme with one is offered only in that mode. Each set needs these roles:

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

#### Borders and glyphs

`borders` is `single`, `round`, `double`, `heavy` or `ascii`; ASCII mode turns every style into `+ - |`. `glyphs` may set `prompt`, `bullet`, `separator`, `planDone`, `planDoing`, `planTodo` and `more`, each one line of at most 4 cells. `glyphsAscii` gives their plain-ASCII replacements; a key left out uses Tacet's own.

#### Animations

An animation is `{ "frames": [...], "asciiFrames": [...], "interval": 200 }`. `interval` is milliseconds per frame, at least 80. `thinking` is the conductor's indicator. `worker` needs all eight states: `starting`, `running`, `waiting`, `stopping`, `idle`, `done`, `failed` and `stopped`. `finish.done` and `finish.failed` are optional and play once when a worker ends, for at most 1.2 seconds, before the row settles on that state's frames. Every frame of every `worker` and `finish` animation has the same width, at most 8 cells; `thinking` frames share one width, at most 8. A frame with any non-ASCII character needs `asciiFrames` of the same widths. With motion `off` the first frame of each state is shown.

#### Mascot

A one-line conductor, `┣━•━•━┫`, who shows what Tacet is doing. `mascot` is optional and so is every key in it; an animation you leave out uses the built-in one:

```json
"mascot": {
  "color": "accent2",
  "conducting": { "frames": ["\\o/", "-o-"], "interval": 300 }
}
```

He is coloured by what he is doing: `accent` while waiting or conducting, `accent2` while thinking, `success` for the bow and `textFaint` asleep. `color` is a role name such as `warning` used instead while he is waiting, conducting or thinking. The animations are written like the ones under [Animations](#animations), and these six are the only ones:

| Animation | Plays |
| --- | --- |
| `waiting` | The still pose, when nothing is happening. |
| `blink` | Once every 4 seconds while waiting, at motion `full` only. |
| `conducting` | While any worker is working. |
| `thinking` | While the conductor is thinking and no worker is working. |
| `bow` | Once, for at most 1.2 seconds, when the last working worker ends `done`. The GUI's built-in figure takes 3.2 seconds over it. |
| `asleep` | After 5 minutes without activity; any activity wakes him. |

Frames are at most 16 cells wide and an animation has at most 16 frames. Each animation's frames share one width, but animations may differ: the shorter ones are padded on the right with spaces, so the line never shifts. A frame with any non-ASCII character needs `asciiFrames` of the same count and widths. At motion `calm` he moves only while conducting, thinking or bowing; `full` adds the blink and the drifting z's; at `off` he is a still face whose pose follows the state. The web GUI draws the built-in mascot as a vector figure; a theme that defines its own mascot frames is shown as that text in both the terminal and the GUI.

#### Scene

The scene is used at motion `full`. It is built from these parts, all optional:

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

#### Limits

A file is at most 256 KB. A theme has at most 16 layers, 8 effects, 8 actor sprites and 4 visitors. A sprite is at most 60 by 16 cells and 16 frames. A mascot animation is at most 16 cells wide and 16 frames. Every character in art, frames and glyphs must be printable and one cell wide: control characters (including ESC), combining marks, emoji and East Asian wide or fullwidth characters are rejected, which is what stops a theme from sending escape codes or breaking alignment. Characters of ambiguous width such as `●` and `°` are allowed.
