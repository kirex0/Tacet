import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runThemeCommand } from "../src/commands/theme.js";
import { parseTheme } from "../src/theme/schema.js";
import { builtinThemesDir } from "../src/theme/store.js";

let root: string;
let userDir: string;
let lines: string[];

const run = (...args: string[]) => runThemeCommand(args, { out: (l) => lines.push(l), cwd: root, userDir });
const builtin = (id: string) => JSON.parse(readFileSync(join(builtinThemesDir(), `${id}.json`), "utf8")) as Record<string, any>;
const put = (name: string, theme: unknown) => {
  const file = join(root, name);
  writeFileSync(file, typeof theme === "string" ? theme : JSON.stringify(theme));
  return file;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tacet-theme-cli-"));
  userDir = join(root, "user");
  lines = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("tacet theme", () => {
  it("list shows each theme and where it comes from", async () => {
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(userDir, "broken.json"), JSON.stringify({ ...builtin("forest"), borders: "wavy" }));
    assert.equal(await run("list"), 0);
    assert.equal(lines.filter((l) => l.includes("built-in")).length, 8);
    assert.ok(lines.some((l) => l.startsWith("aquarium") && l.includes("scene")));
    const broken = lines.find((l) => l.includes("could not be loaded"));
    assert.ok(broken?.startsWith("broken.json could not be loaded: borders:"), String(broken));
  });

  it("check passes a good file and prints its frames", async () => {
    const file = put("good.json", builtin("aquarium"));
    assert.equal(await run("check", file), 0);
    assert.equal(lines[0], "ok");
    assert.ok(lines.some((l) => l.startsWith("motion.worker.running") && l.includes("][")));
    assert.ok(lines.some((l) => l.includes("scene after 6 seconds")));
    assert.ok(lines.length > 20, "a still of the scene follows the frames");
  });

  it("check fails a bad file and prints every problem", async () => {
    const theme = builtin("tacet");
    theme.borders = "wavy";
    theme.colors.dark.accent = "blurple";
    assert.equal(await run("check", put("bad.json", theme)), 1);
    assert.ok(lines.some((l) => l.startsWith("error borders:")));
    assert.ok(lines.some((l) => l.startsWith("error colors.dark.accent:")));
  });

  it("check prints warnings without failing", async () => {
    const theme = builtin("tacet");
    theme.colors.dark.textFaint = "#101010";
    theme.extra = true;
    assert.equal(await run("check", put("warn.json", theme)), 0);
    assert.equal(lines[0], "ok");
    assert.ok(lines.some((l) => l.startsWith("warning colors.dark.textFaint:")));
    assert.ok(lines.some((l) => l.startsWith("warning extra:")));
  });

  it("check prints the mascot frames a file defines, and names the path of a bad one", async () => {
    const theme = builtin("tacet");
    theme.mascot = { conducting: { frames: ["<o>", "<->"], asciiFrames: ["<o>", "<->"] } };
    assert.equal(await run("check", put("mascot.json", theme)), 0);
    assert.equal(lines[0], "ok");
    assert.ok(lines.some((l) => l.startsWith("mascot.conducting") && l.includes("[<o>][<->]")));
    assert.ok(!lines.some((l) => l.startsWith("mascot.waiting")), "only animations the file defines");
    lines = [];
    theme.mascot = { conducting: { frames: ["<o>", "<->>"] } };
    assert.equal(await run("check", put("badmascot.json", theme)), 1);
    assert.ok(lines.some((l) => l.startsWith("error mascot.conducting:")), lines.join("\n"));
  });

  it("check without a file or with a missing one is a usage problem", async () => {
    assert.equal(await run("check"), 2);
    assert.equal(await run("check", join(root, "nope.json")), 2);
  });

  it("new writes a starter that passes check", async () => {
    assert.equal(await run("new", "mine"), 0);
    const file = join(userDir, "mine.json");
    assert.equal(lines[0], file);
    assert.ok(lines.some((l) => l.includes(`tacet theme check ${file}`)));
    assert.ok(lines.some((l) => l.includes("/theme mine")));
    const { theme, errors, warnings } = parseTheme("mine", readFileSync(file, "utf8"));
    assert.deepEqual([errors, warnings], [[], []]);
    assert.equal(theme?.name, "mine");
    assert.equal(theme?.scene?.layers?.length, 1);
    assert.equal(theme?.scene?.effects?.length, 1);
    assert.equal(theme?.scene?.actors?.sprites.length, 1);
    lines = [];
    assert.equal(await run("check", file), 0);
  });

  it("new refuses to overwrite", async () => {
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(userDir, "mine.json"), "mine already");
    assert.equal(await run("new", "mine"), 1);
    assert.equal(readFileSync(join(userDir, "mine.json"), "utf8"), "mine already");
  });

  it("new refuses a bad id", async () => {
    assert.equal(await run("new", "../Evil"), 1);
    assert.equal(existsSync(userDir), false);
    assert.ok(lines[0]?.includes("not a valid theme id"));
  });

  it("new refuses Windows device names on every platform", async () => {
    for (const id of ["con", "prn", "aux", "nul", "com1", "com9", "lpt1", "lpt9"]) {
      lines = [];
      assert.equal(await run("new", id), 1, id);
      assert.ok(lines[0]?.includes("reserved"), id);
    }
    assert.equal(existsSync(userDir), false);
    assert.equal(await run("new", "com10"), 0, "only the exact device names are reserved");
  });

  it("list says when your file is broken and which theme is used instead", async () => {
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(userDir, "forest.json"), JSON.stringify({ ...builtin("forest"), borders: "wavy" }));
    assert.equal(await run("list"), 0);
    assert.ok(lines.some((l) => l.startsWith("forest") && l.includes("built-in")), "forest is still listed as usable");
    const line = lines.find((l) => l.includes("forest.json could not be loaded"));
    assert.ok(line, lines.join("\n"));
    assert.match(line, /yours forest\.json could not be loaded: borders: .*; using the built-in one/);
  });

  it("check and list print no control characters from a hostile file", async () => {
    const theme = builtin("tacet");
    theme.name = "Evil\u001b[2Jname";
    theme["bad\u001b]0;pwned\u0007key"] = 1;
    assert.equal(await run("check", put("evil.json", theme)), 1);
    assert.ok(lines.some((l) => l.startsWith("error name:")));
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(userDir, "evil.json"), `{"tacetTheme": 1, "x\u001b[31m": }`);
    await run("list");
    const control = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
    assert.deepEqual(lines.filter((l) => control.test(l)), []);
  });

  it("preview needs a terminal", async () => {
    // Tests run without a TTY on stdin.
    if (process.stdin.isTTY) return;
    assert.equal(await run("preview", "aquarium"), 2);
    assert.ok(lines[0]?.includes("interactive terminal"));
    assert.equal(await run("preview"), 2);
  });

  it("an unknown subcommand prints the usage", async () => {
    assert.equal(await run("frobnicate"), 2);
    assert.ok(lines[0]?.startsWith("Usage:"));
    lines = [];
    assert.equal(await run(), 2);
  });

  it("the theme guide's example theme passes check", () => {
    const guide = readFileSync(new URL("../docs/themes.md", import.meta.url), "utf8");
    const match = /<!-- theme-example -->\s*```json\r?\n([\s\S]*?)\r?\n```/.exec(guide);
    assert.ok(match?.[1], "docs/themes.md has a fenced json block after <!-- theme-example -->");
    const { theme, errors, warnings } = parseTheme("pond", match[1]);
    assert.deepEqual([errors, warnings], [[], []]);
    assert.ok(theme?.scene);
  });
});
