/**
 * The theme file format: every built-in theme loads, and each limit has a case that refuses it.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { charProblem, contrast, parseTheme } from "../src/theme/schema.js";

const dir = join(import.meta.dirname, "..", "themes");
const read = (file: string) => readFileSync(join(dir, file), "utf8");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const good = (file = "aquarium.json"): Json => JSON.parse(read(file));
const load = (change: (t: Json) => void, file = "aquarium.json") => {
  const copy = good(file);
  change(copy);
  return parseTheme("x", JSON.stringify(copy));
};
type Problems = { path: string; message: string }[];
const mentions = (problems: Problems, text: string) => problems.some((p) => p.message.includes(text));
const hasPath = (problems: Problems, path: string) => problems.some((p) => p.path === path);

test("every built-in theme loads without errors", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.equal(files.length, 8);
  for (const file of files) {
    const out = parseTheme(file.replace(/\.json$/, ""), read(file));
    assert.deepEqual(out.errors, [], file);
    assert.ok(out.theme, file);
  }
});

test("a control character in art is refused", () => {
  const out = load((t) => (t.scene.actors.sprites[0].art[0] = "\u001b[31m"));
  assert.equal(out.errors.length, 1);
  assert.ok(mentions(out.errors, "control character"));
  assert.equal(out.theme, undefined);
});

test("a wide character is refused", () => {
  const out = load((t) => (t.motion.worker.running.frames[0] = "魚".padEnd(t.motion.worker.running.frames[0].length)));
  assert.ok(mentions(out.errors, "wide"));
});

test("ambiguous-width characters are allowed", () => {
  const out = parseTheme("tacet", read("tacet.json"));
  assert.deepEqual(out.errors, []);
  assert.equal(charProblem("●°"), null);
});

test("charProblem names what is wrong", () => {
  assert.match(charProblem("a\u001bb") ?? "", /control character U\+1b/);
  assert.match(charProblem("é") ?? "", /combining/);
  assert.match(charProblem("a​b") ?? "", /zero-width/);
  assert.match(charProblem("\u{1F600}") ?? "", /emoji/);
  assert.match(charProblem("❤️") ?? "", /variation selector/);
  assert.equal(charProblem("plain ~ text"), null);
});

test("worker frames must share one width", () => {
  const out = load((t) => (t.motion.worker.running.frames[0] = "><>"));
  assert.ok(hasPath(out.errors, "motion.worker.running"));
});

test("a missing worker state is refused", () => {
  const out = load((t) => delete t.motion.worker.stopping);
  assert.ok(hasPath(out.errors, "motion.worker.stopping"));
});

test("non-ASCII frames need asciiFrames", () => {
  const out = load((t) => delete t.motion.worker.done.asciiFrames);
  assert.ok(hasPath(out.errors, "motion.worker.done"));
  assert.ok(mentions(out.errors, "asciiFrames"));
});

test("a mask must match its art", () => {
  const out = load((t) => (t.scene.layers[1].mask[0] = t.scene.layers[1].mask[0].slice(1)), "forest.json");
  assert.ok(hasPath(out.errors, "scene.layers[1].mask"));
});

test("a mask letter must be in the palette", () => {
  const out = load((t) => (t.scene.layers[1].mask[1] = "  zzz  "), "forest.json");
  assert.ok(hasPath(out.errors, "scene.layers[1].mask"));
  assert.ok(mentions(out.errors, "palette"));
});

test("an oversize sprite is refused", () => {
  const tall = load((t) => (t.scene.actors.sprites[0].art = Array.from({ length: 17 }, () => "><>")));
  assert.ok(hasPath(tall.errors, "scene.actors.sprites[0]"));
  const wide = load((t) => (t.scene.actors.sprites[0].art = ["x".repeat(61)]));
  assert.ok(hasPath(wide.errors, "scene.actors.sprites[0]"));
  const ok = load((t) => (t.scene.actors.sprites[0].art = ["x".repeat(60)]));
  assert.deepEqual(ok.errors, []);
});

test("too many layers, effects, sprites or visitors is refused", () => {
  const many = <T>(item: T, n: number) => Array.from({ length: n }, () => structuredClone(item));
  assert.ok(hasPath(load((t) => (t.scene.layers = many(t.scene.layers[0], 17))).errors, "scene.layers"));
  assert.ok(hasPath(load((t) => (t.scene.effects = many(t.scene.effects[0], 9))).errors, "scene.effects"));
  assert.ok(hasPath(load((t) => (t.scene.actors.sprites = many(t.scene.actors.sprites[0], 9))).errors, "scene.actors.sprites"));
  assert.ok(hasPath(load((t) => (t.scene.visitors = many(t.scene.visitors[0], 5))).errors, "scene.visitors"));
  assert.deepEqual(load((t) => (t.scene.layers = many(t.scene.layers[0], 16))).errors, []);
});

test("an interval under 80 is refused", () => {
  const out = load((t) => (t.motion.thinking.interval = 79));
  assert.ok(hasPath(out.errors, "motion.thinking.interval"));
  assert.deepEqual(load((t) => (t.motion.thinking.interval = 80)).errors, []);
});

test("a file over 256 KB is refused", () => {
  const out = load((t) => (t.description = "a".repeat(256 * 1024)));
  assert.equal(out.errors.length, 1);
  assert.ok(mentions(out.errors, "256 KB"));
});

test("a newer format is refused with a clear message", () => {
  const out = load((t) => (t.tacetTheme = 2));
  assert.equal(out.errors.length, 1);
  assert.ok(mentions(out.errors, "newer version of Tacet"));
});

test("unknown keys are warnings, not errors", () => {
  const out = load((t) => {
    t.sparkle = true;
    t.scene.actors.shimmer = 1;
  });
  assert.deepEqual(out.errors, []);
  assert.ok(out.theme);
  assert.deepEqual(out.warnings.map((w) => w.path).sort(), ["scene.actors.shimmer", "sparkle"]);
  assert.equal("sparkle" in out.theme, false);
});

test("invalid JSON is one error", () => {
  const out = parseTheme("x", "{");
  assert.equal(out.errors.length, 1);
  assert.equal(out.theme, undefined);
});

test("a bad id is refused", () => {
  const out = parseTheme("My Theme", read("aquarium.json"));
  assert.ok(hasPath(out.errors, "id"));
  assert.deepEqual(parseTheme("my-theme", read("aquarium.json")).errors, []);
});

test("low contrast is a warning", () => {
  const out = load((t) => (t.colors.dark.textFaint = t.colors.dark.bg));
  assert.deepEqual(out.errors, []);
  assert.equal(out.warnings.length, 1);
  assert.ok(out.warnings[0]!.path.includes("textFaint"));
  assert.ok(out.theme);
});

test("contrast is the WCAG ratio", () => {
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#ffffff", "#ffffff"), 1);
  assert.ok(Math.abs(contrast("#777777", "#ffffff") - 4.48) < 0.01);
});

test("a colour must be hex, an ANSI name or default", () => {
  assert.ok(hasPath(load((t) => (t.colors.dark.accent = "#12")).errors, "colors.dark.accent"));
  assert.ok(hasPath(load((t) => (t.colors.dark.accent = "teal")).errors, "colors.dark.accent"));
  assert.deepEqual(load((t) => (t.colors.dark.accent = "brightBlue")).errors, []);
  assert.deepEqual(load((t) => (t.colors.dark.accent = "default")).errors, []);
});

test("a sprite needs exactly one of art or frames", () => {
  const both = load((t) => (t.scene.actors.sprites[0].frames = [["><>"]]));
  assert.ok(hasPath(both.errors, "scene.actors.sprites[0]"));
  const neither = load((t) => {
    delete t.scene.actors.sprites[0].art;
    delete t.scene.actors.sprites[0].left;
  });
  assert.ok(hasPath(neither.errors, "scene.actors.sprites[0]"));
});

test("all frames of a sprite are the same size", () => {
  const out = load((t) => (t.scene.actors.sprites[0] = { frames: [["><>"], ["><>>"]], interval: 200 }));
  assert.ok(hasPath(out.errors, "scene.actors.sprites[0]"));
});

test("a sprite colour must be a palette letter, a role or a colour", () => {
  assert.ok(hasPath(load((t) => (t.scene.actors.sprites[0].color = "nope")).errors, "scene.actors.sprites[0].color"));
  assert.deepEqual(load((t) => (t.scene.actors.sprites[0].color = "#abcdef")).errors, []);
  assert.deepEqual(load((t) => (t.scene.actors.sprites[0].color = "textFaint")).errors, []);
});

test("a finish animation longer than 1200 ms is a warning", () => {
  const out = load((t) => (t.motion.finish = { done: { frames: Array.from({ length: 7 }, () => "  v  "), interval: 200 } }));
  assert.deepEqual(out.errors, []);
  assert.ok(out.warnings.some((w) => w.path === "motion.finish.done"));
});

test("a glyph is one line of at most four cells", () => {
  assert.ok(hasPath(load((t) => (t.glyphs.prompt = "12345")).errors, "glyphs.prompt"));
  assert.ok(hasPath(load((t) => (t.glyphs.prompt = "a\nb")).errors, "glyphs.prompt"));
});

test("empty or enormous sprites and animations give errors, never a throw", () => {
  const sprite = (s: Json) => load((t) => (t.scene.actors.sprites[0] = s));
  for (const s of [{ frames: [] }, { art: [] }, { frames: [[]] }, { art: Array.from({ length: 60000 }, () => "") }]) {
    const out = sprite(s);
    assert.ok(hasPath(out.errors, "scene.actors.sprites[0]"), JSON.stringify(s).slice(0, 40));
    assert.equal(out.theme, undefined);
  }
  const frames = load((t) => (t.motion.worker.running.frames = []));
  assert.ok(frames.errors.length > 0);
});

test("a left sprite may not have a left of its own, and a deep chain is an error, not a crash", () => {
  const out = load((t) => (t.scene.actors.sprites[0].left = { art: ["<><"], left: { art: ["><>"] } }));
  assert.ok(hasPath(out.errors, "scene.actors.sprites[0].left.left"), JSON.stringify(out.errors));
  assert.equal(out.theme, undefined);

  // Built as text: JSON.stringify itself cannot take a chain this deep.
  const depth = 5000;
  const chain = '{"art":["x"],"left":'.repeat(depth) + '{"art":["x"]}' + "}".repeat(depth);
  const base = good();
  base.scene.actors.sprites[0] = "__DEEP__";
  const text = JSON.stringify(base).replace('"__DEEP__"', () => chain);
  assert.ok(text.length > 100_000);
  const result = parseTheme("deep", text);
  assert.ok(result.errors.length > 0);
  assert.equal(result.theme, undefined);
});

test("parseTheme never throws, whatever the file holds", () => {
  for (const text of ["", "[]", "null", "\u0000", "[".repeat(200_000), JSON.stringify({ tacetTheme: 1, x: "[".repeat(100) })]) {
    const out = parseTheme("x", text);
    assert.ok(out.errors.length > 0, text.slice(0, 20));
  }
});

test("name, description and author are checked like other theme text", () => {
  assert.ok(hasPath(load((t) => (t.name = "Aqua\u001b[31mrium")).errors, "name"));
  assert.ok(hasPath(load((t) => (t.description = "two\nlines")).errors, "description"));
  assert.ok(hasPath(load((t) => (t.author = "a\u009bb")).errors, "author"));
  assert.ok(load((t) => (t.description = "x".repeat(201))).errors.length > 0);
  assert.ok(load((t) => (t.author = "x".repeat(61))).errors.length > 0);
  assert.ok(load((t) => (t.name = "x".repeat(61))).errors.length > 0);
  assert.deepEqual(load((t) => (t.description = "x".repeat(200))).errors, []);
});

test("no problem or warning carries a control character", () => {
  const hasControl = (list: Problems) => list.some((p) => /[\u0000-\u001f\u007f-\u009f]/.test(`${p.path}${p.message}`));
  const badJson = parseTheme("x", '{"tacetTheme": 1, "a\u001b[2J": }');
  assert.ok(badJson.errors.length > 0);
  assert.ok(!hasControl(badJson.errors), JSON.stringify(badJson.errors));
  const unknown = load((t) => (t["evil\u001b[2Jkey"] = 1));
  assert.ok(unknown.warnings.some((w) => w.path.includes("evilkey") || w.path.includes("[2Jkey")), JSON.stringify(unknown.warnings));
  assert.ok(!hasControl(unknown.warnings));
  const badValue = load((t) => (t.colors.dark.accent = "bl\u001b[31murple"));
  assert.ok(badValue.errors.length > 0);
  assert.ok(!hasControl(badValue.errors));
});

test("East Asian wide symbols outside the emoji blocks are refused", () => {
  for (const ch of ["⌚", "⏩", "⏰", "◽", "☔", "♈", "♿", "⚓", "⚡", "⚪", "⚽", "⛄", "⛎", "⛔", "⛪", "⛲", "⛵", "⛺", "⛽", "✅", "✊", "✨", "❌", "❎", "❓", "❗", "➕", "➰", "➿", "⬛", "⭐", "⭕", "︐", "︙"]) {
    assert.match(charProblem(ch) ?? "", /wide/, `U+${ch.codePointAt(0)!.toString(16)}`);
  }
  assert.equal(charProblem("★●•"), null, "narrow symbols stay allowed");
});
