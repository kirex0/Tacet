/**
 * Turns a theme file, a mode and a terminal's abilities into ready-to-draw colours, glyphs, frames
 * and scene sprites. Pure: the terminal UI and the web GUI both call it, so it uses no Node APIs.
 */
import { resolveMascot, type ResolvedMascot } from "./mascot.js";
import { DISPLAY_STATES, ROLES, type Animation, type DisplayState, type Effect, type GlyphKey, type Layer, type Leave, type Role, type SceneFile, type Sprite, type ThemeFile } from "./schema.js";

export interface Capabilities { depth: "none" | "16" | "256" | "truecolor"; ascii: boolean }
export interface Frames { frames: string[]; interval: number }
export interface BorderChars { topLeft: string; top: string; topRight: string; left: string; right: string; bottomLeft: string; bottom: string; bottomRight: string }
export interface ResolvedSprite { frames: string[][]; interval: number; colors: Array<Array<string | undefined>>; left?: ResolvedSprite } // colors: one resolved colour per cell, same shape as a frame
export interface ResolvedScene { layers: Array<Omit<Layer, keyof Sprite> & { sprite: ResolvedSprite }>; effects: Array<Effect & { color?: string }>; actors?: { path: "swim"|"walk"|"float"|"still"; label: boolean; sprites: ResolvedSprite[]; leave: { done: Leave; failed: Leave } }; visitors: Array<{ sprite: ResolvedSprite; path: "cross"|"rise"|"fall"; from: "left"|"right"|"either"; every: [number, number] }>; celebrate?: { sprite: ResolvedSprite; path: "cross"|"rise"|"fall"; count: number } }
export interface ResolvedTheme {
  id: string; name: string; mode: "dark" | "light";
  /** A value Ink and CSS both accept, or undefined for "the terminal's own" or no colour. */
  colors: Record<Role, string | undefined>;
  /** With depth "none": which text attribute stands in for each role. */
  plain: Record<Role, "bold" | "dim" | "inverse" | "none">;
  borders: BorderChars; glyphs: Record<GlyphKey, string>;
  thinking: Frames; worker: Record<DisplayState, Frames>; finish: { done?: Frames; failed?: Frames };
  workerWidth: number; mascot: ResolvedMascot; scene?: ResolvedScene;
}

/** The fixed table the GUI uses for ANSI names; a terminal draws these from its own palette instead. */
export const ANSI_HEX: Record<string, string> = {
  black: "#000000", red: "#cd3131", green: "#0dbc79", yellow: "#e5e510", blue: "#2472c8", magenta: "#bc3fbc", cyan: "#11a8cd", white: "#e5e5e5",
  brightBlack: "#666666", brightRed: "#f14c4c", brightGreen: "#23d18b", brightYellow: "#f5f543", brightBlue: "#3b8eea", brightMagenta: "#d670d6", brightCyan: "#29b8db", brightWhite: "#ffffff",
};

// "default" has no hex, so the GUI needs something to stand in for the terminal's own colour. These are
// the built-in tacet theme's values, kept here because this file cannot read themes/tacet.json.
const GUI_DEFAULT: Record<"dark" | "light", Record<Role, string>> = {
  dark: { bg: "#000000", surface: "#141416", raised: "#1e1e21", border: "#29292e", borderStrong: "#3b3b42", text: "#f2f2f4", textMuted: "#a8a8b2", textFaint: "#74747f", accent: "#2f7df6", success: "#4fcf8b", warning: "#f0b454", danger: "#f27b6f", accent2: "#c58af9" },
  light: { bg: "#ffffff", surface: "#f3f3f5", raised: "#ffffff", border: "#e1e1e6", borderStrong: "#c9c9d1", text: "#17171b", textMuted: "#5a5a66", textFaint: "#868692", accent: "#2f7df6", success: "#1c9558", warning: "#b06f0c", danger: "#cf4a3c", accent2: "#8b3fd1" },
};

const PLAIN: Record<Role, "bold" | "dim" | "inverse" | "none"> = {
  accent: "bold", accent2: "bold", danger: "bold", warning: "bold", success: "none", text: "none", textMuted: "none", textFaint: "dim",
  border: "dim", borderStrong: "none", bg: "none", surface: "none", raised: "none",
};

const BORDERS: Record<ThemeFile["borders"], string> = { single: "┌─┐││└─┘", round: "╭─╮││╰─╯", double: "╔═╗║║╚═╝", heavy: "┏━┓┃┃┗━┛", ascii: "+-+||+-+" };
const GLYPHS: Record<GlyphKey, [string, string]> = { prompt: ["> ", "> "], bullet: ["•", "*"], separator: ["·", "-"], planDone: ["✓", "x"], planDoing: ["◐", "~"], planTodo: ["○", " "], more: ["…", "~"] };
const GLYPH_KEYS = Object.keys(GLYPHS) as GlyphKey[];

const DEFAULT_INTERVAL = 200;
const MAX_FINISH_MS = 1200;

export function modesOf(theme: ThemeFile): Array<"dark" | "light"> {
  return (["dark", "light"] as const).filter((m) => theme.colors[m] !== undefined);
}

const isHex = (v: string) => /^#[0-9a-fA-F]{6}$/.test(v);
const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);
const cells = (s: string) => [...s].length;
const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

function nearestAnsi(hex: string): string {
  const [r, g, b] = rgb(hex);
  let best = "black";
  let bestDistance = Infinity;
  for (const [name, value] of Object.entries(ANSI_HEX)) {
    const [r2, g2, b2] = rgb(value);
    const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
    if (d < bestDistance) [best, bestDistance] = [name, d];
  }
  return best;
}

function frames(anim: Animation, ascii: boolean): Frames {
  return { frames: ascii && anim.asciiFrames ? anim.asciiFrames : anim.frames, interval: anim.interval ?? DEFAULT_INTERVAL };
}

function finishFrames(anim: Animation, ascii: boolean): Frames {
  const all = frames(anim, ascii);
  return { frames: all.frames.slice(0, Math.max(1, Math.floor(MAX_FINISH_MS / all.interval))), interval: all.interval };
}

const spriteFrames = (s: Sprite): string[][] => s.frames ?? (s.art ? [s.art] : []);

// A scene with any non-ASCII cell would draw wrongly on an ASCII-only terminal, so it is dropped whole.
function sceneIsAscii(scene: SceneFile): boolean {
  const sprites: Sprite[] = [];
  const add = (s: Sprite | undefined) => {
    for (let cur = s; cur; cur = cur.left) sprites.push(cur);
  };
  scene.layers?.forEach(add);
  scene.actors?.sprites.forEach(add);
  scene.visitors?.forEach((v) => add(v.sprite));
  add(scene.celebrate?.sprite);
  const art = sprites.every((s) => spriteFrames(s).every((f) => f.every(isAscii)));
  return art && (scene.effects ?? []).every((e) => isAscii(e.glyphs ?? "") && isAscii(e.pattern ?? ""));
}

function resolveScene(scene: SceneFile, mode: "dark" | "light", colors: Record<Role, string | undefined>, convert: (value: string) => string | undefined): ResolvedScene {
  const palette = scene.palette ?? {};
  // A token is a palette letter, a role name or a colour; undefined means the text role.
  const token = (value: string | undefined): string | undefined => {
    if (value === undefined) return colors.text;
    const entry = cells(value) === 1 ? palette[value] : undefined;
    const target = entry === undefined ? value : typeof entry === "string" ? entry : entry[mode];
    return (ROLES as readonly string[]).includes(target) ? colors[target as Role] : convert(target);
  };

  const sprite = (s: Sprite): ResolvedSprite => {
    const list = spriteFrames(s);
    const fallback = token(s.color);
    const grid = (list[0] ?? []).map((line, row) => {
      const mask = [...(s.mask?.[row] ?? "")];
      return [...line].map((_, col) => {
        const letter = mask[col];
        return letter !== undefined && letter !== " " ? token(letter) : fallback;
      });
    });
    const out: ResolvedSprite = { frames: list, interval: s.interval ?? DEFAULT_INTERVAL, colors: grid };
    if (s.left) out.left = sprite(s.left);
    return out;
  };

  const out: ResolvedScene = {
    layers: (scene.layers ?? []).map((l) => ({ place: l.place, offset: l.offset, repeat: l.repeat, align: l.align, gap: l.gap, minHeight: l.minHeight, scroll: l.scroll, sprite: sprite(l) })),
    effects: (scene.effects ?? []).map((e) => ({ ...e, color: e.color === undefined ? undefined : token(e.color) })),
    visitors: (scene.visitors ?? []).map((v) => ({ sprite: sprite(v.sprite), path: v.path, from: v.from ?? (v.sprite.left ? "either" : "left"), every: v.every })),
  };
  if (scene.actors) {
    const { path, label, sprites, leave } = scene.actors;
    out.actors = { path, label: label ?? false, sprites: sprites.map(sprite), leave: { done: leave?.done ?? "fade", failed: leave?.failed ?? "fade" } };
  }
  if (scene.celebrate) out.celebrate = { sprite: sprite(scene.celebrate.sprite), path: scene.celebrate.path, count: scene.celebrate.count };
  return out;
}

export function resolveTheme(id: string, theme: ThemeFile, options: { mode: "dark" | "light"; caps: Capabilities; accent?: string | null; forGui?: boolean; palette?: { colors: ThemeFile["colors"]; ansi16?: ThemeFile["ansi16"] } | null }): ResolvedTheme {
  const { caps, forGui = false } = options;
  const ascii = caps.ascii;
  // Colours come from the palette when one is given and the theme's own otherwise. A palette that lacks a mode or a role
  // leaves the theme's colour for it, and the requested mode is never swapped for the other just because the palette has only one.
  const palette = options.palette ?? undefined;
  const has = (m: "dark" | "light") => theme.colors[m] !== undefined || palette?.colors[m] !== undefined;
  const mode = has(options.mode) ? options.mode : (["dark", "light"] as const).find(has) ?? options.mode;
  const set: Partial<Record<Role, string>> = { ...theme.colors[mode], ...palette?.colors[mode] };
  // accent2 is optional and a palette that leaves it out means "same as accent", not the theme's second accent.
  if (palette?.colors[mode] && palette.colors[mode]!.accent2 === undefined) delete set.accent2;
  // A terminal's 16-colour table belongs to whichever colours it was written for.
  const ansi16 = palette ? palette.ansi16 : theme.ansi16;

  // The override replaces accent only; accent2 follows the resolved accent when the theme gives none.
  const accent = options.accent || set.accent || "default";
  const raw = (role: Role): string => (role === "accent" ? accent : (set[role] ?? "default"));

  // The GUI always gets hex, whatever the terminal could do; a terminal gets what its depth can show.
  const convert = (value: string, role?: Role): string | undefined => {
    if (forGui) return value === "default" ? (role ? GUI_DEFAULT[mode][role] : undefined) : isHex(value) ? value : ANSI_HEX[value];
    if (caps.depth === "none" || value === "default") return undefined;
    if (caps.depth !== "16") return value;
    const themed = role && value === (set[role] ?? "") ? ansi16?.[role] : undefined;
    return themed ?? (isHex(value) ? nearestAnsi(value) : value);
  };

  const colors = {} as Record<Role, string | undefined>;
  for (const role of ROLES) colors[role] = set.accent2 === undefined && role === "accent2" ? undefined : convert(raw(role), role);
  if (set.accent2 === undefined) colors.accent2 = colors.accent;

  const border = [...BORDERS[ascii ? "ascii" : theme.borders]] as [string, string, string, string, string, string, string, string];
  const glyphs = {} as Record<GlyphKey, string>;
  for (const key of GLYPH_KEYS) glyphs[key] = ascii ? (theme.glyphsAscii?.[key] ?? GLYPHS[key][1]) : (theme.glyphs?.[key] ?? GLYPHS[key][0]);
  const worker = {} as Record<DisplayState, Frames>;
  for (const state of DISPLAY_STATES) worker[state] = frames(theme.motion.worker[state], ascii);

  const finish: ResolvedTheme["finish"] = {};
  if (theme.motion.finish?.done) finish.done = finishFrames(theme.motion.finish.done, ascii);
  if (theme.motion.finish?.failed) finish.failed = finishFrames(theme.motion.finish.failed, ascii);

  const resolved: ResolvedTheme = {
    id, name: theme.name, mode, colors, plain: { ...PLAIN },
    borders: { topLeft: border[0], top: border[1], topRight: border[2], left: border[3], right: border[4], bottomLeft: border[5], bottom: border[6], bottomRight: border[7] },
    glyphs, thinking: frames(theme.motion.thinking, ascii), worker, finish,
    workerWidth: cells(worker.starting.frames[0] ?? ""), mascot: resolveMascot(theme.mascot, ascii),
  };
  if (theme.scene && (!ascii || sceneIsAscii(theme.scene))) resolved.scene = resolveScene(theme.scene, mode, colors, (v) => convert(v));
  return resolved;
}
