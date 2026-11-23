/**
 * The web GUI's colour variables, built from a resolved theme with no DOM.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveTheme } from "../src/theme/resolve.js";
import { parseTheme } from "../src/theme/schema.js";
import { cssVariables, parsePaint, THEME_VARIABLES } from "../gui/src/theme.js";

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

test("the old browser choices fill only what the gateway has at its defaults", async () => {
  const { legacyChange } = await import("../gui/src/theme.js");
  const fresh = { mode: "auto", accent: null } as const;
  assert.deepEqual(legacyChange({ mode: "light" }, fresh), { mode: "light" });
  assert.deepEqual(legacyChange({ accent: "#e8478f" }, fresh), { accent: "#e8478f" });
  assert.deepEqual(legacyChange({ mode: "dark", accent: "#e8478f" }, fresh), { mode: "dark", accent: "#e8478f" });
  assert.equal(legacyChange({ mode: "blue", accent: "pink" }, fresh), null);
  assert.equal(legacyChange({ mode: null, accent: null }, fresh), null);
  assert.deepEqual(legacyChange({ mode: "light", accent: "#e8478f" }, { mode: "dark", accent: null }), { accent: "#e8478f" });
  assert.deepEqual(legacyChange({ mode: "light", accent: "#e8478f" }, { mode: "auto", accent: "#12b5a0" }), { mode: "light" });
  assert.equal(legacyChange({ mode: "light", accent: "#e8478f" }, { mode: "light", accent: "#12b5a0" }), null);
});

test("a saved paint is read back, and a bad or oversized one is ignored", async () => {
  const { parsePaint } = await import("../gui/src/theme.js");
  const good = JSON.stringify({ vars: { "--bg": "#000000" }, mode: "dark" });
  assert.deepEqual(parsePaint(good), { vars: { "--bg": "#000000" }, mode: "dark" });
  assert.equal(parsePaint(null), null);
  assert.equal(parsePaint("{not json"), null);
  assert.equal(parsePaint(JSON.stringify({ vars: { "--bg": "#000" }, mode: "sepia" })), null);
  assert.equal(parsePaint(JSON.stringify({ vars: { background: "red" }, mode: "dark" })), null);
  assert.equal(parsePaint(JSON.stringify({ vars: { "--bg": 1 }, mode: "dark" })), null);
  assert.equal(parsePaint(JSON.stringify({ vars: { "--bg": "x".repeat(5000) }, mode: "dark" })), null);
});

test("a saved paint accepts only known variables holding plain colours", () => {
  const paint = (vars: Record<string, string>) => parsePaint(JSON.stringify({ vars, mode: "dark" }));
  assert.equal(paint({ "--sans": "#000000" }), null);
  assert.equal(paint({ "--bg": "url(https://x)" }), null);
  assert.equal(paint({ "--bg": "image-set(url(a) 1x)" }), null);
  assert.equal(paint({ "--bg": "#000000; --sans: x" }), null);
  assert.equal(paint({ "--bg": "color-mix(in srgb, url(a) 50%, black)" }), null);
  assert.equal(paint({ "--bg": "rgb(0 0 0 / 5%) /* x */" }), null);
  assert.equal(paint({ "--bg": `black${String.fromCharCode(92)}62 ` }), null);
  assert.ok(paint({ "--bg": "#abc", "--card": "rgb(1 2 3 / 50%)", "--hover": "color-mix(in srgb, #111111 70%, #222222)" }));
});

test("everything cssVariables writes for the built-in themes is accepted back from the cache", () => {
  for (const id of ["tacet", "safe", "aquarium", "forest", "night-sky", "rainy-city", "campfire", "deep-space"]) {
    for (const mode of ["dark", "light"] as const) {
      for (const accent of [null, "#e8478f"]) {
        const vars = cssVariables(resolve(id, mode, accent), accent);
        assert.deepEqual(Object.keys(vars).sort(), [...THEME_VARIABLES].sort());
        assert.deepEqual(parsePaint(JSON.stringify({ vars, mode }))?.vars, vars, `${id} ${mode} ${accent}`);
      }
    }
  }
});
