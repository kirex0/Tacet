import type { Appearance } from "../../src/theme/appearance.ts";
import type { ResolvedTheme } from "../../src/theme/resolve.ts";
import type { Role } from "../../src/theme/schema.ts";

export const ACCENTS: Array<[name: string, colour: string]> = [
  ["Blue", "#2f7df6"],
  ["Teal", "#12b5a0"],
  ["Cyan", "#0fb3e0"],
  ["Orange", "#f47b20"],
  ["Pink", "#e8478f"],
  ["Lime", "#7fc41c"],
];

const HEX = /^#[0-9a-f]{6}$/i;

/** Black or white text for something drawn in this colour: the first that reads better. */
function onAccent(colour: string): string {
  if (!HEX.test(colour)) return "#ffffff";
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255) as [number, number, number];
  const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return luminance > 0.42 ? "#101014" : "#ffffff";
}

/** The variables a theme sets, in one place so the saved-paint check cannot drift from what cssVariables writes. */
export const THEME_VARIABLES = ["--bg", "--card", "--field", "--hover", "--border", "--border-strong", "--text", "--text-2", "--text-3", "--accent-base", "--accent", "--on-accent", "--green", "--green-tint", "--amber", "--amber-tint", "--red", "--red-tint", "--neutral-tint"] as const;
type VariableName = (typeof THEME_VARIABLES)[number];

const ATOM = "(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\\([0-9 ,./%]+\\)|black|white|transparent)";
const SHARE = "(?: [0-9]+(?:\\.[0-9]+)?%)?";
const COLOUR = new RegExp(`^(?:${ATOM}|color-mix\\(in srgb, ${ATOM}${SHARE}, ${ATOM}${SHARE}\\))$`);

const tint = (colour: string, percent: number) => `color-mix(in srgb, ${colour} ${percent}%, transparent)`;

/**
 * The CSS variables for a resolved theme: name to value. Pure, so it runs without a DOM.
 * A theme's accent is used as given in both modes. The light-mode darkening applies to the user's accent
 * override, and to the built-in tacet colours, whose look before themes existed was its accent darkened that way.
 * `tacetColours` says the colours drawn are tacet's own; it follows the colours chosen, not the style, and defaults to the theme's id.
 */
export function cssVariables(theme: ResolvedTheme, accentOverride: string | null, tacetColours: boolean = theme.id === "tacet"): Record<VariableName, string> {
  const c = theme.colors as Record<Role, string>;
  const light = theme.mode === "light";
  const legacyTacet = tacetColours && light;
  const accent = accentOverride ?? c.accent;
  const darkened = light && (accentOverride !== null || legacyTacet);
  return {
    "--bg": c.bg,
    "--card": c.surface,
    "--field": c.raised,
    // Between the card and its border, as far along as today's hover colours are.
    "--hover": `color-mix(in srgb, ${c.surface} ${light ? 67 : 70}%, ${c.border})`,
    "--border": c.border,
    "--border-strong": c.borderStrong,
    "--text": c.text,
    "--text-2": c.textMuted,
    "--text-3": c.textFaint,
    "--accent-base": accent,
    "--accent": darkened ? `color-mix(in srgb, ${accent} 86%, black)` : accent,
    "--on-accent": onAccent(accent),
    "--green": c.success,
    "--green-tint": tint(c.success, light ? 12 : 13),
    "--amber": c.warning,
    // Today's light amber tint is a brighter amber than the text colour, so tacet keeps its own.
    "--amber-tint": legacyTacet ? "rgb(214 148 30 / 18%)" : tint(c.warning, 14),
    "--red": c.danger,
    "--red-tint": tint(c.danger, light ? 10 : 14),
    "--neutral-tint": tint(c.text, light ? 7 : 8),
  };
}

type Root = { style: { setProperty(name: string, value: string): void }; dataset: Record<string, string | undefined> };
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
// Typed by hand so this file also compiles in the gateway's own check, which has no DOM library.
const dom = () => globalThis as unknown as { document?: { documentElement: Root }; localStorage?: Store; matchMedia?: (q: string) => { matches: boolean } };

const PAINT_KEY = "tacet.paint";
const MAX_PAINT = 4000;

/** Paints the app: sets the variables on the root, and the resolved mode as data-theme for the rules that depend on it. `remember` false is for a preview, which the next page load must not start from. */
export function applyResolved(theme: ResolvedTheme, accentOverride: string | null, remember = true, tacetColours?: boolean): void {
  const { document, localStorage } = dom();
  const root = document?.documentElement;
  if (!root) return;
  const vars = cssVariables(theme, accentOverride, tacetColours);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  root.dataset.theme = theme.mode;
  if (!remember) return;
  try {
    localStorage?.setItem(PAINT_KEY, JSON.stringify({ vars, mode: theme.mode }));
  } catch {
    // The next load then starts from the system's light or dark setting until the gateway answers.
  }
}

/** Reads a saved paint, or null when it is missing, oversized or not what applyResolved wrote. */
export function parsePaint(text: string | null): { vars: Record<string, string>; mode: "dark" | "light" } | null {
  if (!text || text.length > MAX_PAINT) return null;
  try {
    const value = JSON.parse(text) as { vars?: unknown; mode?: unknown };
    if ((value.mode !== "dark" && value.mode !== "light") || typeof value.vars !== "object" || value.vars === null) return null;
    const vars: Record<string, string> = {};
    for (const [name, v] of Object.entries(value.vars)) {
      if (!(THEME_VARIABLES as readonly string[]).includes(name) || typeof v !== "string" || v.length > 200 || !COLOUR.test(v)) return null;
      vars[name] = v;
    }
    return { vars, mode: value.mode };
  } catch {
    return null;
  }
}

/** Before the first render: the last theme this browser drew, or else the system's mode with the built-in colours. */
export function paintEarly(): void {
  const { document, localStorage, matchMedia } = dom();
  const root = document?.documentElement;
  if (!root) return;
  let saved = null;
  try {
    saved = parsePaint(localStorage?.getItem(PAINT_KEY) ?? null);
  } catch {
    // Storage can be unavailable.
  }
  if (!saved) {
    root.dataset.theme = matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
    return;
  }
  for (const [name, value] of Object.entries(saved.vars)) root.style.setProperty(name, value);
  root.dataset.theme = saved.mode;
}

const LEGACY_THEME = "tacet.theme";
const LEGACY_ACCENT = "tacet.accent";

/** The old browser choices, as stored. Nothing is removed here. */
export function readLegacyChoice(): { mode?: string | null; accent?: string | null } {
  try {
    const { localStorage } = dom();
    return { mode: localStorage?.getItem(LEGACY_THEME), accent: localStorage?.getItem(LEGACY_ACCENT) };
  } catch {
    return {};
  }
}

/** What to send to the gateway: only a field it still has at its default, and only a valid stored value. Null when nothing. */
export function legacyChange(legacy: { mode?: string | null; accent?: string | null }, current: Pick<Appearance, "mode" | "accent">): Partial<Appearance> | null {
  const change: Partial<Appearance> = {};
  if ((legacy.mode === "light" || legacy.mode === "dark") && current.mode === "auto") change.mode = legacy.mode;
  if (legacy.accent && HEX.test(legacy.accent) && current.accent === null) change.accent = legacy.accent;
  return Object.keys(change).length ? change : null;
}

export function clearLegacyChoice(): void {
  try {
    const { localStorage } = dom();
    localStorage?.removeItem(LEGACY_THEME);
    localStorage?.removeItem(LEGACY_ACCENT);
  } catch {
    // Nothing more to do; they are read again next time and judged against the gateway then.
  }
}
