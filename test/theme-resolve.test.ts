/**
 * Resolving a theme for a mode and a terminal: colours by depth, ASCII swaps, finish cut-off and scene colours.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseTheme, ROLES, type ThemeFile } from "../src/theme/schema.js";
import { ANSI_HEX, modesOf, resolveTheme, type Capabilities } from "../src/theme/resolve.js";

const load = (id: string): ThemeFile => {
  const { theme, errors } = parseTheme(id, readFileSync(`themes/${id}.json`, "utf8"));
  assert.ok(theme, JSON.stringify(errors));
  return theme;
};
const TRUE: Capabilities = { depth: "truecolor", ascii: false };
const clone = (t: ThemeFile): ThemeFile => structuredClone(t);

test("truecolor keeps the theme's hex", () => {
  const t = load("aquarium");
  assert.equal(resolveTheme("aquarium", t, { mode: "dark", caps: TRUE }).colors.accent, "#22c3d6");
  assert.equal(resolveTheme("aquarium", t, { mode: "light", caps: TRUE }).colors.accent, "#0b8fa3");
});

test("16 colours use ansi16, else the nearest ANSI colour", () => {
  const r = resolveTheme("aquarium", load("aquarium"), { mode: "dark", caps: { depth: "16", ascii: false } });
  assert.equal(r.colors.accent, "cyan");
  assert.ok(!load("aquarium").ansi16?.success);
  assert.ok(r.colors.success! in ANSI_HEX);
  for (const role of ROLES) assert.ok(r.colors[role]! in ANSI_HEX, role);
});

test("no colour maps roles to attributes", () => {
  const r = resolveTheme("aquarium", load("aquarium"), { mode: "dark", caps: { depth: "none", ascii: false } });
  for (const role of ROLES) assert.equal(r.colors[role], undefined, role);
  assert.equal(r.plain.accent, "bold");
  assert.equal(r.plain.textFaint, "dim");
});

test("default means the terminal's own", () => {
  const safe = load("safe");
  assert.equal(resolveTheme("safe", safe, { mode: "dark", caps: TRUE }).colors.text, undefined);
  const tacet = resolveTheme("tacet", load("tacet"), { mode: "light", caps: TRUE });
  assert.equal(resolveTheme("safe", safe, { mode: "light", caps: TRUE, forGui: true }).colors.text, tacet.colors.text);
});

test("ANSI names become hex for the GUI", () => {
  const r = resolveTheme("safe", load("safe"), { mode: "dark", caps: TRUE, forGui: true });
  assert.equal(r.colors.accent, ANSI_HEX.cyan);
});

test("a single-mode theme resolves in the mode it has", () => {
  const t = clone(load("aquarium"));
  delete t.colors.light;
  assert.deepEqual(modesOf(t), ["dark"]);
  assert.deepEqual(modesOf(load("aquarium")), ["dark", "light"]);
  assert.equal(resolveTheme("x", t, { mode: "light", caps: TRUE }).mode, "dark");
});

test("accent2 defaults to accent", () => {
  const t = clone(load("aquarium"));
  delete t.colors.dark!.accent2;
  const r = resolveTheme("x", t, { mode: "dark", caps: TRUE });
  assert.equal(r.colors.accent2, r.colors.accent);
});

test("the accent override replaces accent only", () => {
  const base = resolveTheme("aquarium", load("aquarium"), { mode: "dark", caps: TRUE });
  const r = resolveTheme("aquarium", load("aquarium"), { mode: "dark", caps: TRUE, accent: "#ff0000" });
  assert.equal(r.colors.accent, "#ff0000");
  assert.deepEqual({ ...r.colors, accent: 0 }, { ...base.colors, accent: 0 });
});

test("ASCII mode swaps glyphs, frames and borders", () => {
  const t = load("tacet");
  const r = resolveTheme("tacet", t, { mode: "dark", caps: { depth: "truecolor", ascii: true } });
  assert.deepEqual(r.worker.running.frames, t.motion.worker.running.asciiFrames);
  assert.equal(r.glyphs.bullet, "*");
  assert.equal(r.borders.topLeft, "+");
  const u = resolveTheme("tacet", t, { mode: "dark", caps: TRUE });
  assert.equal(u.borders.topLeft, "┌");
  assert.equal(u.workerWidth, 3);
});

test("missing glyphs fall back to defaults", () => {
  const t = clone(load("tacet"));
  delete t.glyphs;
  delete t.glyphsAscii;
  assert.equal(resolveTheme("x", t, { mode: "dark", caps: TRUE }).glyphs.planDone, "✓");
  assert.equal(resolveTheme("x", t, { mode: "dark", caps: { depth: "truecolor", ascii: true } }).glyphs.planDone, "x");
});

test("finish is cut at 1200 ms", () => {
  const t = clone(load("tacet"));
  t.motion.finish = { done: { frames: Array.from({ length: 10 }, () => " * "), interval: 200 } };
  const r = resolveTheme("x", t, { mode: "dark", caps: TRUE });
  assert.equal(r.finish.done?.frames.length, 6);
  assert.equal(r.finish.failed, undefined);
});

test("the scene is dropped in ASCII mode when its art is not ASCII", () => {
  const t = clone(load("forest"));
  const ascii: Capabilities = { depth: "truecolor", ascii: true };
  assert.ok(resolveTheme("forest", t, { mode: "dark", caps: ascii }).scene);
  t.scene!.layers![0]!.art = ["≈≈≈≈"];
  assert.equal(resolveTheme("forest", t, { mode: "dark", caps: ascii }).scene, undefined);
  assert.ok(resolveTheme("forest", t, { mode: "dark", caps: TRUE }).scene);
});

test("palette letters, roles and colours all resolve in scene colours", () => {
  const r = resolveTheme("forest", load("forest"), { mode: "dark", caps: TRUE });
  const pine = r.scene!.layers[1]!.sprite;
  assert.equal(pine.colors[0]![3], r.colors.success);
  assert.equal(pine.colors[4]![3], "#8a6a4a");
  const ground = r.scene!.layers[0]!.sprite;
  assert.equal(ground.colors[0]![0], "#3f5a40");
  const fish = r.scene!.actors!.sprites[2]!;
  assert.equal(fish.colors[0]![0], r.colors.text);
  assert.deepEqual(fish.frames, [["~v~"], ["^v^"]]);
  assert.equal(fish.interval, 260);
  assert.equal(r.scene!.effects[0]!.color, r.colors.warning);
});

test("a sprite without left reuses its art", () => {
  const r = resolveTheme("forest", load("forest"), { mode: "dark", caps: TRUE });
  const visitor = r.scene!.visitors[0]!;
  assert.equal(visitor.sprite.left, undefined);
  assert.equal(visitor.sprite.interval, 200);
  assert.deepEqual(visitor.sprite.frames, [["(\\_/)", "(o.o)"]]);
  assert.equal(visitor.from, "left");
  assert.deepEqual(r.scene!.actors!.leave, { done: "fly", failed: "fall" });
  assert.equal(r.scene!.actors!.label, true);
});

test("scene defaults when a scene omits them", () => {
  const t = clone(load("forest"));
  delete t.scene!.actors!.label;
  delete t.scene!.actors!.leave;
  t.scene!.visitors![0]!.sprite.left = { art: ["(\\_/)", "(o.o)"] };
  const r = resolveTheme("x", t, { mode: "dark", caps: TRUE });
  assert.equal(r.scene!.actors!.label, false);
  assert.deepEqual(r.scene!.actors!.leave, { done: "fade", failed: "fade" });
  assert.equal(r.scene!.visitors[0]!.from, "either");
  assert.ok(r.scene!.visitors[0]!.sprite.left);
});

test("the GUI's stand-in for default is the tacet theme, in every role and both modes", () => {
  const tacet = load("tacet");
  const plain = clone(tacet);
  for (const mode of ["dark", "light"] as const) for (const role of ROLES) plain.colors[mode]![role] = "default";
  for (const mode of ["dark", "light"] as const) {
    const want = resolveTheme("tacet", tacet, { mode, caps: TRUE, forGui: true }).colors;
    const got = resolveTheme("plain", plain, { mode, caps: TRUE, forGui: true }).colors;
    for (const role of ROLES) assert.equal(got[role], want[role], `${mode} ${role}`);
  }
});
