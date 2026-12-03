/**
 * The logic behind the Colours settings, with no DOM: which palettes can be chosen, how a custom one is
 * started and edited, and which of its colours are hard to read. Pure, so tests run it without a browser.
 */
import { MAX_CUSTOM_PALETTES, type Appearance, type CustomPalette, type ResolvedPalette } from "../../src/theme/appearance.js";
import { contrastProblems, ROLES, type Role, type ThemeFile } from "../../src/theme/schema.js";

export type Mode = "dark" | "light";
export const HEX6 = /^#[0-9a-fA-F]{6}$/;

/** What each colour is for, in words, grouped the way the editor shows them. */
export const ROLE_GROUPS: Array<{ title: string; roles: Array<[Role, string]> }> = [
  { title: "Surfaces", roles: [["bg", "Page background"], ["surface", "Cards"], ["raised", "Fields and buttons"]] },
  { title: "Text", roles: [["text", "Text"], ["textMuted", "Quiet text"], ["textFaint", "Faint text"]] },
  { title: "Lines", roles: [["border", "Borders"], ["borderStrong", "Strong borders"]] },
  { title: "Accents", roles: [["accent", "Accent"], ["accent2", "Second accent"]] },
  { title: "Status", roles: [["success", "Ready"], ["warning", "Needs you"], ["danger", "Failed"]] },
];
export const ROLE_LABEL = Object.fromEntries(ROLE_GROUPS.flatMap((g) => g.roles)) as Record<Role, string>;

/** One thing that can be picked in the Colours row. */
export interface PaletteTile { id: string; name: string; kind: "theme" | "from" | "custom"; swatches: string[] }

const SWATCH_ROLES = ["bg", "surface", "text", "accent", "success"] as const;

/** The five colours shown on a tile; a role the set lacks is left out rather than guessed. */
export const swatchesOf = (set: Partial<Record<Role, string>> | undefined): string[] => SWATCH_ROLES.map((r) => set?.[r]).filter((c): c is string => typeof c === "string" && HEX6.test(c));

const setFor = (colors: ThemeFile["colors"] | CustomPalette["colors"], mode: Mode): Partial<Record<Role, string>> | undefined => colors[mode] ?? colors[mode === "dark" ? "light" : "dark"];

/**
 * The choices, in order: the theme's own, every other theme's colours, then the person's own palettes.
 * A theme whose colours are ANSI names or "default" (the terminal-safe one) has no colours a screen can show, so it is not offered.
 */
export function paletteTiles(themes: ReadonlyArray<{ id: string; name: string; file?: ThemeFile }>, themeId: string, custom: readonly CustomPalette[], mode: Mode): PaletteTile[] {
  const own = themes.find((t) => t.id === themeId);
  const tiles: PaletteTile[] = [{ id: "theme", name: "Theme's own", kind: "theme", swatches: swatchesOf(own?.file && setFor(own.file.colors, mode)) }];
  for (const t of themes) {
    if (!t.file) continue;
    const swatches = swatchesOf(setFor(t.file.colors, mode));
    if (swatches.length < SWATCH_ROLES.length) continue;
    tiles.push({ id: `from:${t.id}`, name: t.name, kind: "from", swatches });
  }
  for (const p of custom) tiles.push({ id: `custom:${p.id}`, name: p.name, kind: "custom", swatches: swatchesOf(setFor(p.colors, mode)) });
  return tiles;
}

export const canAddPalette = (custom: readonly CustomPalette[]): boolean => custom.length < MAX_CUSTOM_PALETTES;

/** A short id from a name that no other palette has: "My blues" becomes my-blues, then my-blues-2. */
export function paletteId(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "palette";
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Only roles with a colour a screen can show are kept: a copy of "default" or an ANSI name has nothing to edit. */
const hexOnly = (set: Partial<Record<Role, string>> | undefined): Partial<Record<Role, string>> => {
  const out: Partial<Record<Role, string>> = {};
  for (const role of ROLES) if (set?.[role] && HEX6.test(set[role]!)) out[role] = set[role]!.toLowerCase();
  return out;
};

/** A new palette that begins as a copy of the colours in use, in both modes, so nothing starts blank. */
export function startPalette(name: string, taken: Iterable<string>, resolved: Record<Mode, Partial<Record<Role, string | undefined>>>): CustomPalette {
  return { id: paletteId(name, taken), name: name.trim().slice(0, 40) || "My colours", colors: { dark: hexOnly(resolved.dark as Partial<Record<Role, string>>), light: hexOnly(resolved.light as Partial<Record<Role, string>>) } };
}

/** An existing palette with every role filled in from the colours actually drawn, so the editor has a value for each one. */
export function fillPalette(palette: CustomPalette, drawn: Record<Mode, Partial<Record<Role, string | undefined>>>): CustomPalette {
  return { ...palette, colors: { dark: { ...hexOnly(drawn.dark as Partial<Record<Role, string>>), ...palette.colors.dark }, light: { ...hexOnly(drawn.light as Partial<Record<Role, string>>), ...palette.colors.light } } };
}

/** The palette with one colour changed; an invalid value changes nothing. */
export function withColour(palette: CustomPalette, mode: Mode, role: Role, value: string): CustomPalette {
  if (!HEX6.test(value)) return palette;
  return { ...palette, colors: { ...palette.colors, [mode]: { ...palette.colors[mode], [role]: value.toLowerCase() } } };
}

export interface Warning { role: Role; text: string }

/** Colours that are hard to read against the page background, in words. Shown beside the editor; they never block a save. */
export function paletteWarnings(palette: CustomPalette, mode: Mode): Warning[] {
  return contrastProblems(palette.colors[mode]).map(({ role, ratio, min }) => ({ role, text: `${ROLE_LABEL[role]} is hard to read on the background (${ratio.toFixed(1)}:1, aim for ${min}:1 or more)` }));
}

/** What the gateway is told when a palette is saved: the list with this one added or replaced, and it chosen. */
export function savePalette(appearance: Pick<Appearance, "customPalettes">, palette: CustomPalette): Pick<Appearance, "customPalettes" | "palette"> {
  const exists = appearance.customPalettes.some((p) => p.id === palette.id);
  const customPalettes = exists ? appearance.customPalettes.map((p) => (p.id === palette.id ? palette : p)) : [...appearance.customPalettes, palette];
  return { customPalettes, palette: `custom:${palette.id}` };
}

/** Deleting a palette: the list without it. The gateway puts the theme's own colours back if it was in use. */
export const deletePalette = (appearance: Pick<Appearance, "customPalettes">, id: string): Pick<Appearance, "customPalettes"> => ({ customPalettes: appearance.customPalettes.filter((p) => p.id !== id) });

/** The palette as the resolver takes it while it is being edited, before it is saved. */
export const asResolved = (palette: CustomPalette): ResolvedPalette => ({ id: `custom:${palette.id}`, name: palette.name, colors: palette.colors });

/** The old look of the built-in tacet theme in light mode (an accent darkened that way) belongs to tacet's colours, not to the tacet style. */
export const isTacetColours = (themeId: string, palette: { id: string } | null | undefined): boolean => (palette ? palette.id === "from:tacet" : themeId === "tacet");

/** One sentence under the Colours heading saying what is drawn. */
export function coloursNote(palette: ResolvedPalette | null | undefined, chosen: string, themeName: string): string {
  if (palette) return `${palette.id.startsWith("from:") ? `${palette.name} colours` : palette.name}, in the ${themeName} style`;
  if (chosen !== "theme") return `The ${themeName} theme's own colours, because ${chosen.replace(/^(from|custom):/, "")} is not available right now`;
  return `The ${themeName} theme's own colours`;
}
