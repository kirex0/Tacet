/**
 * The mascot engine: which state he is in, when he bows, which frame shows at each motion level, and the
 * theme block that overrides his animations.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ConductorState } from "../src/core/types.js";
import type { Motion } from "../src/theme/appearance.js";
import { BLINK_EVERY_MS, DEFAULT_MASCOT, SLEEP_AFTER_MS, bowsOn, mascotFrame, mascotMoving, mascotState, resolveMascot, type MascotState } from "../src/theme/mascot.js";
import { resolveTheme } from "../src/theme/resolve.js";
import { DISPLAY_STATES, MASCOT_ANIMATIONS, charProblem, parseTheme, type DisplayState } from "../src/theme/schema.js";

const dir = join(import.meta.dirname, "..", "themes");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const tacet = (): Json => JSON.parse(readFileSync(join(dir, "tacet.json"), "utf8"));
const withMascot = (mascot: unknown) => {
  const t = tacet();
  t.mascot = mascot;
  return parseTheme("x", JSON.stringify(t));
};
const cells = (s: string) => [...s].length;
const MOTIONS: Motion[] = ["off", "calm", "full"];
const STATES: MascotState[] = ["waiting", "conducting", "thinking", "bow", "asleep"];

const state = (o: { workers?: DisplayState[]; conductor?: ConductorState; bowing?: boolean; ms?: number }) =>
  mascotState({ workers: o.workers ?? [], conductor: o.conductor ?? "idle", bowing: o.bowing ?? false, msSinceActivity: o.ms ?? 0 });

const plain = resolveMascot(undefined, false);
const ascii = resolveMascot(undefined, true);

test("every built-in frame passes charProblem and is 11 cells", () => {
  for (const name of MASCOT_ANIMATIONS) {
    for (const f of DEFAULT_MASCOT[name].frames) {
      assert.equal(charProblem(f), null, f);
      assert.equal(cells(f), 11, f);
    }
    for (const f of DEFAULT_MASCOT[name].asciiFrames) assert.match(f, /^[\x20-\x7e]{11}$/, f);
    assert.equal(DEFAULT_MASCOT[name].asciiFrames.length, DEFAULT_MASCOT[name].frames.length);
  }
});

test("the built-in animations are the specified ones", () => {
  assert.deepEqual(DEFAULT_MASCOT.waiting.frames, [" ┣━•━•━┫   "]);
  assert.deepEqual(DEFAULT_MASCOT.blink.asciiFrames, [" |-_-_-|   "]);
  assert.deepEqual(DEFAULT_MASCOT.conducting.frames, [" ┣━•━•━┫/  ", " ┣━•━•━┫─  ", " ┣━•━•━┫\\  ", "\\┣━•━•━┫   "]);
  assert.deepEqual(DEFAULT_MASCOT.conducting.asciiFrames, [" |-o-o-|/  ", " |-o-o-|-  ", " |-o-o-|\\  ", "\\|-o-o-|   "]);
  assert.deepEqual(DEFAULT_MASCOT.thinking.frames, [" ┣•━•━━┫   ", " ┣━•━•━┫   ", " ┣━━•━•┫   ", " ┣━•━•━┫   "]);
  assert.deepEqual(DEFAULT_MASCOT.thinking.asciiFrames, [" |o-o--|   ", " |-o-o-|   ", " |--o-o|   ", " |-o-o-|   "]);
  assert.deepEqual(DEFAULT_MASCOT.bow.frames, [" ┣━•━•━┫   ", " ┳━ᵕ━ᵕ━┳   ", " ┳━ᵕ━ᵕ━┳   ", " ┣━•━•━┫   "]);
  assert.deepEqual(DEFAULT_MASCOT.bow.asciiFrames, [" |-o-o-|   ", " T-u-u-T   ", " T-u-u-T   ", " |-o-o-|   "]);
  assert.deepEqual(DEFAULT_MASCOT.asleep.frames, [" ┣━-━-━┫ zZ", " ┣━-━-━┫ z "]);
  assert.deepEqual([DEFAULT_MASCOT.waiting.interval, DEFAULT_MASCOT.conducting.interval, DEFAULT_MASCOT.thinking.interval, DEFAULT_MASCOT.bow.interval, DEFAULT_MASCOT.asleep.interval], [200, 250, 300, 250, 800]);
});

test("state precedence: conducting, bow, thinking, asleep, waiting", () => {
  assert.equal(state({}), "waiting");
  assert.equal(state({ ms: SLEEP_AFTER_MS }), "asleep");
  assert.equal(state({ ms: SLEEP_AFTER_MS, conductor: "thinking" }), "thinking");
  assert.equal(state({ ms: SLEEP_AFTER_MS, conductor: "starting" }), "thinking");
  assert.equal(state({ ms: SLEEP_AFTER_MS, conductor: "thinking", bowing: true }), "bow");
  assert.equal(state({ ms: SLEEP_AFTER_MS, bowing: true }), "bow");
  assert.equal(state({ bowing: true, workers: ["running"], conductor: "thinking", ms: SLEEP_AFTER_MS }), "conducting");
  assert.equal(state({ workers: ["done", "failed", "idle", "stopped"] }), "waiting");
  for (const s of ["starting", "running", "stopping", "waiting"] as const) assert.equal(state({ workers: ["done", s] }), "conducting", s);
});

test("a conductor that is failed, off or idle is not thinking", () => {
  for (const conductor of ["failed", "off", "idle"] as const) assert.equal(state({ conductor }), "waiting", conductor);
});

test("sleep starts at the threshold and any activity wakes him", () => {
  assert.equal(state({ ms: SLEEP_AFTER_MS - 1 }), "waiting");
  assert.equal(state({ ms: SLEEP_AFTER_MS }), "asleep");
  assert.equal(state({ ms: 0 }), "waiting"); // activity reset the clock
  assert.equal(state({ ms: SLEEP_AFTER_MS, workers: ["starting"] }), "conducting");
  assert.equal(mascotState({ workers: [], conductor: "idle", bowing: false, msSinceActivity: 1000, sleepAfterMs: 1000 }), "asleep");
  assert.equal(mascotState({ workers: new Set<DisplayState>(["running"]), conductor: "idle", bowing: false, msSinceActivity: 99_999, sleepAfterMs: 1000 }), "conducting");
});

test("a bow starts only when the last active worker ends done", () => {
  for (const before of ["starting", "running", "waiting", "stopping"] as const) assert.equal(bowsOn(before, "done", []), true, before);
  assert.equal(bowsOn("running", "done", ["done", "failed", "idle"]), true);
  assert.equal(bowsOn("running", "failed", []), false);
  assert.equal(bowsOn("running", "stopped", []), false);
  assert.equal(bowsOn("running", "done", ["running"]), false);
  assert.equal(bowsOn("running", "done", new Set<DisplayState>(["waiting"])), false);
  assert.equal(bowsOn(undefined, "done", []), false);
  assert.equal(bowsOn("done", "done", []), false);
  for (const before of ["idle", "failed", "stopped"] as const) assert.equal(bowsOn(before, "done", []), false, before);
  for (const next of DISPLAY_STATES.filter((s) => s !== "done")) assert.equal(bowsOn("running", next, []), false, next);
});

test("mascotMoving: calm needs a clock only to conduct, think or bow; off never does; full always does", () => {
  const calm: Record<MascotState, boolean> = { waiting: false, conducting: true, thinking: true, bow: true, asleep: false };
  for (const s of STATES) {
    assert.equal(mascotMoving(s, "off"), false, `off ${s}`);
    assert.equal(mascotMoving(s, "calm"), calm[s], `calm ${s}`);
    assert.equal(mascotMoving(s, "full"), true, `full ${s}`);
  }
});

test("at off he is a still face; the pose follows the state and a bow shows the waiting face", () => {
  for (const s of STATES) {
    const expected = s === "bow" ? plain.frames.waiting.frames[0] : plain.frames[s].frames[0];
    for (const t of [0, 250, 777, 99_999]) assert.equal(mascotFrame(plain, s, t, "off", 0), expected, `${s} ${t}`);
  }
});

test("at calm waiting and asleep stay on their first frame; conducting and thinking loop", () => {
  for (const t of [0, 300, 4000, 9000]) {
    assert.equal(mascotFrame(plain, "waiting", t, "calm"), plain.frames.waiting.frames[0]);
    assert.equal(mascotFrame(plain, "asleep", t, "calm"), plain.frames.asleep.frames[0]);
  }
  const c = plain.frames.conducting;
  for (let i = 0; i < 9; i++) assert.equal(mascotFrame(plain, "conducting", i * c.interval, "calm"), c.frames[i % 4]);
  const th = plain.frames.thinking;
  for (let i = 0; i < 9; i++) assert.equal(mascotFrame(plain, "thinking", i * th.interval, "full"), th.frames[i % 4]);
});

test("at full he blinks once every 4 s while waiting, and the z's drift while asleep", () => {
  const blink = plain.frames.blink;
  const wait = plain.frames.waiting.frames[0];
  assert.equal(BLINK_EVERY_MS, 4000);
  assert.equal(mascotFrame(plain, "waiting", 0, "full"), blink.frames[0]);
  assert.equal(mascotFrame(plain, "waiting", 4000, "full"), blink.frames[0]);
  assert.equal(mascotFrame(plain, "waiting", 4000 + blink.interval - 1, "full"), blink.frames[0]);
  assert.equal(mascotFrame(plain, "waiting", 4000 + blink.interval, "full"), wait);
  assert.equal(mascotFrame(plain, "waiting", 3999, "full"), wait);
  assert.equal(mascotFrame(plain, "waiting", 2000, "full"), wait);
  const z = plain.frames.asleep;
  assert.equal(mascotFrame(plain, "asleep", 0, "full"), z.frames[0]);
  assert.equal(mascotFrame(plain, "asleep", z.interval, "full"), z.frames[1]);
  assert.equal(mascotFrame(plain, "asleep", 2 * z.interval, "full"), z.frames[0]);
});

test("a bow plays once and then rests on the waiting face", () => {
  const bow = plain.frames.bow;
  const rest = plain.frames.waiting.frames[0];
  for (const motion of ["calm", "full"] as const) {
    for (let i = 0; i < 4; i++) assert.equal(mascotFrame(plain, "bow", 5000 + i * bow.interval, motion, 5000), bow.frames[i], `${motion} ${i}`);
    assert.equal(mascotFrame(plain, "bow", 5000 + plain.bowMs, motion, 5000), rest);
    assert.equal(mascotFrame(plain, "bow", 5000 + plain.bowMs * 10, motion, 5000), rest);
    assert.equal(mascotFrame(plain, "bow", 5000, motion), rest, "no start time");
  }
  assert.equal(plain.bowMs, 1000);
});

test("every frame in every state, motion and time is exactly the shared width", () => {
  const themed = resolveMascot({ waiting: { frames: ["ab"] }, conducting: { frames: ["abcdef", "ghijkl"] } }, false);
  for (const m of [plain, ascii, themed]) {
    for (const s of STATES) for (const motion of MOTIONS) {
      for (let t = 0; t < 9000; t += 130) {
        assert.equal(cells(mascotFrame(m, s, t, motion, 1000)), m.width, `${s} ${motion} ${t}`);
        assert.equal(cells(mascotFrame(m, s, t, motion)), m.width);
      }
    }
  }
  assert.equal(plain.width, 11);
  assert.equal(themed.width, 11);
});

test("the ASCII variant is chosen when ascii is set", () => {
  for (const name of MASCOT_ANIMATIONS) {
    assert.deepEqual(ascii.frames[name].frames, DEFAULT_MASCOT[name].asciiFrames);
    assert.deepEqual(plain.frames[name].frames, DEFAULT_MASCOT[name].frames);
    for (const f of ascii.frames[name].frames) assert.match(f, /^[\x20-\x7e]+$/);
  }
});

test("a theme overriding one animation keeps the defaults for the rest, and is padded", () => {
  const m = resolveMascot({ color: "accent", thinking: { frames: ["<>"], interval: 500 } }, false);
  assert.equal(m.role, "accent");
  assert.equal(m.width, 11);
  assert.deepEqual(m.frames.thinking, { frames: ["<>         "], interval: 500 });
  assert.deepEqual(m.frames.waiting, plain.frames.waiting);
  assert.equal(plain.role, undefined);
  const wide = resolveMascot({ asleep: { frames: ["abcdefghijklmn"] } }, false);
  assert.equal(wide.width, 14);
  assert.equal(wide.frames.waiting.frames[0], " ┣━•━•━┫      ");
  const a = resolveMascot({ waiting: { frames: ["é"], asciiFrames: ["e"] } }, true);
  assert.equal(a.frames.waiting.frames[0], "e          ");
  assert.equal(resolveMascot({ waiting: { frames: ["x"] } }, false).frames.waiting.interval, 200);
});

test("a bow longer than 1.2 s is cut to the first 1.2 s", () => {
  const m = resolveMascot({ bow: { frames: ["a", "b", "c", "d", "e", "f"], interval: 400 } }, false);
  assert.equal(m.frames.bow.frames.length, 3);
  assert.equal(m.bowMs, 1200);
});

test("resolveTheme carries the mascot, ascii-aware", () => {
  const theme = parseTheme("x", JSON.stringify({ ...tacet(), mascot: { color: "success" } })).theme!;
  const r = resolveTheme("x", theme, { mode: "dark", caps: { depth: "truecolor", ascii: true } });
  assert.equal(r.mascot.role, "success");
  assert.deepEqual(r.mascot.frames.waiting.frames, DEFAULT_MASCOT.waiting.asciiFrames);
  const none = resolveTheme("x", parseTheme("x", JSON.stringify(tacet())).theme!, { mode: "dark", caps: { depth: "none", ascii: false } });
  assert.equal(none.mascot.role, undefined);
});

// Schema

const ok = { color: "accent2", waiting: { frames: [" ┣━•━•━┫", " ┣━-━-━┫"], asciiFrames: [" |-o-o-|", " |-_-_-|"], interval: 300 }, conducting: { frames: ["ab", "cd"] } };

test("the schema accepts a valid mascot block, and every key is optional", () => {
  const out = withMascot(ok);
  assert.deepEqual([out.errors, out.warnings], [[], []]);
  assert.deepEqual(out.theme?.mascot, ok);
  assert.deepEqual(withMascot({}).errors, []);
  assert.deepEqual(withMascot({ color: "text" }).errors, []);
});

test("every shipped theme parses with nothing about the mascot", () => {
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const out = parseTheme(file.replace(/\.json$/, ""), readFileSync(join(dir, file), "utf8"));
    for (const p of [...out.errors, ...out.warnings]) assert.ok(!`${p.path} ${p.message}`.includes("mascot"), `${file}: ${p.path}`);
    assert.deepEqual(out.errors, [], file);
  }
});

test("the schema refuses control characters, wide characters and mixed widths", () => {
  assert.equal(withMascot({ blink: { frames: ["\u001b[31m"], asciiFrames: ["abcd"] } }).errors.some((e) => e.path === "mascot.blink.frames[0]" && e.message.includes("control")), true);
  assert.equal(withMascot({ blink: { frames: ["魚"], asciiFrames: ["a"] } }).errors.some((e) => e.path === "mascot.blink.frames[0]" && e.message.includes("wide")), true);
  const mixed = withMascot({ conducting: { frames: ["ab", "abc"] } });
  assert.ok(mixed.errors.some((e) => e.path === "mascot.conducting" && e.message.includes("cells wide")), JSON.stringify(mixed.errors));
  assert.equal(withMascot({ waiting: { frames: ["ab"] }, blink: { frames: ["abcd"] } }).errors.length, 0, "animations may differ from each other");
});

test("the schema refuses frames over 16 wide and over 16 in number", () => {
  assert.equal(withMascot({ waiting: { frames: ["a".repeat(16)] } }).errors.length, 0);
  const wide = withMascot({ waiting: { frames: ["a".repeat(17)] } });
  assert.ok(wide.errors.some((e) => e.path === "mascot.waiting" && e.message.includes("at most 16")), JSON.stringify(wide.errors));
  assert.equal(withMascot({ asleep: { frames: Array(16).fill("a") } }).errors.length, 0);
  const many = withMascot({ asleep: { frames: Array(17).fill("a") } });
  assert.ok(many.errors.some((e) => e.path === "mascot.asleep" && e.message.includes("at most 16 frames")), JSON.stringify(many.errors));
});

test("asciiFrames is required for non-ASCII frames, must match, and must be ASCII", () => {
  const missing = withMascot({ waiting: { frames: ["┣"] } });
  assert.ok(missing.errors.some((e) => e.path === "mascot.waiting" && e.message.includes("asciiFrames is required")));
  assert.ok(withMascot({ waiting: { frames: ["┣", "┣"], asciiFrames: ["|"] } }).errors.some((e) => e.path === "mascot.waiting.asciiFrames"));
  assert.ok(withMascot({ waiting: { frames: ["┣"], asciiFrames: ["┣"] } }).errors.some((e) => e.path === "mascot.waiting.asciiFrames[0]"));
});

test("the schema refuses a bad colour, an empty animation and a short interval", () => {
  assert.ok(withMascot({ color: "blurple" }).errors.some((e) => e.path === "mascot.color"));
  assert.ok(withMascot({ color: "#ff0000" }).errors.some((e) => e.path === "mascot.color"));
  assert.ok(withMascot({ waiting: { frames: [] } }).errors.some((e) => e.path === "mascot.waiting.frames"));
  assert.ok(withMascot({ waiting: { frames: ["a"], interval: 10 } }).errors.some((e) => e.path === "mascot.waiting.interval"));
});

test("a long bow warns and an unknown key warns, neither fails", () => {
  const long = withMascot({ bow: { frames: ["a", "b", "c", "d"], interval: 400 } });
  assert.deepEqual(long.errors, []);
  assert.ok(long.warnings.some((w) => w.path === "mascot.bow" && w.message.includes("only the first 1200 ms are used")));
  assert.deepEqual(withMascot({ bow: { frames: ["a", "b", "c"], interval: 400 } }).warnings, []);
  const unknown = withMascot({ cheer: { frames: ["a"] }, waiting: { frames: ["a"], extra: 1 } });
  assert.deepEqual(unknown.errors, []);
  assert.ok(unknown.warnings.some((w) => w.path === "mascot.cheer" && w.message.includes("unknown key")));
  assert.ok(unknown.warnings.some((w) => w.path === "mascot.waiting.extra"));
  assert.equal("cheer" in (unknown.theme?.mascot ?? {}), false);
});

test("custom is true only when the theme defines an animation; a colour alone does not count", () => {
  assert.equal(plain.custom, false);
  assert.equal(resolveMascot({ color: "accent2" }, false).custom, false);
  assert.equal(resolveMascot({ waiting: { frames: ["a"] } }, false).custom, true);
  assert.equal(resolveMascot({ color: "accent2", asleep: { frames: ["zz"] } }, true).custom, true);
});

test("his colour follows his state, and a theme's colour replaces only the working ones", async () => {
  const { mascotRole } = await import("../src/theme/mascot.js");
  assert.equal(mascotRole("waiting"), "accent");
  assert.equal(mascotRole("conducting"), "accent");
  assert.equal(mascotRole("thinking"), "accent2");
  assert.equal(mascotRole("bow"), "success");
  assert.equal(mascotRole("asleep"), "textFaint");
  assert.equal(mascotRole("waiting", "warning"), "warning");
  assert.equal(mascotRole("conducting", "warning"), "warning");
  assert.equal(mascotRole("thinking", "warning"), "warning");
  assert.equal(mascotRole("bow", "warning"), "success");
  assert.equal(mascotRole("asleep", "warning"), "textFaint");
});
