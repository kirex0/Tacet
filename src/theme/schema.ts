/**
 * The theme file format and its checks. Pure: the GUI imports this file, so it uses no Node APIs.
 *
 * A theme is data a user can write, so everything that reaches a terminal or the page is checked
 * here: no escape codes, no characters that break alignment, bounded sizes.
 */
import { z } from "zod";

export const ROLES = ["bg", "surface", "raised", "border", "borderStrong", "text", "textMuted", "textFaint", "accent", "success", "warning", "danger", "accent2"] as const;
export type Role = (typeof ROLES)[number];
export const DISPLAY_STATES = ["starting", "running", "waiting", "stopping", "idle", "done", "failed", "stopped"] as const;
export type DisplayState = (typeof DISPLAY_STATES)[number];
export type GlyphKey = "prompt" | "bullet" | "separator" | "planDone" | "planDoing" | "planTodo" | "more";
export interface Animation { frames: string[]; asciiFrames?: string[]; interval?: number }
export const MASCOT_ANIMATIONS = ["waiting", "blink", "conducting", "thinking", "bow", "asleep"] as const;
export type MascotAnimation = (typeof MASCOT_ANIMATIONS)[number];
export interface MascotFile extends Partial<Record<MascotAnimation, Animation>> { color?: Role }
export interface Sprite { art?: string[]; frames?: string[][]; interval?: number; mask?: string[]; color?: string; left?: Sprite }
export interface Layer extends Sprite { place: "top" | "bottom"; offset?: number; repeat: "once" | "tile" | "scatter"; align?: "left" | "center" | "right"; gap?: [number, number]; minHeight?: number; scroll?: number }
export interface Effect { type: "rise" | "fall" | "twinkle" | "waves"; glyphs?: string; pattern?: string; row?: "top" | "bottom"; color?: string; density?: number; speed?: number; slant?: -1 | 0 | 1; drift?: boolean; span?: [number, number]; area?: [number, number] }
export type Leave = "dart" | "sink" | "fly" | "fall" | "fade";
export interface SceneFile { palette?: Record<string, string | { dark: string; light: string }>; layers?: Layer[]; effects?: Effect[]; actors?: { path: "swim" | "walk" | "float" | "still"; label?: boolean; sprites: Sprite[]; leave?: { done?: Leave; failed?: Leave } }; visitors?: Array<{ sprite: Sprite; path: "cross" | "rise" | "fall"; from?: "left" | "right" | "either"; every: [number, number] }>; celebrate?: { sprite: Sprite; path: "cross" | "rise" | "fall"; count: number } }
export interface ThemeFile { tacetTheme: 1; name: string; description?: string; author?: string; colors: { dark?: Record<string, string>; light?: Record<string, string> }; ansi16?: Partial<Record<Role, string>>; borders: "single" | "round" | "double" | "heavy" | "ascii"; glyphs?: Partial<Record<GlyphKey, string>>; glyphsAscii?: Partial<Record<GlyphKey, string>>; motion: { thinking: Animation; worker: Record<DisplayState, Animation>; finish?: { done?: Animation; failed?: Animation } }; mascot?: MascotFile; scene?: SceneFile }
export interface ThemeProblem { path: string; message: string }

const MAX_BYTES = 256 * 1024;
const MAX_LAYERS = 16;
const MAX_EFFECTS = 8;
const MAX_ACTOR_SPRITES = 8;
const MAX_VISITORS = 4;
const MAX_SPRITE_WIDTH = 60;
const MAX_SPRITE_HEIGHT = 16;
const MAX_SPRITE_FRAMES = 16;
const MAX_FRAME_WIDTH = 8;
const MAX_MASCOT_WIDTH = 16;
const MAX_MASCOT_FRAMES = 16;
const MAX_GLYPH_WIDTH = 4;
const MAX_NAME = 60;
const MAX_DESCRIPTION = 200;
const MAX_AUTHOR = 60;
const MIN_INTERVAL = 80;
const DEFAULT_INTERVAL = 200;
const MAX_FINISH_MS = 1200;
// A celebration is count copies in under two seconds; this only stops a file asking for a million.
const MAX_CELEBRATE = 50;

const ANSI_NAMES = new Set(["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"]);
const HEX = /^#[0-9a-fA-F]{6}$/;
const isColor = (v: string) => HEX.test(v) || ANSI_NAMES.has(v) || v === "default";
const isRole = (v: string): v is Role => (ROLES as readonly string[]).includes(v);
const hex = (cp: number) => cp.toString(16);

// East Asian Wide and Fullwidth blocks; ambiguous width (● °) is deliberately not here.
const WIDE: Array<[number, number]> = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff],
  [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe6f], [0xff00, 0xff60],
  [0xffe0, 0xffe6], [0x20000, 0x3fffd],
  // Wide symbols outside the emoji blocks.
  [0x231a, 0x231b], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3], [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653],
  [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1], [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce],
  [0x26d4, 0x26d4], [0x26ea, 0x26ea], [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705],
  [0x270a, 0x270b], [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0xfe10, 0xfe19],
];

/** A character problem ("control character U+1b"), or null when every character is printable and one cell wide. */
export function charProblem(text: string): string | null {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const u = `U+${hex(cp)}`;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return `control character ${u}`;
    if (cp >= 0x300 && cp <= 0x36f) return `combining mark ${u}`;
    if (cp === 0xfe0f) return `variation selector ${u}`;
    // Bidi overrides and line separators can reorder or split a line without being visible.
    if ((cp >= 0x200b && cp <= 0x200f) || (cp >= 0x2028 && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x206f) || cp === 0xfeff) return `zero-width or invisible character ${u}`;
    if (cp >= 0x1f000) return `emoji or symbol ${u}`;
    if (WIDE.some(([lo, hi]) => cp >= lo && cp <= hi)) return `wide character ${u}`;
  }
  return null;
}

const cells = (s: string) => [...s].length;
const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(color: string): number {
  if (!HEX.test(color)) throw new RangeError(`not a #rrggbb colour: ${color}`);
  const n = parseInt(color.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
/** WCAG ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const colour = z.string().refine(isColor, { message: "must be #rrggbb, an ANSI colour name such as brightBlue, or default" });
// A { dark, light } pair in a scene palette may name a role, so the colour follows whatever colours are chosen.
const sceneColour = z.union([colour, z.enum(ROLES)]);
const interval = z.number().min(MIN_INTERVAL, { message: `interval must be at least ${MIN_INTERVAL} ms` });
const unit = z.number().min(0).max(1);
const range = z.tuple([z.number().min(0), z.number().min(0)]);
const fraction = z.tuple([unit, unit]);

const animation = z.strictObject({ frames: z.array(z.string()).min(1), asciiFrames: z.array(z.string()).optional(), interval: interval.optional() });
// accent2 is optional; every other role is required in a set that is present.
const roles = z.strictObject(Object.fromEntries(ROLES.map((r) => [r, r === "accent2" ? colour.optional() : colour])));
const glyphs = z.strictObject(Object.fromEntries(["prompt", "bullet", "separator", "planDone", "planDoing", "planTodo", "more"].map((k) => [k, z.string().optional()])));

// The art for moving left is one level deep: a left sprite has no left of its own, so nothing here recurses.
const leftShape = { art: z.array(z.string()).optional(), frames: z.array(z.array(z.string())).optional(), interval: interval.optional(), mask: z.array(z.string()).optional(), color: z.string().optional() };
const leftSprite = z.strictObject(leftShape);
const spriteShape = { ...leftShape, left: leftSprite.optional() };
const sprite: z.ZodType<Sprite> = z.strictObject(spriteShape);
const path3 = z.enum(["cross", "rise", "fall"]);
const leave = z.enum(["dart", "sink", "fly", "fall", "fade"]);

const themeSchema = z.strictObject({
  tacetTheme: z.literal(1),
  name: z.string().min(1).max(MAX_NAME),
  description: z.string().max(MAX_DESCRIPTION).optional(),
  author: z.string().max(MAX_AUTHOR).optional(),
  colors: z.strictObject({ dark: roles.optional(), light: roles.optional() }),
  ansi16: z.strictObject(Object.fromEntries(ROLES.map((r) => [r, z.string().refine((v) => ANSI_NAMES.has(v), { message: "must be an ANSI colour name such as brightBlue" }).optional()]))).optional(),
  borders: z.enum(["single", "round", "double", "heavy", "ascii"]),
  glyphs: glyphs.optional(),
  glyphsAscii: glyphs.optional(),
  motion: z.strictObject({
    thinking: animation,
    worker: z.strictObject(Object.fromEntries(DISPLAY_STATES.map((s) => [s, animation])) as Record<DisplayState, typeof animation>),
    finish: z.strictObject({ done: animation.optional(), failed: animation.optional() }).optional(),
  }),
  mascot: z.strictObject({ color: z.enum(ROLES).optional(), ...(Object.fromEntries(MASCOT_ANIMATIONS.map((a) => [a, animation.optional()])) as Record<MascotAnimation, z.ZodOptional<typeof animation>>) }).optional(),
  scene: z
    .strictObject({
      palette: z.record(z.string(), z.union([z.string(), z.strictObject({ dark: sceneColour, light: sceneColour })])).optional(),
      layers: z
        .array(
          z.strictObject({
            ...spriteShape,
            place: z.enum(["top", "bottom"]),
            offset: z.number().int().min(0).optional(),
            repeat: z.enum(["once", "tile", "scatter"]),
            align: z.enum(["left", "center", "right"]).optional(),
            gap: range.optional(),
            minHeight: z.number().int().min(1).optional(),
            scroll: z.number().optional(),
          }),
        )
        .optional(),
      effects: z
        .array(
          z.strictObject({
            type: z.enum(["rise", "fall", "twinkle", "waves"]),
            glyphs: z.string().optional(),
            pattern: z.string().optional(),
            row: z.enum(["top", "bottom"]).optional(),
            color: z.string().optional(),
            density: unit.optional(),
            speed: z.number().min(0).optional(),
            slant: z.union([z.literal(-1), z.literal(0), z.literal(1)]).optional(),
            drift: z.boolean().optional(),
            span: fraction.optional(),
            area: fraction.optional(),
          }),
        )
        .optional(),
      actors: z
        .strictObject({
          path: z.enum(["swim", "walk", "float", "still"]),
          label: z.boolean().optional(),
          sprites: z.array(sprite),
          leave: z.strictObject({ done: leave.optional(), failed: leave.optional() }).optional(),
        })
        .optional(),
      visitors: z.array(z.strictObject({ sprite, path: path3, from: z.enum(["left", "right", "either"]).optional(), every: range })).optional(),
      celebrate: z.strictObject({ sprite, path: path3, count: z.number().int().min(1).max(MAX_CELEBRATE) }).optional(),
    })
    .optional(),
});

const show = (path: ReadonlyArray<PropertyKey>) => path.reduce<string>((out, p) => (typeof p === "number" ? `${out}[${p}]` : out ? `${out}.${String(p)}` : String(p)), "");

// Problems repeat file content (JSON error text, unknown key names, bad values) and reach a terminal, so
// nothing that could move the cursor, recolour the screen or reorder a line survives into a message.
const UNSAFE_IN_MESSAGE = /[\x00-\x1f\x7f-\x9f\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}]/gu;
const plain = (text: string) => text.replace(UNSAFE_IN_MESSAGE, "");

type ParseResult = { theme?: ThemeFile; errors: ThemeProblem[]; warnings: ThemeProblem[] };

/** Never throws, whatever the file holds: the worst a file can do is be refused with one problem. */
export function parseTheme(id: string, text: string): ParseResult {
  let result: ParseResult;
  try {
    result = parseThemeUnchecked(id, text);
  } catch (e) {
    result = { errors: [{ path: "file", message: `could not be checked: ${e instanceof Error ? e.message : String(e)}` }], warnings: [] };
  }
  const tidy = (list: ThemeProblem[]) => list.map((p) => ({ path: plain(p.path), message: plain(p.message) }));
  return { ...result, errors: tidy(result.errors), warnings: tidy(result.warnings) };
}

/** A left sprite may not have a left of its own. Looks only at the raw JSON, one level, so no file can make it recurse. */
function leftDepthProblems(raw: Record<string, unknown>, err: (path: string, message: string) => void): void {
  const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
  const scene = obj(raw.scene);
  if (!scene) return;
  const check = (path: string, value: unknown) => {
    const s = obj(value);
    const left = obj(s?.left);
    if (left && "left" in left) err(`${path}.left.left`, "a left sprite cannot have a left of its own");
  };
  const each = (path: string, list: unknown, pick: (item: unknown) => unknown = (x) => x) => {
    if (Array.isArray(list)) list.forEach((item, i) => check(`${path}[${i}]`, pick(item)));
  };
  each("scene.layers", scene.layers);
  each("scene.actors.sprites", obj(scene.actors)?.sprites);
  each("scene.visitors", scene.visitors, (v) => obj(v)?.sprite);
  check("scene.celebrate.sprite", obj(scene.celebrate)?.sprite);
}

function parseThemeUnchecked(id: string, text: string): ParseResult {
  const errors: ThemeProblem[] = [];
  const warnings: ThemeProblem[] = [];
  const err = (path: string, message: string) => errors.push({ path, message });
  const warn = (path: string, message: string) => warnings.push({ path, message });

  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) err("id", `"${id}" is not a valid theme id; use lower-case letters, digits and hyphens, at most 40 characters`);
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_BYTES) {
    err("file", `file is ${Math.ceil(bytes / 1024)} KB; a theme may be at most 256 KB`);
    return { errors, warnings };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    err("file", `not valid JSON: ${(e as Error).message}`);
    return { errors, warnings };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    err("file", "a theme file must be a JSON object");
    return { errors, warnings };
  }
  const version = (raw as { tacetTheme?: unknown }).tacetTheme;
  if (typeof version === "number" && version > 1) {
    err("tacetTheme", `this theme is format ${version}; it needs a newer version of Tacet`);
    return { errors, warnings };
  }

  leftDepthProblems(raw as Record<string, unknown>, err);
  if (errors.length > 0) return { errors, warnings };

  // The schema is strict so that unknown keys show up as issues; they are warnings, and are
  // removed from the result so a later version's additions never reach the engine.
  const parsed = themeSchema.safeParse(raw);
  const data = structuredClone(raw) as Record<string, unknown>;
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      if (issue.code === "unrecognized_keys") {
        let node: unknown = data;
        for (const step of issue.path) node = (node as Record<PropertyKey, unknown> | undefined)?.[step];
        for (const key of issue.keys) {
          warn(show([...issue.path, key]), "unknown key, ignored");
          if (node && typeof node === "object") delete (node as Record<string, unknown>)[key];
        }
      } else {
        err(show(issue.path) || "file", issue.message);
      }
    }
  }
  if (errors.length > 0) return { errors, warnings };

  const theme = data as unknown as ThemeFile;
  checkColors(theme, err, warn);
  checkText(theme, err);
  checkGlyphs(theme, err);
  checkMotion(theme, err, warn);
  if (theme.mascot) checkMascot(theme.mascot, err, warn);
  if (theme.scene) checkScene(theme.scene, err);
  return errors.length > 0 ? { errors, warnings } : { theme, errors, warnings };
}

type Report = (path: string, message: string) => void;

const CONTRAST_MIN: Partial<Record<Role, number>> = { text: 7, textMuted: 4.5, textFaint: 3, accent: 3, success: 3, warning: 3, danger: 3, accent2: 3 };

/** Roles in one colour set that are hard to read against its background. Only #rrggbb values can be measured. */
export function contrastProblems(set: Partial<Record<Role, string>> | undefined): Array<{ role: Role; ratio: number; min: number }> {
  const bg = set?.bg;
  if (!set || !bg || !HEX.test(bg)) return [];
  const out: Array<{ role: Role; ratio: number; min: number }> = [];
  for (const [role, min] of Object.entries(CONTRAST_MIN) as Array<[Role, number]>) {
    const value = set[role];
    if (!value || !HEX.test(value)) continue;
    const ratio = contrast(value, bg);
    if (ratio < min) out.push({ role, ratio, min });
  }
  return out;
}

function checkColors(theme: ThemeFile, err: Report, warn: Report): void {
  if (!theme.colors.dark && !theme.colors.light) err("colors", "needs a dark set, a light set, or both");
  for (const mode of ["dark", "light"] as const) {
    for (const { role, ratio, min } of contrastProblems(theme.colors[mode])) warn(`colors.${mode}.${role}`, `${role} has contrast ${ratio.toFixed(2)}:1 against bg; aim for at least ${min}:1`);
  }
}

function checkText(theme: ThemeFile, err: Report): void {
  for (const key of ["name", "description", "author"] as const) {
    const value = theme[key];
    const bad = value === undefined ? null : charProblem(value);
    if (bad) err(key, bad);
  }
}

function checkGlyphs(theme: ThemeFile, err: Report): void {
  for (const group of ["glyphs", "glyphsAscii"] as const) {
    for (const [key, value] of Object.entries(theme[group] ?? {})) {
      const path = `${group}.${key}`;
      const bad = charProblem(value);
      if (bad) err(path, bad);
      else if (cells(value) > MAX_GLYPH_WIDTH) err(path, `a glyph is at most ${MAX_GLYPH_WIDTH} cells; this is ${cells(value)}`);
      else if (group === "glyphsAscii" && !isAscii(value)) err(path, "an ASCII glyph may only use printable ASCII characters");
    }
  }
}

function checkAnimation(path: string, anim: Animation, width: { value?: number; label: string }, err: Report, maxWidth = MAX_FRAME_WIDTH): void {
  let clean = true;
  anim.frames.forEach((frame, i) => {
    const bad = charProblem(frame);
    if (bad) {
      err(`${path}.frames[${i}]`, bad);
      clean = false;
    }
  });
  anim.asciiFrames?.forEach((frame, i) => {
    if (!isAscii(frame)) {
      err(`${path}.asciiFrames[${i}]`, "asciiFrames may only use printable ASCII characters");
      clean = false;
    }
  });
  if (!clean) return;

  const first = cells(anim.frames[0]!);
  width.value ??= first;
  const bad = anim.frames.find((f) => cells(f) !== width.value);
  if (bad !== undefined) err(path, `every frame must be ${width.value} cells wide (${width.label}); found one ${cells(bad)} wide`);
  else if (width.value > maxWidth) err(path, `frames are ${width.value} cells wide; at most ${maxWidth}`);

  if (anim.asciiFrames) {
    if (anim.asciiFrames.length !== anim.frames.length) err(`${path}.asciiFrames`, `needs ${anim.frames.length} entries to match frames; has ${anim.asciiFrames.length}`);
    else if (anim.asciiFrames.some((f) => cells(f) !== width.value)) err(`${path}.asciiFrames`, `every ASCII frame must be ${width.value} cells wide, like frames`);
  } else if (anim.frames.some((f) => !isAscii(f))) {
    err(path, "frames use non-ASCII characters, so asciiFrames is required");
  }
}

function checkMotion(theme: ThemeFile, err: Report, warn: Report): void {
  const { thinking, worker, finish } = theme.motion;
  checkAnimation("motion.thinking", thinking, { label: "the width of the thinking frames" }, err);
  // One width for every worker and finish frame, so a row never shifts when its state changes.
  const shared = { label: "the width of the first worker frame" } as { value?: number; label: string };
  for (const state of DISPLAY_STATES) checkAnimation(`motion.worker.${state}`, worker[state], shared, err);
  for (const kind of ["done", "failed"] as const) {
    const anim = finish?.[kind];
    if (!anim) continue;
    const path = `motion.finish.${kind}`;
    checkAnimation(path, anim, shared, err);
    const ms = anim.frames.length * (anim.interval ?? DEFAULT_INTERVAL);
    if (ms > MAX_FINISH_MS) warn(path, `plays for ${ms} ms; only the first ${MAX_FINISH_MS} ms are used`);
  }
}

// Each animation has its own width: the resolver pads them to the widest, so the line never shifts.
function checkMascot(mascot: MascotFile, err: Report, warn: Report): void {
  for (const name of MASCOT_ANIMATIONS) {
    const anim = mascot[name];
    if (!anim) continue;
    const path = `mascot.${name}`;
    if (anim.frames.length > MAX_MASCOT_FRAMES) {
      err(path, `at most ${MAX_MASCOT_FRAMES} frames; this has ${anim.frames.length}`);
      continue;
    }
    checkAnimation(path, anim, { label: "the width of the first frame" }, err, MAX_MASCOT_WIDTH);
    const ms = anim.frames.length * (anim.interval ?? DEFAULT_INTERVAL);
    if (name === "bow" && ms > MAX_FINISH_MS) warn(path, `plays for ${ms} ms; only the first ${MAX_FINISH_MS} ms are used`);
  }
}

function checkScene(scene: SceneFile, err: Report): void {
  const palette = scene.palette ?? {};
  for (const [key, value] of Object.entries(palette)) {
    if (cells(key) !== 1 || charProblem(key) || key === " ") err(`scene.palette.${key}`, "a palette key is one visible character");
    if (typeof value === "string" && !isColor(value) && !isRole(value)) err(`scene.palette.${key}`, "must be a role name, a colour, or a { dark, light } pair");
  }
  const checkColour = (path: string, value: string | undefined) => {
    if (value === undefined || isRole(value) || isColor(value) || (value in palette && cells(value) === 1)) return;
    err(path, `"${value}" is not a palette letter, a role name or a colour`);
  };

  const checkSprite = (path: string, s: Sprite): void => {
    checkColour(`${path}.color`, s.color);
    if (s.left) checkSprite(`${path}.left`, s.left);
    if ((s.art === undefined) === (s.frames === undefined)) return err(path, "a sprite needs exactly one of art or frames");
    const list = s.art ? [s.art] : s.frames!;
    if (list.length === 0) return err(path, "a sprite needs at least one frame");
    if (list.length > MAX_SPRITE_FRAMES) return err(path, `a sprite has at most ${MAX_SPRITE_FRAMES} frames; this has ${list.length}`);
    if (list.some((f) => f.length === 0 || f.length > MAX_SPRITE_HEIGHT)) return err(path, `a sprite frame needs 1 to ${MAX_SPRITE_HEIGHT} lines`);
    let clean = true;
    list.forEach((lines, f) =>
      lines.forEach((line, row) => {
        const bad = charProblem(line);
        if (bad) {
          err(`${path}.${s.art ? "art" : `frames[${f}]`}[${row}]`, bad);
          clean = false;
        }
      }),
    );
    if (!clean) return;
    const size = (lines: string[]) => ({ w: lines.reduce((m, l) => Math.max(m, cells(l)), 0), h: lines.length });
    const base = size(list[0]!);
    if (list.some((f) => size(f).w !== base.w || size(f).h !== base.h)) return err(path, "all frames of a sprite must be the same size");
    if (base.w > MAX_SPRITE_WIDTH || base.h > MAX_SPRITE_HEIGHT) return err(path, `a sprite is at most ${MAX_SPRITE_WIDTH} x ${MAX_SPRITE_HEIGHT} cells; this is ${base.w} x ${base.h}`);

    if (!s.mask) return;
    const art = list[0]!;
    if (s.mask.length !== art.length) return err(`${path}.mask`, `mask has ${s.mask.length} lines; the art has ${art.length}`);
    for (const [row, line] of s.mask.entries()) {
      if (cells(line) !== cells(art[row]!)) return err(`${path}.mask`, `mask line ${row + 1} is ${cells(line)} cells; the art line is ${cells(art[row]!)}`);
      for (const letter of line) if (letter !== " " && !(letter in palette)) return err(`${path}.mask`, `mask letter "${letter}" is not in the palette`);
    }
  };

  if (scene.layers) {
    if (scene.layers.length > MAX_LAYERS) err("scene.layers", `at most ${MAX_LAYERS} layers; this has ${scene.layers.length}`);
    scene.layers.forEach((layer, i) => {
      checkSprite(`scene.layers[${i}]`, layer);
      if (layer.gap && layer.gap[0] > layer.gap[1]) err(`scene.layers[${i}].gap`, "gap is [min, max] and min must not exceed max");
    });
  }
  if (scene.effects) {
    if (scene.effects.length > MAX_EFFECTS) err("scene.effects", `at most ${MAX_EFFECTS} effects; this has ${scene.effects.length}`);
    scene.effects.forEach((fx, i) => {
      checkColour(`scene.effects[${i}].color`, fx.color);
      for (const key of ["glyphs", "pattern"] as const) {
        const bad = fx[key] === undefined ? null : charProblem(fx[key]);
        if (bad) err(`scene.effects[${i}].${key}`, bad);
      }
      for (const key of ["span", "area"] as const) {
        const r = fx[key];
        if (r && r[0] > r[1]) err(`scene.effects[${i}].${key}`, `${key} is [from, to] and from must not exceed to`);
      }
    });
  }
  if (scene.actors) {
    if (scene.actors.sprites.length > MAX_ACTOR_SPRITES) err("scene.actors.sprites", `at most ${MAX_ACTOR_SPRITES} actor sprites; this has ${scene.actors.sprites.length}`);
    if (scene.actors.sprites.length === 0) err("scene.actors.sprites", "needs at least one sprite");
    scene.actors.sprites.forEach((s, i) => checkSprite(`scene.actors.sprites[${i}]`, s));
  }
  if (scene.visitors) {
    if (scene.visitors.length > MAX_VISITORS) err("scene.visitors", `at most ${MAX_VISITORS} visitors; this has ${scene.visitors.length}`);
    scene.visitors.forEach((v, i) => {
      checkSprite(`scene.visitors[${i}].sprite`, v.sprite);
      if (v.every[0] > v.every[1]) err(`scene.visitors[${i}].every`, "every is [min, max] seconds and min must not exceed max");
    });
  }
  if (scene.celebrate) checkSprite("scene.celebrate.sprite", scene.celebrate.sprite);
}
