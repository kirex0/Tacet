/**
 * The web GUI's colour variables, built from a resolved theme with no DOM.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveTheme } from "../src/theme/resolve.js";
import { parseTheme } from "../src/theme/schema.js";
import { cssVariables } from "../gui/src/theme.js";

const resolve = (id: string, mode: "dark" | "light", accent: string | null = null) => {
  const { theme, errors } = parseTheme(id, readFileSync(`themes/${id}.json`, "utf8"));
  assert.ok(theme, JSON.stringify(errors));
  return resolveTheme(id, theme, { mode, caps: { depth: "truecolor", ascii: false }, accent, forGui: true });
};

test("roles map to the existing variables", () => {
  const vars = cssVariables(resolve("aquarium", "dark"), null);
  assert.equal(vars["--bg"], "#04141f");
  assert.equal(vars["--card"], "#0a2233");
  assert.equal(vars["--field"], "#10304a");
  assert.equal(vars["--border"], "#1a4563");
  assert.equal(vars["--border-strong"], "#2a6488");
  assert.equal(vars["--text"], "#e3f4fb");
  assert.equal(vars["--text-2"], "#93b8c9");
  assert.equal(vars["--text-3"], "#5d8296");
  assert.equal(vars["--accent"], "#22c3d6");
  assert.equal(vars["--accent-base"], "#22c3d6");
  assert.equal(vars["--green"], "#5fe0a0");
  assert.equal(vars["--amber"], "#ffc861");
  assert.equal(vars["--red"], "#ff7b72");
});

test("a theme's light accent is used as given", () => {
  const vars = cssVariables(resolve("aquarium", "light"), null);
  assert.equal(vars["--accent"], "#0b8fa3");
  assert.equal(vars["--accent-base"], "#0b8fa3");
});

test("an accent override keeps today's light-mode darkening", () => {
  const vars = cssVariables(resolve("aquarium", "light", "#2f7df6"), "#2f7df6");
  assert.equal(vars["--accent"], "color-mix(in srgb, #2f7df6 86%, black)");
  assert.equal(vars["--accent-base"], "#2f7df6");
  assert.equal(cssVariables(resolve("aquarium", "dark", "#2f7df6"), "#2f7df6")["--accent"], "#2f7df6");
});

test("tacet in light mode keeps its own darkened accent", () => {
  assert.equal(cssVariables(resolve("tacet", "light"), null)["--accent"], "color-mix(in srgb, #2f7df6 86%, black)");
  assert.equal(cssVariables(resolve("tacet", "dark"), null)["--accent"], "#2f7df6");
});

test("tints are mixed from the status colours", () => {
  const vars = cssVariables(resolve("aquarium", "dark"), null);
  assert.match(vars["--green-tint"]!, /#5fe0a0/);
  assert.match(vars["--green-tint"]!, /transparent/);
  assert.match(vars["--red-tint"]!, /#ff7b72/);
  assert.match(vars["--neutral-tint"]!, /#e3f4fb/);
});

test("on-accent is black or white by luminance", () => {
  assert.equal(cssVariables(resolve("tacet", "dark"), "#ffffff")["--on-accent"], "#101014");
  assert.equal(cssVariables(resolve("tacet", "dark"), "#000000")["--on-accent"], "#ffffff");
  assert.equal(cssVariables(resolve("tacet", "dark"), null)["--on-accent"], "#ffffff");
});
