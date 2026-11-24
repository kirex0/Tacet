/**
 * The web GUI's colour variables, built from a resolved theme with no DOM.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveTheme } from "../src/theme/resolve.js";
import { parseTheme } from "../src/theme/schema.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveMascot, type MascotState } from "../src/theme/mascot.js";
import { conductorLine, MascotFigure, mascotIsText } from "../gui/src/mascot-figure.js";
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

// The page's state while the stream replays history and then goes live.
test("a finish flourish is recorded only for live events after the stream is ready", async () => {
  const { initial, reduce } = await import("../gui/src/reducer.js");
  const base = { id: "w1", taskId: "T-1", agent: "claude", state: "running", turns: 1 } as never;
  const worker = (state: string, extra: object = {}) => ({ ...(base as object), state, ...extra }) as never;
  const live = (seq: number, state: string, extra: object = {}) => ({ type: "event" as const, event: { type: "worker.ended", seq, at: new Date(Date.now() + 5000).toISOString(), worker: worker(state, extra) } as never });
  const old = (seq: number, type: string, state: string) => ({ type: "event" as const, event: { type, seq, at: "2000-01-01T00:00:00Z", worker: worker(state) } as never });

  // History replayed before ready: a worker that started and ended long ago plays nothing.
  let state = reduce(initial, old(1, "worker.started", "running"));
  state = reduce(state, old(2, "worker.ended", "stopped"));
  assert.equal(state.ready, false);
  assert.deepEqual(state.finishes, {});

  // Live but the stream has not said ready yet: still history.
  const early = reduce(initial, live(1, "failed"));
  assert.deepEqual(early.finishes, {});

  state = reduce(state, { type: "ready", ready: true });
  assert.equal(state.ready, true);
  // An old event after ready (a resend) still plays nothing.
  assert.deepEqual(reduce(state, old(3, "worker.ended", "failed")).finishes, {});

  const done = reduce(state, live(4, "idle", { lastReport: { status: "done", summary: "", structured: true, at: "x" } }));
  assert.equal(done.finishes.w1?.kind, "done");
  const failed = reduce(state, live(4, "failed"));
  assert.equal(failed.finishes.w1?.kind, "failed");
  // The same state again is not a new finish.
  const again = reduce(done, live(5, "stopped", { lastReport: { status: "done", summary: "", structured: true, at: "x" } }));
  assert.equal(again.finishes.w1?.at, done.finishes.w1?.at);
  // A reconnect makes what follows history again.
  assert.equal(reduce(done, { type: "ready", ready: false }).ready, false);
});

test("a note about a theme file becomes an info line with its own key, after the last event", async () => {
  const { initial, reduce } = await import("../gui/src/reducer.js");
  let state = reduce(initial, { type: "event", event: { type: "rule.changed", seq: 7, at: "2026-01-01T00:00:00Z", rules: [] } as never });
  state = reduce(state, { type: "note", text: "forest.json: borders: bad", at: "2026-01-01T00:00:01Z" });
  state = reduce(state, { type: "note", text: "mine.json: broke", at: "2026-01-01T00:00:02Z" });
  const notes = state.lines.filter((l) => l.who === "info" && "text" in l && /\.json/.test(l.text));
  assert.equal(notes.length, 2);
  assert.equal(new Set(state.lines.map((l) => l.seq)).size, state.lines.length, "every line has its own key");
  assert.ok(notes.every((l) => l.seq > 7 && l.seq < 8));
  assert.equal(state.lastSeq, 7, "a note does not move the event position");
  const after = reduce(state, { type: "event", event: { type: "rule.changed", seq: 8, at: "2026-01-01T00:00:03Z", rules: [] } as never });
  assert.equal(after.lines.length, state.lines.length + 1);
});

// The mascot bows when the last active worker ends done, with the same guards as the finish flourish.
test("bowAt is set only when the last active worker ends done on a live event after ready", async () => {
  const { initial, reduce } = await import("../gui/src/reducer.js");
  const worker = (id: string, state: string, extra: object = {}) => ({ id, taskId: `T-${id}`, agent: "claude", state, turns: 1, ...extra }) as never;
  const done = { lastReport: { status: "done", summary: "", structured: true, at: "x" } };
  const at = () => new Date(Date.now() + 5000).toISOString();
  let seq = 0;
  const send = (state: typeof initial, type: string, w: never, when = at()) => reduce(state, { type: "event", event: { type, seq: ++seq, at: when, worker: w } as never });
  const ready = reduce(initial, { type: "ready", ready: true });
  const running = (...ids: string[]) => ids.reduce((state, id) => send(state, "worker.started", worker(id, "running")), ready);

  assert.equal(initial.bowAt, null);
  const bowed = send(running("a"), "worker.ended", worker("a", "idle", done));
  assert.ok(bowed.bowAt !== null && bowed.bowAt > Date.now(), "the bow starts at the event's time");
  assert.equal(send(running("a"), "worker.turn_ended", worker("a", "idle", done)).bowAt !== null, true, "a turn that ends the work counts too");
  assert.equal(send(running("a"), "worker.ended", worker("a", "failed")).bowAt, null, "failed does not bow");
  assert.equal(send(running("a"), "worker.ended", worker("a", "stopped")).bowAt, null, "stopped does not bow");
  assert.equal(send(running("a", "b"), "worker.ended", worker("a", "idle", done)).bowAt, null, "another worker is still active");
  const last = send(send(running("a", "b"), "worker.ended", worker("b", "failed")), "worker.ended", worker("a", "idle", done));
  assert.notEqual(last.bowAt, null, "the last one standing bows once the other has ended");
  assert.equal(send(ready, "worker.ended", worker("a", "idle", done)).bowAt, null, "a worker never seen active does not bow");
  assert.equal(send(running("a"), "worker.ended", worker("a", "idle", done), "2000-01-01T00:00:00Z").bowAt, null, "an old event does not");
  assert.equal(send(running("a"), "worker.ended", worker("a", "idle", done), "not a time").bowAt, null, "an unreadable time does not");
  // Before ready the stream is replaying history: a live-looking event still does not bow.
  const early = send(send(initial, "worker.started", worker("a", "running")), "worker.ended", worker("a", "idle", done));
  assert.equal(early.bowAt, null);
  // A later event that is not a worker ending leaves an earlier bow in place.
  const later = reduce(bowed, { type: "event", event: { type: "rule.changed", seq: ++seq, at: at(), rules: [] } as never });
  assert.equal(later.bowAt, bowed.bowAt);
});

test("the conductor line follows the connection, the conductor, then the mascot's state", () => {
  const base = { live: true, conductor: "idle", tool: undefined, state: "waiting", running: 0 } as const;
  const line = (over: Partial<Parameters<typeof conductorLine>[0]>) => conductorLine({ ...base, ...over } as Parameters<typeof conductorLine>[0]);
  assert.equal(line({ live: false, conductor: "failed", state: "conducting", running: 2 }), "Reconnecting…");
  assert.equal(line({ conductor: "failed", state: "conducting", running: 2 }), "Stopped");
  assert.equal(line({ conductor: "starting", state: "thinking" }), "Starting");
  assert.equal(line({ state: "conducting", running: 1 }), "1 worker running");
  assert.equal(line({ state: "conducting", running: 3 }), "3 workers running");
  assert.equal(line({ conductor: "thinking", state: "conducting", running: 2 }), "2 workers running");
  assert.equal(line({ conductor: "thinking", state: "thinking", tool: "read_file" }), "read file");
  assert.equal(line({ conductor: "thinking", state: "thinking" }), "Thinking");
  assert.equal(line({ state: "bow" }), "Done");
  assert.equal(line({ state: "asleep" }), "Asleep");
  assert.equal(line({ state: "waiting" }), "Quiet");
});

// The vector mascot: static markup, and the CSS that decides every movement from data-state and data-motion.
const POSES: MascotState[] = ["waiting", "conducting", "thinking", "bow", "asleep"];
const MOTIONS = ["off", "calm", "full"] as const;
const svg = (state: MascotState, motion: "off" | "calm" | "full", color?: string) => renderToStaticMarkup(createElement(MascotFigure, { state, motion, bowMs: 1000, ...(color ? { color } : {}) }));
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const stripData = (s: string) => s.replace(/ data-state="[^"]*"/, "").replace(/ data-motion="[^"]*"/, "");

test("the mascot is text only when the theme drew its own frames", () => {
  assert.equal(mascotIsText(resolveMascot(undefined, false).custom), false);
  assert.equal(mascotIsText(resolveMascot({ color: "accent2" }, false).custom), false);
  assert.equal(mascotIsText(resolveMascot({ waiting: { frames: ["x"] } }, false).custom), true);
});

test("the figure's markup is the same in every state, with the state and motion on the root", () => {
  const reference = stripData(svg("waiting", "off"));
  for (const s of POSES) for (const m of MOTIONS) {
    const out = svg(s, m);
    assert.ok(out.includes(`data-state="${s}"`) && out.includes(`data-motion="${m}"`) && out.includes('aria-hidden="true"'), `${s} ${m}`);
    assert.ok(!out.includes("<animate") && !out.includes("<script"), `${s} ${m}`);
    for (const cls of ["m-eyes-open", "m-eyes-bow", "m-eyes-shut", "m-baton", "m-body", "m-zs"]) assert.ok(out.includes(`class="${cls}"`), `${s} ${m} ${cls}`);
    assert.equal(count(out, /class="m-z m-z\d"/g), 2, `${s} ${m} z's`);
    assert.equal(stripData(out), reference, `${s} ${m} markup`);
  }
  assert.ok(svg("bow", "calm").includes("--bow-ms:1000ms"));
  assert.ok(svg("waiting", "calm", "#ff0000").includes("color:#ff0000"));
});

const css = readFileSync("gui/src/styles.css", "utf8").replace(/\r\n/g, "\n");
const mascotCss = css.slice(css.indexOf(".mascot-svg {"), css.indexOf("@media (prefers-reduced-motion: reduce)"));
// Each rule as [selector, body], keyframes excluded.
const mascotRules = (): Array<[string, string]> => {
  const flat = mascotCss.replace(/@keyframes [\w-]+ \{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1]!.trim(), m[2]!] as [string, string]);
};
const animated = () => mascotRules().filter(([, body]) => /(^|[\s;])animation\s*:/.test(body));

test("the mascot's CSS declares every animation under an explicit motion and state", () => {
  const rules = animated();
  assert.ok(rules.length > 0);
  for (const [sel] of rules) for (const part of sel.split(",")) {
    assert.ok(part.includes("data-motion=") && part.includes("data-state="), part.trim());
    assert.ok(!part.includes('data-motion="off"'), part.trim());
  }
  assert.ok(css.includes("prefers-reduced-motion: reduce"));
});

test("the mascot's CSS runs every state at calm and full, and nothing at off", () => {
  const sels = animated().flatMap(([sel]) => sel.split(",").map((s) => s.trim()));
  const has = (motion: string, state: string) => sels.some((s) => s.includes(`data-motion="${motion}"`) && s.includes(`data-state="${state}"`));
  for (const s of POSES) { assert.ok(has("calm", s), s); assert.ok(has("full", s), s); assert.ok(!has("off", s), `${s} at off`); }
});

test("the mascot's CSS has no keyframes from the old figure", () => {
  for (const old of ["m-arm", "m-swing", "m-bob", "m-pace", "m-bow", "m-drift"]) assert.ok(!new RegExp(`@keyframes ${old}\b|animation:[^;]*\b${old}\b`).test(mascotCss), old);
  for (const name of ["m-waiting-bob", "m-blink", "m-conduct-baton", "m-conduct-body", "m-conduct-eyes", "m-think-body", "m-think-eyes", "m-bow-body", "m-bow-eyes-open", "m-bow-eyes-bow", "m-breath", "m-float-z1", "m-float-z2"]) assert.ok(mascotCss.includes(`@keyframes ${name} `), name);
});
