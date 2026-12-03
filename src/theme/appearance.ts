/**
 * The appearance settings both surfaces share, and the rules that turn them into what is drawn.
 * Pure: the GUI imports this file, so it uses no Node APIs.
 */
import { ROLES, type Role, type ThemeFile } from "./schema.js";

export type Motion = "off" | "calm" | "full";

/** Colours a person made themselves. Either mode may be missing and any role may be missing; a missing colour comes from the theme. */
export interface CustomPalette { id: string; name: string; colors: { dark?: Partial<Record<Role, string>>; light?: Partial<Record<Role, string>> } }
export const MAX_CUSTOM_PALETTES = 24;
const CUSTOM_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_PALETTE_NAME = 40;
const HEX6 = /^#[0-9a-fA-F]{6}$/;

/** Which colours are drawn: "theme" (the chosen theme's own), "from:<themeId>" (another theme's), or "custom:<id>". */
export type PaletteChoice = string;

export interface Appearance {
  theme: string;
  mode: "auto" | "dark" | "light";
  motion: Motion;
  scene: "off" | "small" | "tall";
  idleMinutes: number;
  paintBackground: boolean;
  accent: string | null;
  /** Colours are chosen apart from the theme, which is the style and animations. */
  palette: PaletteChoice;
  customPalettes: CustomPalette[];
}

export const DEFAULT_APPEARANCE: Appearance = { theme: "tacet", mode: "auto", motion: "calm", scene: "small", idleMinutes: 5, paintBackground: false, accent: null, palette: "theme", customPalettes: [] };

/** The colours in use when they are not the theme's own. ansi16 is only there when a whole theme was borrowed. */
export interface ResolvedPalette { id: PaletteChoice; name: string; colors: ThemeFile["colors"]; ansi16?: ThemeFile["ansi16"] }

export interface AppearanceState {
  appearance: Appearance;
  theme: { id: string; file: ThemeFile };
  /** Null when the colours are the theme's own. */
  palette?: ResolvedPalette | null;
}

/** A palette id is well formed; whether it points at something that exists is a separate question. */
export const isPaletteChoice = (v: unknown): v is PaletteChoice => typeof v === "string" && (v === "theme" || /^from:[a-z0-9][a-z0-9-]{0,39}$/.test(v) || /^custom:[a-z0-9][a-z0-9-]{0,39}$/.test(v));

/** Keeps only valid roles with #rrggbb values; null when the whole palette is unusable. */
export function parseCustomPalette(value: unknown): CustomPalette | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !CUSTOM_ID.test(v.id)) return null;
  const name = typeof v.name === "string" ? v.name.trim().slice(0, MAX_PALETTE_NAME) : "";
  if (name === "") return null;
  const colors: CustomPalette["colors"] = {};
  const given = typeof v.colors === "object" && v.colors !== null && !Array.isArray(v.colors) ? (v.colors as Record<string, unknown>) : {};
  for (const mode of ["dark", "light"] as const) {
    const set = given[mode];
    if (typeof set !== "object" || set === null || Array.isArray(set)) continue;
    const kept: Partial<Record<Role, string>> = {};
    for (const role of ROLES) {
      const c = (set as Record<string, unknown>)[role];
      if (typeof c === "string" && HEX6.test(c)) kept[role] = c.toLowerCase();
    }
    if (Object.keys(kept).length > 0) colors[mode] = kept;
  }
  return Object.keys(colors).length > 0 ? { id: v.id, name, colors } : null;
}

/** The palette a choice names, or null for "the theme's own" and for a choice that points at nothing that loaded. */
export function resolvePalette(appearance: Pick<Appearance, "palette" | "customPalettes">, themes: ReadonlyArray<{ id: string; name: string; file?: ThemeFile }>): ResolvedPalette | null {
  const choice = appearance.palette;
  if (choice.startsWith("from:")) {
    const t = themes.find((e) => e.id === choice.slice(5) && e.file);
    return t?.file ? { id: choice, name: t.name, colors: t.file.colors, ansi16: t.file.ansi16 } : null;
  }
  if (choice.startsWith("custom:")) {
    const p = appearance.customPalettes.find((c) => `custom:${c.id}` === choice);
    return p ? { id: choice, name: p.name, colors: p.colors } : null;
  }
  return null;
}

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed as readonly unknown[]).includes(value) ? (value as T) : fallback;

/** Stored settings are hand-editable, so each bad or missing field takes its default instead of failing the whole object. */
export function parseAppearance(value: unknown): Appearance {
  const d = DEFAULT_APPEARANCE;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ...d };
  const v = value as Record<string, unknown>;
  return {
    theme: typeof v.theme === "string" && v.theme !== "" ? v.theme : d.theme,
    mode: pick(v.mode, ["auto", "dark", "light"], d.mode),
    motion: pick(v.motion, ["off", "calm", "full"], d.motion),
    scene: pick(v.scene, ["off", "small", "tall"], d.scene),
    idleMinutes: typeof v.idleMinutes === "number" && Number.isInteger(v.idleMinutes) && v.idleMinutes >= 0 ? v.idleMinutes : d.idleMinutes,
    paintBackground: typeof v.paintBackground === "boolean" ? v.paintBackground : d.paintBackground,
    accent: typeof v.accent === "string" && HEX6.test(v.accent) ? v.accent : null,
    palette: isPaletteChoice(v.palette) ? v.palette : d.palette,
    customPalettes: parseCustomPalettes(v.customPalettes),
  };
}

/** Bad entries are dropped one by one, the list is capped, and a repeated id keeps its first entry. */
export function parseCustomPalettes(value: unknown): CustomPalette[] {
  if (!Array.isArray(value)) return [];
  const out: CustomPalette[] = [];
  for (const item of value) {
    const p = parseCustomPalette(item);
    if (p && !out.some((o) => o.id === p.id) && out.length < MAX_CUSTOM_PALETTES) out.push(p);
  }
  return out;
}

/** A reduced-motion signal beats everything but an explicit request; ssh only lowers full to calm. */
export function effectiveMotion(stored: Motion, signals: { reduced: boolean; ssh: boolean; explicit: boolean }): Motion {
  if (signals.explicit) return stored;
  if (signals.reduced) return "off";
  if (signals.ssh && stored === "full") return "calm";
  return stored;
}

/** Scenes are drawn only at full motion and only when the window has room for them. */
export function sceneRows(appearance: Appearance, motion: Motion, size: { columns: number; rows: number }): 0 | 4 | 8 {
  if (motion !== "full" || appearance.scene === "off") return 0;
  if (size.columns < 80 || size.rows < 30) return 0;
  return appearance.scene === "tall" && size.rows >= 40 ? 8 : 4;
}
