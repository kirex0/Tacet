/**
 * `tacet theme list | check <file> | new <id> | preview <id|file>`: tools for people writing their own themes.
 * Output goes through `io.out` so tests can read it; only `preview` touches the terminal.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { detectCapabilities } from "../theme/detect.js";
import { resolveTheme, type ResolvedScene } from "../theme/resolve.js";
import { createScene, gridText, type SceneWorker } from "../theme/scene.js";
import { DISPLAY_STATES, MASCOT_ANIMATIONS, parseTheme, type Animation, type ThemeFile } from "../theme/schema.js";
import { ThemeStore, userThemesDir } from "../theme/store.js";

export interface ThemeIo { out: (line: string) => void; cwd: string; userDir?: string }

const USAGE = [
  "Usage:",
  "  tacet theme list                 every theme, where it comes from, and any that failed to load",
  "  tacet theme check <file>         validate a theme file and show its animations and scene",
  "  tacet theme new <id>             write a starter theme to ~/.tacet/themes/<id>.json",
  "  tacet theme preview <id|file>    play the scene full screen until a key is pressed",
];

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
// Windows refuses these as file names (with or without an extension), so a theme made here would not travel.
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const SOURCE_LABEL = { builtin: "built-in", user: "yours", project: "this project" } as const;
const CHECK_COLUMNS = 78;
const CHECK_ROWS = 8;
const CHECK_MS = 6000;

// Two running and one waiting is enough to see an actor move and one hold still.
const PRETEND: SceneWorker[] = [
  { id: "w1", taskId: "T-1", state: "running" },
  { id: "w2", taskId: "T-2", state: "running" },
  { id: "w3", taskId: "T-3", state: "waiting" },
];

function openStore(io: ThemeIo): ThemeStore {
  return new ThemeStore({ userDir: io.userDir ?? userThemesDir(), projectDir: join(io.cwd, ".tacet", "themes") });
}

function list(io: ThemeIo): number {
  const store = openStore(io);
  try {
    const entries = store.list();
    const width = Math.max(...entries.map((e) => e.id.length), 2);
    for (const e of entries.filter((x) => x.file)) {
      io.out([e.id.padEnd(width), e.name, SOURCE_LABEL[e.source], e.modes.join("/"), ...(e.hasScene ? ["scene"] : [])].join("  "));
    }
    for (const e of entries.filter((x) => x.problems)) {
      const first = e.problems?.[0];
      const what = first ? `${first.path}: ${first.message}` : "unknown problem";
      const more = e.problems && e.problems.length > 1 ? ` (and ${e.problems.length - 1} more)` : "";
      if (!e.file) io.out(`${e.id}.json could not be loaded: ${what}${more}`);
      else if (e.brokenSource === e.source) io.out(`your ${e.id}.json could not be loaded: ${what}${more}; using the last good version`);
      else io.out(`${SOURCE_LABEL[e.brokenSource ?? e.source]} ${e.id}.json could not be loaded: ${what}${more}; using the ${SOURCE_LABEL[e.source]} one`);
    }
    return 0;
  } finally {
    store.close();
  }
}

function frameLine(path: string, anim: Animation): string {
  return `${path}  ${anim.frames.map((f) => `[${f}]`).join("")}`;
}

function check(args: string[], io: ThemeIo): number {
  const file = args[0];
  if (!file) {
    io.out("tacet theme check needs a file: tacet theme check <file>");
    return 2;
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    io.out(`cannot read ${file}`);
    return 2;
  }
  const { theme, errors, warnings } = parseTheme(basename(file).replace(/\.json$/, ""), text);
  io.out(errors.length === 0 ? "ok" : "");
  for (const e of errors) io.out(`error ${e.path}: ${e.message}`);
  for (const w of warnings) io.out(`warning ${w.path}: ${w.message}`);
  if (!theme) return 1;

  io.out("");
  io.out(frameLine("motion.thinking", theme.motion.thinking));
  for (const state of DISPLAY_STATES) io.out(frameLine(`motion.worker.${state}`, theme.motion.worker[state]));
  for (const kind of ["done", "failed"] as const) {
    const anim = theme.motion.finish?.[kind];
    if (anim) io.out(frameLine(`motion.finish.${kind}`, anim));
  }
  for (const name of MASCOT_ANIMATIONS) {
    const anim = theme.mascot?.[name];
    if (anim) io.out(frameLine(`mascot.${name}`, anim));
  }
  if (theme.scene) {
    // Unicode art is shown as written; ASCII mode is previewed by `tacet theme preview` under TACET_ASCII=1.
    const resolved = resolveTheme("check", theme, { mode: theme.colors.dark ? "dark" : "light", caps: { depth: "none", ascii: false } });
    if (resolved.scene) {
      const scene = createScene(resolved.scene, { columns: CHECK_COLUMNS, rows: CHECK_ROWS }, 1);
      scene.tick(CHECK_MS, PRETEND);
      io.out("");
      io.out(`scene after ${CHECK_MS / 1000} seconds, ${CHECK_COLUMNS} x ${CHECK_ROWS}:`);
      for (const line of gridText(scene.draw()).split("\n")) io.out(line);
    }
  }
  return errors.length === 0 ? 0 : 1;
}

/** The tacet theme's look with a scene small enough to read in one screen of JSON. */
function starter(id: string): ThemeFile {
  const base = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "themes", "tacet.json"), "utf8")) as ThemeFile;
  const { colors, ansi16, borders, glyphs, glyphsAscii, motion } = base;
  return {
    tacetTheme: 1,
    name: id,
    description: "Edit me. Run `tacet theme check` to see your changes.",
    colors,
    ...(ansi16 ? { ansi16 } : {}),
    borders,
    ...(glyphs ? { glyphs } : {}),
    ...(glyphsAscii ? { glyphsAscii } : {}),
    motion,
    scene: {
      layers: [{ art: ["_.-'-._.-'-._.-'-._"], color: "textFaint", place: "bottom", repeat: "tile" }],
      effects: [{ type: "rise", glyphs: ".oO", color: "accent2", density: 0.2, speed: 3 }],
      actors: { path: "swim", label: true, sprites: [{ art: ["><>"], left: { art: ["<><"] }, color: "accent" }], leave: { done: "dart", failed: "sink" } },
    },
  };
}

function create(args: string[], io: ThemeIo): number {
  const id = args[0];
  if (!id) {
    io.out("tacet theme new needs a name: tacet theme new <id>");
    return 2;
  }
  if (!ID.test(id)) {
    io.out(`"${id}" is not a valid theme id; use lower-case letters, digits and hyphens, at most 40 characters`);
    return 1;
  }
  if (DEVICE_NAME.test(id)) {
    io.out(`"${id}" is a reserved name on Windows; choose another id`);
    return 1;
  }
  const dir = io.userDir ?? userThemesDir();
  const path = join(dir, `${id}.json`);
  if (existsSync(path)) {
    io.out(`${path} already exists; choose another id or remove it first`);
    return 1;
  }
  mkdirSync(dir, { recursive: true });
  // "wx" fails if the file appeared since the check above, so a second run never overwrites.
  try {
    writeFileSync(path, `${JSON.stringify(starter(id), null, 2)}\n`, { flag: "wx" });
  } catch {
    io.out(`${path} already exists; choose another id or remove it first`);
    return 1;
  }
  io.out(path);
  io.out(`Check it with: tacet theme check ${path}`);
  io.out(`Choose it in Tacet with: /theme ${id}`);
  return 0;
}

/** Finds a theme by file path or by id. */
function load(target: string, io: ThemeIo): { id: string; theme: ThemeFile } | string {
  if (target.endsWith(".json") || existsSync(target)) {
    let text: string;
    try {
      text = readFileSync(target, "utf8");
    } catch {
      return `cannot read ${target}`;
    }
    const id = basename(target).replace(/\.json$/, "");
    const { theme, errors } = parseTheme(id, text);
    return theme ? { id, theme } : `${target} has errors; run: tacet theme check ${target}${errors[0] ? ` (${errors[0].path}: ${errors[0].message})` : ""}`;
  }
  const store = openStore(io);
  try {
    const entry = store.list().find((e) => e.id === target);
    return entry?.file ? { id: entry.id, theme: entry.file } : `no theme named "${target}"`;
  } finally {
    store.close();
  }
}

async function preview(args: string[], io: ThemeIo): Promise<number> {
  const target = args[0];
  if (!target) {
    io.out("tacet theme preview needs a theme: tacet theme preview <id|file>");
    return 2;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    io.out("tacet theme preview needs an interactive terminal");
    return 2;
  }
  const found = load(target, io);
  if (typeof found === "string") {
    io.out(found);
    return 1;
  }
  const resolved = resolveTheme(found.id, found.theme, { mode: "dark", caps: detectCapabilities(process.env, process.platform) });
  if (!resolved.scene) {
    io.out(`${found.id} has no scene`);
    return 1;
  }
  await playScene(resolved.scene);
  return 0;
}

const CYCLE: SceneWorker["state"][] = ["running", "waiting", "done"];
const CYCLE_MS = 5000;
const FRAME_MS = 125;

async function playScene(sceneDef: ResolvedScene): Promise<void> {
  const [{ render, Box, Text, useApp, useInput }, { createElement, useEffect, useRef, useState }, { GridRows }] = await Promise.all([import("ink"), import("react"), import("../tui/scene.js")]);

  function Preview() {
    const { exit } = useApp();
    const columns = process.stdout.columns ?? 80;
    const rows = Math.max(4, (process.stdout.rows ?? 24) - 1);
    const scene = useRef(createScene(sceneDef, { columns, rows }, 1));
    const clock = useRef(0);
    const [grid, setGrid] = useState(() => scene.current.draw());
    useInput(() => exit());
    useEffect(() => {
      scene.current.resize({ columns, rows });
    }, [columns, rows]);
    useEffect(() => {
      const timer = setInterval(() => {
        clock.current += FRAME_MS;
        // Four workers a quarter of a cycle apart, so something is always arriving or leaving.
        const workers = [0, 1, 2, 3].map((i): SceneWorker => ({ id: `w${i}`, taskId: `T-${i + 1}`, state: CYCLE[Math.floor(((clock.current + (i * CYCLE_MS * CYCLE.length) / 4) / CYCLE_MS) % CYCLE.length)]! }));
        scene.current.tick(FRAME_MS, workers);
        setGrid(scene.current.draw());
      }, FRAME_MS);
      return () => clearInterval(timer);
    }, []);
    return createElement(Box, { flexDirection: "column" }, createElement(GridRows, { grid }), createElement(Text, { dimColor: true }, "press any key to stop"));
  }

  const app = render(createElement(Preview), { exitOnCtrlC: true, incrementalRendering: true, maxFps: 15 });
  await app.waitUntilExit();
}

export async function runThemeCommand(args: string[], io: ThemeIo): Promise<number> {
  const [sub, ...rest] = args;
  switch (sub) {
    case "list":
      return list(io);
    case "check":
      return check(rest, io);
    case "new":
      return create(rest, io);
    case "preview":
      return preview(rest, io);
    default:
      for (const line of USAGE) io.out(line);
      return 2;
  }
}
