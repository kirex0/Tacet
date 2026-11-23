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

const tint = (colour: string, percent: number) => `color-mix(in srgb, ${colour} ${percent}%, transparent)`;

/**
 * The CSS variables for a resolved theme: name to value. Pure, so it runs without a DOM.
 * A theme's accent is used as given in both modes. The light-mode darkening applies to the user's accent
 * override, and to the built-in tacet theme, whose look before themes existed was its accent darkened that way.
 */
export function cssVariables(theme: ResolvedTheme, accentOverride: string | null): Record<string, string> {
  const c = theme.colors as Record<Role, string>;
  const light = theme.mode === "light";
  const legacyTacet = theme.id === "tacet" && light;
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

/** Paints the app: sets the variables on the root, and the resolved mode as data-theme for the rules that depend on it. */
export function applyResolved(theme: ResolvedTheme, accentOverride: string | null): void {
  // Typed by hand so this file also compiles in the gateway's own check, which has no DOM library.
  const root = (globalThis as unknown as { document?: { documentElement: { style: { setProperty(name: string, value: string): void }; dataset: Record<string, string | undefined> } } }).document?.documentElement;
  if (!root) return;
  for (const [name, value] of Object.entries(cssVariables(theme, accentOverride))) root.style.setProperty(name, value);
  root.dataset.theme = theme.mode;
}

const LEGACY_THEME = "tacet.theme";
const LEGACY_ACCENT = "tacet.accent";

/** Old browser choices to send to the gateway once, or null. Removes them from localStorage. */
export function takeLegacyChoice(): Partial<Appearance> | null {
  const choice: Partial<Appearance> = {};
  try {
    const mode = localStorage.getItem(LEGACY_THEME);
    const accent = localStorage.getItem(LEGACY_ACCENT);
    if (mode === "light" || mode === "dark") choice.mode = mode;
    if (accent && HEX.test(accent)) choice.accent = accent;
    localStorage.removeItem(LEGACY_THEME);
    localStorage.removeItem(LEGACY_ACCENT);
  } catch {
    // Storage can be unavailable; there is nothing to carry over.
  }
  return Object.keys(choice).length ? choice : null;
}
