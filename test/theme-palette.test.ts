/**
 * Colours chosen apart from the theme: the stored shape, how a choice is found, and what a palette does to what is drawn.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_APPEARANCE, isPaletteChoice, MAX_CUSTOM_PALETTES, parseAppearance, parseCustomPalette, resolvePalette } from "../src/theme/appearance.js";
import { resolveTheme, type Capabilities } from "../src/theme/resolve.js";
import { contrastProblems, parseTheme, ROLES, type ThemeFile } from "../src/theme/schema.js";
import { ThemeStore } from "../src/theme/store.js";

const load = (id: string): ThemeFile => {
  const { theme, errors } = parseTheme(id, readFileSync(`themes/${id}.json`, "utf8"));
  assert.ok(theme, JSON.stringify(errors));
  return theme;
};
const TRUE: Capabilities = { depth: "truecolor", ascii: false };
const SIXTEEN: Capabilities = { depth: "16", ascii: false };
const entries = ["tacet", "aquarium", "forest", "rainy-city", "campfire", "deep-space", "night-sky", "safe"].map((id) => ({ id, name: load(id).name, file: load(id) }));
const pink = { id: "pink", name: "Pink", colors: { dark: { bg: "#101010", accent: "#ff00aa", text: "#f0f0f0" } } };

test("an appearance file written before palettes existed means the theme's own colours", () => {
  const old = { theme: "forest", mode: "dark", motion: "full", scene: "tall", idleMinutes: 9, paintBackground: true, accent: "#112233" };
  const a = parseAppearance(old);
  assert.equal(a.palette, "theme");
  assert.deepEqual(a.customPalettes, []);
  assert.deepEqual(a, { ...old, palette: "theme", customPalettes: [] });
  assert.deepEqual(parseAppearance({}), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance("junk"), DEFAULT_APPEARANCE);
});

test("with no palette every theme resolves to what it did before; a palette that is the theme's own changes nothing", () => {
  for (const e of entries) {
    for (const mode of ["dark", "light"] as const) {
      if (!e.file.colors[mode]) continue;
      const plain = resolveTheme(e.id, e.file, { mode, caps: TRUE, forGui: true });
      assert.deepEqual(resolveTheme(e.id, e.file, { mode, caps: TRUE, forGui: true, palette: null }), plain);
      assert.deepEqual(resolveTheme(e.id, e.file, { mode, caps: TRUE, forGui: true, palette: { colors: e.file.colors, ansi16: e.file.ansi16 } }), plain, e.id);
    }
  }
});

test("bad stored palettes are dropped one by one and the rest survive", () => {
  const a = parseAppearance({
    palette: "forest",
    customPalettes: [pink, { id: "BAD ID", name: "x", colors: pink.colors }, { id: "x", name: "", colors: pink.colors }, { id: "y", name: "no colours", colors: {} }, { ...pink, id: "z", colors: { dark: { bg: "red", accent: "#FF00AA", nope: "#000000" } } }, pink, 7],
  });
  assert.equal(a.palette, "theme", "a choice that is not an id form is ignored");
  assert.deepEqual(a.customPalettes.map((p) => p.id), ["pink", "z"], "the repeat and the broken ones are gone");
  assert.deepEqual(a.customPalettes[1]!.colors, { dark: { accent: "#ff00aa" } }, "only valid roles with #rrggbb survive");
  assert.equal(parseAppearance({ customPalettes: Array.from({ length: 40 }, (_, i) => ({ ...pink, id: `p${i}` })) }).customPalettes.length, MAX_CUSTOM_PALETTES);
  assert.equal(parseCustomPalette({ ...pink, name: "n".repeat(100) })!.name.length, 40);
  const full = Object.fromEntries(ROLES.map((r) => [r, "#123456"]));
  assert.equal(Object.keys(parseCustomPalette({ id: "a", name: "A", colors: { dark: full, light: full } })!.colors.dark!).length, ROLES.length);
});

test("palette choices have three forms", () => {
  for (const ok of ["theme", "from:forest", "custom:my-1"]) assert.ok(isPaletteChoice(ok), ok);
  for (const bad of ["", "forest", "from:", "from:Forest", "custom:", "custom:A", "from:a b", 3, null]) assert.ok(!isPaletteChoice(bad), String(bad));
});

test("a choice is found among loaded themes and custom palettes; one that points at nothing is not used", () => {
  const withMine = { customPalettes: [parseCustomPalette(pink)!] };
  assert.equal(resolvePalette({ palette: "theme", ...withMine }, entries), null);
  assert.equal(resolvePalette({ palette: "from:forest", ...withMine }, entries)!.name, "Forest");
  assert.equal(resolvePalette({ palette: "custom:pink", ...withMine }, entries)!.name, "Pink");
  assert.equal(resolvePalette({ palette: "from:gone", ...withMine }, entries), null);
  assert.equal(resolvePalette({ palette: "custom:gone", ...withMine }, entries), null);
  assert.equal(resolvePalette({ palette: "from:forest", customPalettes: [] }, [{ id: "forest", name: "Forest" }]), null, "a theme that did not load");
});

test("another theme's colours: the style stays, the colours change, and the scene is drawn in them", () => {
  const aquarium = load("aquarium");
  const forest = load("forest");
  const own = resolveTheme("aquarium", aquarium, { mode: "dark", caps: TRUE, forGui: true });
  const borrowed = resolveTheme("aquarium", aquarium, { mode: "dark", caps: TRUE, forGui: true, palette: { colors: forest.colors } });
  assert.equal(borrowed.colors.accent, forest.colors.dark!.accent);
  assert.equal(borrowed.borders.topLeft, own.borders.topLeft);
  assert.deepEqual(borrowed.thinking, own.thinking);
  assert.deepEqual(borrowed.scene!.layers.map((l) => l.sprite.frames), own.scene!.layers.map((l) => l.sprite.frames), "same animation");
  const colours = (r: typeof own) => JSON.stringify([r.scene!.layers.map((l) => l.sprite.colors), r.scene!.effects.map((e) => e.color), r.scene!.actors!.sprites.map((s) => s.colors)]);
  assert.notEqual(colours(borrowed), colours(own), "the scene recoloured");
  assert.ok(colours(borrowed).includes(forest.colors.dark!.accent!), "in the borrowed accent");
  assert.ok(!colours(borrowed).includes(aquarium.colors.dark!.accent!), "and none of the theme's own");
});

test("scene colours that were fixed pairs equal to borderStrong now name it, so they follow the palette", () => {
  const pairs: Array<[string, string]> = [["aquarium", "k"], ["deep-space", "k"], ["forest", "t"], ["night-sky", "h"], ["rainy-city", "b"]];
  for (const [id, letter] of pairs) assert.equal(load(id).scene!.palette![letter], "borderStrong", `${id}.${letter}`);
  const r = resolveTheme("forest", load("forest"), { mode: "dark", caps: TRUE, forGui: true, palette: { colors: { dark: { borderStrong: "#123456" } } } });
  assert.equal(r.scene!.layers[0]!.sprite.colors[0]![0], "#123456", "the forest ground");
  assert.equal(r.scene!.layers[1]!.sprite.colors[4]![3], "#8a6a4a", "a trunk stays brown: a natural colour on purpose");
});

test("a scene pair may name a role, and must still be a colour or a role", () => {
  const t = JSON.parse(readFileSync("themes/forest.json", "utf8"));
  t.scene.palette.t = { dark: "borderStrong", light: "danger" };
  assert.ok(parseTheme("f", JSON.stringify(t)).theme, "roles in a pair");
  t.scene.palette.t = { dark: "not-a-colour", light: "danger" };
  assert.ok(parseTheme("f", JSON.stringify(t)).errors.length > 0);
  t.scene.palette.t = { dark: "#3f5a40", light: "#aebb9c" };
  assert.ok(parseTheme("f", JSON.stringify(t)).theme, "hex pairs still work");
});

test("a palette missing a mode or a role leaves the theme's colour, and never turns light into dark", () => {
  const forest = load("forest");
  const darkOnly = { colors: { dark: { accent: "#ff00aa" } } };
  const light = resolveTheme("forest", forest, { mode: "light", caps: TRUE, forGui: true, palette: darkOnly });
  assert.equal(light.mode, "light");
  assert.equal(light.colors.accent, forest.colors.light!.accent, "the theme's own light set");
  const dark = resolveTheme("forest", forest, { mode: "dark", caps: TRUE, forGui: true, palette: darkOnly });
  assert.equal(dark.colors.accent, "#ff00aa");
  assert.equal(dark.colors.bg, forest.colors.dark!.bg, "roles it does not give come from the theme");
  const lightTheme: ThemeFile = { ...structuredClone(forest), colors: { light: forest.colors.light } };
  assert.equal(resolveTheme("x", lightTheme, { mode: "dark", caps: TRUE, forGui: true, palette: darkOnly }).mode, "dark");
  assert.equal(resolveTheme("x", lightTheme, { mode: "dark", caps: TRUE, forGui: true }).mode, "light", "no palette: as before");
});

test("accent2 follows the palette's accent, not the theme's second accent", () => {
  const forest = load("forest");
  assert.ok(forest.colors.dark!.accent2);
  const r = resolveTheme("forest", forest, { mode: "dark", caps: TRUE, forGui: true, palette: { colors: { dark: { accent: "#ff00aa" } } } });
  assert.equal(r.colors.accent2, "#ff00aa");
  assert.equal(resolveTheme("forest", forest, { mode: "dark", caps: TRUE, forGui: true, palette: { colors: { dark: { accent2: "#00ffaa" } } } }).colors.accent2, "#00ffaa");
});

test("the accent override still wins over any palette", () => {
  const r = resolveTheme("forest", load("forest"), { mode: "dark", caps: TRUE, forGui: true, accent: "#abcdef", palette: { colors: load("aquarium").colors } });
  assert.equal(r.colors.accent, "#abcdef");
});

test("16-colour terminals use a borrowed theme's table, and the nearest ANSI colour for a custom palette", () => {
  const aquarium = load("aquarium");
  assert.equal(resolveTheme("forest", load("forest"), { mode: "dark", caps: SIXTEEN, palette: { colors: aquarium.colors, ansi16: aquarium.ansi16 } }).colors.accent, aquarium.ansi16!.accent);
  const custom = resolveTheme("aquarium", aquarium, { mode: "dark", caps: SIXTEEN, palette: { colors: { dark: { accent: "#ff0000" } } } });
  assert.equal(custom.colors.accent, "red");
});

test("contrast problems in a palette are measured, not hidden", () => {
  assert.deepEqual(contrastProblems({ bg: "#000000", text: "#ffffff", accent: "#ffffff" }), []);
  const bad = contrastProblems({ bg: "#101010", text: "#202020", textFaint: "#ffffff", accent: "#111111" });
  assert.deepEqual(bad.map((p) => p.role).sort(), ["accent", "text"]);
  assert.ok(bad.every((p) => p.ratio < p.min));
  assert.deepEqual(contrastProblems({ text: "#000000" }), [], "no background, nothing to measure against");
  assert.deepEqual(contrastProblems(undefined), []);
});

test("the store keeps a palette across restarts, drops a bad choice, and falls back when the palette in use is deleted", () => {
  const dir = mkdtempSync(join(tmpdir(), "tacet-palette-"));
  const file = join(dir, "settings", "appearance.json");
  const opened: ThemeStore[] = [];
  const open = () => {
    const s = new ThemeStore({ userDir: join(dir, "user"), appearanceFile: file });
    opened.push(s);
    return s;
  };
  try {
    const store = open();
    assert.equal(store.state().palette, null);
    store.setAppearance({ theme: "aquarium", palette: "from:forest" });
    const again = open();
    assert.equal(again.state().theme.id, "aquarium");
    assert.equal(again.state().palette!.name, "Forest");

    const kept = again.setAppearance({ palette: "from:nope", mode: "light" });
    assert.equal(kept.appearance.palette, "from:forest", "a palette that does not exist is not chosen");
    assert.equal(kept.appearance.mode, "light", "the other change still applies");

    again.setAppearance({ customPalettes: [parseCustomPalette(pink)!], palette: "custom:pink" });
    assert.equal(again.state().palette!.name, "Pink");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).palette, "custom:pink");
    const gone = again.setAppearance({ customPalettes: [] });
    assert.equal(gone.appearance.palette, "theme");
    assert.equal(gone.palette, null);
  } finally {
    for (const s of opened) s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a saved choice of a theme that fails to load is not rewritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "tacet-palette-"));
  const file = join(dir, "appearance.json");
  const userDir = join(dir, "user");
  const opened: ThemeStore[] = [];
  try {
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(userDir, "mine.json"), readFileSync("themes/forest.json", "utf8"));
    writeFileSync(file, JSON.stringify({ palette: "from:mine" }));
    const store = new ThemeStore({ userDir, appearanceFile: file });
    opened.push(store);
    assert.equal(store.state().palette!.id, "from:mine");
    writeFileSync(join(userDir, "mine.json"), "{ broken");
    const broken = new ThemeStore({ userDir, appearanceFile: file });
    opened.push(broken);
    assert.equal(broken.state().palette, null, "drawn with the theme's own colours while the file is broken");
    assert.equal(broken.state().appearance.palette, "from:mine", "the choice is kept");
    broken.setAppearance({ mode: "dark" });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).palette, "from:mine", "an unrelated change does not lose it");
  } finally {
    for (const s of opened) s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
