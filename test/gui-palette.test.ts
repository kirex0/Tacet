/**
 * The Colours settings without a browser: which palettes are offered, how a custom one is made and edited, which of its
 * colours are flagged, and that the old tacet light-mode look follows the colours rather than the style.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MAX_CUSTOM_PALETTES, parseCustomPalette, type CustomPalette } from "../src/theme/appearance.js";
import { resolveTheme } from "../src/theme/resolve.js";
import { parseTheme, ROLES, type ThemeFile } from "../src/theme/schema.js";
import { asResolved, canAddPalette, coloursNote, deletePalette, fillPalette, isTacetColours, paletteId, paletteTiles, paletteWarnings, savePalette, startPalette, withColour } from "../gui/src/palette.js";
import { cssVariables } from "../gui/src/theme.js";


const load = (id: string): ThemeFile => parseTheme(id, readFileSync(`themes/${id}.json`, "utf8")).theme!;
const themes = ["tacet", "safe", "aquarium", "forest"].map((id) => ({ id, name: load(id).name, file: load(id) }));
const CAPS = { depth: "truecolor", ascii: false } as const;
const drawn = (themeId: string) => ({
  dark: resolveTheme(themeId, load(themeId), { mode: "dark", caps: CAPS, forGui: true }).colors,
  light: resolveTheme(themeId, load(themeId), { mode: "light", caps: CAPS, forGui: true }).colors,
});

test("the choices are the theme's own, then each theme's colours, then the person's own", () => {
  const mine = parseCustomPalette({ id: "mine", name: "Mine", colors: { dark: { bg: "#000000", surface: "#111111", text: "#ffffff", accent: "#ff00aa", success: "#00ff00" } } })!;
  const tiles = paletteTiles(themes, "forest", [mine], "dark");
  assert.deepEqual(tiles.map((t) => t.id), ["theme", "from:tacet", "from:aquarium", "from:forest", "custom:mine"]);
  assert.equal(tiles[0]!.name, "Theme's own");
  assert.deepEqual(tiles[0]!.swatches, tiles.find((t) => t.id === "from:forest")!.swatches, "the theme's own shows the theme's colours");
  assert.equal(tiles[0]!.swatches.length, 5);
  assert.deepEqual(tiles.at(-1)!.swatches, ["#000000", "#111111", "#ffffff", "#ff00aa", "#00ff00"]);
  assert.ok(!tiles.some((t) => t.id === "from:safe"), "colours that are terminal names have nothing a screen can show");
});

test("a theme that did not load is not offered; the other mode's swatches stand in when a mode is missing", () => {
  const broken = [{ id: "gone", name: "Gone" }, ...themes];
  assert.ok(!paletteTiles(broken, "tacet", [], "dark").some((t) => t.id === "from:gone"));
  const lightOnly: ThemeFile = { ...structuredClone(load("forest")), colors: { light: load("forest").colors.light } };
  const tiles = paletteTiles([{ id: "pale", name: "Pale", file: lightOnly }], "pale", [], "dark");
  assert.equal(tiles[1]!.swatches.length, 5);
});

test("a new palette starts as a copy of what is on screen, in both modes, with a name that is not taken", () => {
  const p = startPalette("My colours", ["my-colours"], drawn("aquarium"));
  assert.equal(p.id, "my-colours-2");
  assert.equal(p.name, "My colours");
  assert.equal(p.colors.dark!.accent, load("aquarium").colors.dark!.accent);
  assert.equal(p.colors.light!.accent, load("aquarium").colors.light!.accent);
  assert.equal(Object.keys(p.colors.dark!).length, ROLES.length);
  assert.ok(parseCustomPalette(p), "what the editor makes is what the gateway accepts");
});

test("a copy of a theme made of terminal names keeps only the colours that can be shown", () => {
  const p = startPalette("Safe", [], { dark: { accent: "blue" as string, bg: "#000000" }, light: {} });
  assert.deepEqual(p.colors.dark, { bg: "#000000" });
  assert.deepEqual(p.colors.light, {});
});

test("ids come from the name and never repeat", () => {
  assert.equal(paletteId("Ocean Blues!", []), "ocean-blues");
  assert.equal(paletteId("Ocean Blues", ["ocean-blues", "ocean-blues-2"]), "ocean-blues-3");
  assert.equal(paletteId("   ", []), "palette");
  assert.equal(paletteId("Ünïcode Näme", []), "unicode-name");
  assert.ok(paletteId("x".repeat(200), []).length <= 30);
});

test("editing changes one colour; a value that is not #rrggbb changes nothing", () => {
  const p = startPalette("A", [], drawn("tacet"));
  const next = withColour(p, "light", "accent", "#ABCDEF");
  assert.equal(next.colors.light!.accent, "#abcdef");
  assert.equal(next.colors.dark!.accent, p.colors.dark!.accent, "the other mode is untouched");
  assert.equal(p.colors.light!.accent, load("tacet").colors.light!.accent, "the original is not changed");
  for (const bad of ["red", "#abc", "#12345g", "", "abcdef", "#1234567"]) assert.equal(withColour(p, "dark", "bg", bad), p, bad);
});

test("an existing palette is filled in from what is drawn, keeping what it sets", () => {
  const partial: CustomPalette = { id: "p", name: "P", colors: { dark: { accent: "#ff00aa" } } };
  const filled = fillPalette(partial, drawn("forest"));
  assert.equal(filled.colors.dark!.accent, "#ff00aa");
  assert.equal(filled.colors.dark!.bg, load("forest").colors.dark!.bg);
  assert.equal(Object.keys(filled.colors.light!).length, ROLES.length, "a mode it did not have is filled too");
});

test("unreadable colours are reported in words, for the mode they are in, and never refused", () => {
  const p = withColour(withColour(startPalette("A", [], drawn("tacet")), "dark", "bg", "#202020"), "dark", "text", "#262626");
  const warnings = paletteWarnings(p, "dark");
  const text = warnings.find((w) => w.role === "text")!;
  assert.match(text.text, /^Text is hard to read on the background \(\d+\.\d:1, aim for 7:1 or more\)$/);
  assert.deepEqual(paletteWarnings(p, "light"), [], "the light colours are fine");
  assert.deepEqual(paletteWarnings(startPalette("A", [], drawn("tacet")), "dark"), []);
  assert.ok(savePalette({ customPalettes: [] }, p).customPalettes.length === 1, "a palette with warnings still saves");
});

test("saving adds or replaces by id and chooses the palette; deleting removes it", () => {
  const a = startPalette("A", [], drawn("tacet"));
  const b = startPalette("B", ["a"], drawn("tacet"));
  const one = savePalette({ customPalettes: [] }, a);
  assert.deepEqual(one, { customPalettes: [a], palette: "custom:a" });
  const two = savePalette({ customPalettes: one.customPalettes }, b);
  assert.deepEqual(two.customPalettes.map((p) => p.id), ["a", "b"]);
  const renamed = savePalette({ customPalettes: two.customPalettes }, { ...a, name: "A2" });
  assert.deepEqual(renamed.customPalettes.map((p) => p.name), ["A2", "B"], "replaced in place");
  assert.deepEqual(deletePalette({ customPalettes: two.customPalettes }, "a").customPalettes.map((p) => p.id), ["b"]);
  assert.ok(canAddPalette([]));
  assert.ok(!canAddPalette(Array.from({ length: MAX_CUSTOM_PALETTES }, (_, i) => ({ ...a, id: `p${i}` }))));
});

test("the editor's palette draws live: it resolves like a saved one", () => {
  const edited = withColour(startPalette("A", [], drawn("forest")), "dark", "accent", "#ff00aa");
  const r = resolveTheme("aquarium", load("aquarium"), { mode: "dark", caps: CAPS, forGui: true, palette: asResolved(edited) });
  assert.equal(r.colors.accent, "#ff00aa");
  assert.equal(r.borders.topLeft, resolveTheme("aquarium", load("aquarium"), { mode: "dark", caps: CAPS, forGui: true }).borders.topLeft);
});

test("the old tacet light look follows the tacet colours, not the tacet style", () => {
  assert.ok(isTacetColours("tacet", null));
  assert.ok(!isTacetColours("forest", null));
  assert.ok(!isTacetColours("tacet", { id: "from:forest" }), "tacet's style in forest colours has no tacet quirk");
  assert.ok(isTacetColours("forest", { id: "from:tacet" }), "forest's style in tacet colours does");
  assert.ok(!isTacetColours("tacet", { id: "custom:mine" }));

  const tacet = resolveTheme("tacet", load("tacet"), { mode: "light", caps: CAPS, forGui: true });
  assert.equal(cssVariables(tacet, null)["--amber-tint"], "rgb(214 148 30 / 18%)", "the default is as before");
  assert.notEqual(cssVariables(tacet, null, false)["--amber-tint"], "rgb(214 148 30 / 18%)");
  const forest = resolveTheme("forest", load("forest"), { mode: "light", caps: CAPS, forGui: true, palette: { colors: load("tacet").colors } });
  assert.equal(cssVariables(forest, null)["--amber-tint"].startsWith("color-mix"), true, "by id alone forest has no quirk");
  assert.equal(cssVariables(forest, null, true)["--amber-tint"], "rgb(214 148 30 / 18%)");
  assert.deepEqual(cssVariables(forest, null, true)["--bg"], load("tacet").colors.light!.bg, "and it is drawn in tacet's colours");
});

test("with tacet's colours the CSS variables are identical whichever style carries them", () => {
  const own = cssVariables(resolveTheme("tacet", load("tacet"), { mode: "dark", caps: CAPS, forGui: true }), null);
  const borrowed = cssVariables(resolveTheme("forest", load("forest"), { mode: "dark", caps: CAPS, forGui: true, palette: { colors: load("tacet").colors } }), null, true);
  assert.deepEqual(borrowed, own);
});

test("the one-line note says what is drawn", () => {
  assert.equal(coloursNote(null, "theme", "Forest"), "The Forest theme's own colours");
  assert.equal(coloursNote({ id: "from:aquarium", name: "Aquarium", colors: {} }, "from:aquarium", "Forest"), "Aquarium colours, in the Forest style");
  assert.match(coloursNote(null, "from:gone", "Forest"), /gone is not available right now/);
});

test("the Settings section keeps style and colours as two separate choices, in plain words", () => {
  // The component needs a browser to render (a scene preview, media queries), and the root type check has no DOM library to import it with.
  const src = readFileSync("gui/src/appearance.tsx", "utf8");
  for (const phrase of ["Style and animations", "<h3>Colours</h3>", "Make your own", "Starts as a copy of the colours you see now", "Save and use", "Cancel", "Whatever the style comes with", "Use the chosen colours' accent"]) assert.ok(src.includes(phrase), phrase);
  assert.match(src, /onChange=\{\(value\) => setDraft\(\(now\) => withColour\(now, editMode, role, value\)\)\}/, "an edit goes through the validated change");
  assert.match(src, /aria-invalid=\{!HEX6\.test\(text\)\}/, "a typed colour that is not one is flagged");
  assert.doesNotMatch(src, /dangerouslySetInnerHTML/);
  const words = readFileSync("gui/src/palette.ts", "utf8");
  for (const word of ["Page background", "Cards", "Quiet text", "Needs you"]) assert.ok(words.includes(word), word);
  // Every colour role has a plain-language label in the editor.
  for (const role of ROLES) assert.ok(new RegExp(`\\["${role}", "`).test(words), role);
});
