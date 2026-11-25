import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_APPEARANCE, type AppearanceState } from "../src/theme/appearance.js";
import { ThemeStore, builtinThemesDir } from "../src/theme/store.js";

let root: string;
let userDir: string;
let projectDir: string;
let appearanceFile: string;
const stores: ThemeStore[] = [];

const builtin = (id: string) => JSON.parse(readFileSync(join(builtinThemesDir(), `${id}.json`), "utf8")) as Record<string, unknown>;
const writeTheme = (dir: string, id: string, patch: Record<string, unknown> = {}) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ ...builtin("forest"), ...patch }));
};
const open = (extra: { project?: boolean; file?: boolean } = {}) => {
  const store = new ThemeStore({ userDir, ...(extra.project ? { projectDir } : {}), ...(extra.file === false ? {} : { appearanceFile }) });
  stores.push(store);
  return store;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tacet-theme-store-"));
  userDir = join(root, "user");
  projectDir = join(root, "project");
  appearanceFile = join(root, "settings", "appearance.json");
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  rmSync(root, { recursive: true, force: true });
});

describe("theme store", () => {
  it("built-in themes are listed", () => {
    const store = new ThemeStore({ userDir });
    stores.push(store);
    const list = store.list();
    assert.equal(list.length, 8);
    assert.ok(list.every((e) => e.source === "builtin"));
    assert.ok(list.some((e) => e.id === "tacet"));
  });

  it("a project theme replaces a user theme, which replaces a built-in one", () => {
    writeTheme(userDir, "aquarium", { name: "User aquarium" });
    const store = open({ project: true });
    assert.equal(store.list().find((e) => e.id === "aquarium")?.name, "User aquarium");
    writeTheme(projectDir, "aquarium", { name: "Project aquarium" });
    store.reload();
    const found = store.list().filter((e) => e.id === "aquarium");
    assert.equal(found.length, 1);
    assert.equal(found[0]?.name, "Project aquarium");
    assert.equal(found[0]?.source, "project");
  });

  it("a broken file keeps the last good version", () => {
    writeTheme(userDir, "mine", { name: "Mine" });
    const store = open();
    store.setAppearance({ theme: "mine" });
    const notes: Array<string | undefined> = [];
    store.onChange((_s, note) => notes.push(note));

    writeFileSync(join(userDir, "mine.json"), "{");
    store.reload();
    assert.equal(store.state().theme.file.name, "Mine");
    assert.ok(notes.some((n) => n?.includes("mine.json")));
    assert.ok(store.list().find((e) => e.id === "mine")?.problems?.length);

    store.reload();
    assert.equal(notes.filter((n) => n).length, 1, "the same problem is not announced twice");

    writeTheme(userDir, "mine", { name: "Mine again" });
    store.reload();
    assert.equal(store.list().find((e) => e.id === "mine")?.problems, undefined);
    assert.equal(store.state().theme.file.name, "Mine again");
  });

  it("a file that never loaded is listed with its problems and cannot be chosen", () => {
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(userDir, "broken.json"), "{");
    const store = open();
    const entry = store.list().find((e) => e.id === "broken");
    assert.ok(entry?.problems?.length);
    assert.equal(entry?.file, undefined);
    store.setAppearance({ theme: "broken", motion: "full" });
    assert.equal(store.state().theme.id, "tacet");
    assert.equal(store.state().appearance.motion, "full");
  });

  it("appearance round-trips", () => {
    open().setAppearance({ theme: "forest", motion: "full" });
    const again = open().state();
    assert.equal(again.appearance.theme, "forest");
    assert.equal(again.appearance.motion, "full");
    assert.equal(again.theme.id, "forest");
  });

  it("the appearance file is written by rename", () => {
    open().setAppearance({ motion: "off" });
    assert.ok(existsSync(appearanceFile));
    assert.deepEqual(readdirSync(join(root, "settings")).filter((f) => f.endsWith(".tmp")), []);
  });

  it("garbage in appearance.json gives defaults and is not rewritten", () => {
    mkdirSync(join(root, "settings"));
    writeFileSync(appearanceFile, "not json");
    const store = open();
    assert.deepEqual(store.state().appearance, DEFAULT_APPEARANCE);
    assert.equal(readFileSync(appearanceFile, "utf8"), "not json");
  });

  it("an unknown theme shows tacet and leaves the file alone", () => {
    mkdirSync(join(root, "settings"));
    const text = JSON.stringify({ theme: "nope" });
    writeFileSync(appearanceFile, text);
    const store = open();
    assert.equal(store.state().theme.id, "tacet");
    assert.equal(readFileSync(appearanceFile, "utf8"), text);
  });

  it("without an appearance file nothing is written", () => {
    const store = open({ file: false });
    const state = store.setAppearance({ motion: "full" });
    assert.equal(state.appearance.motion, "full");
    assert.deepEqual(readdirSync(root), []);
  });

  it("an outside change to appearance.json reaches listeners", () => {
    const store = open();
    const seen: AppearanceState[] = [];
    store.onChange((s) => seen.push(s));
    mkdirSync(join(root, "settings"), { recursive: true });
    writeFileSync(appearanceFile, JSON.stringify({ theme: "forest", mode: "light" }));
    store.reload();
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.appearance.mode, "light");
    assert.equal(seen[0]?.theme.id, "forest");
    store.reload();
    assert.equal(seen.length, 1, "an unchanged reload is silent");
  });

  it("only .json files with a valid id are read", () => {
    mkdirSync(userDir, { recursive: true });
    const text = JSON.stringify(builtin("forest"));
    for (const name of ["Upper.json", "has space.json", "notes.txt", "ok-one.json.bak", "fine.json"]) writeFileSync(join(userDir, name), text);
    const ids = open().list().map((e) => e.id);
    assert.ok(ids.includes("fine"));
    for (const bad of ["Upper", "has space", "notes", "ok-one"]) assert.ok(!ids.includes(bad), bad);
    assert.equal(ids.length, 9);
  });

  it("a watching store notices an outside change to appearance.json", async () => {
    mkdirSync(join(root, "settings"), { recursive: true });
    const store = new ThemeStore({ userDir, appearanceFile, watch: true });
    stores.push(store);
    const changed = new Promise<void>((resolve) => store.onChange(() => resolve()));
    // On macOS fs.watch rides on FSEvents, which starts asynchronously and can miss a write made
    // right after the watcher is created, so the outside write is repeated until the store sees it.
    // The gap must be longer than the store's 200 ms debounce, or each write restarts it and it never fires.
    const write = () => writeFileSync(appearanceFile, JSON.stringify({ motion: "full" }));
    write();
    const retry = setInterval(write, 500);
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([changed, new Promise((_, no) => (timeout = setTimeout(() => no(new Error("no change seen")), 5000)))]);
    } finally {
      clearInterval(retry);
      clearTimeout(timeout);
    }
    assert.equal(store.state().appearance.motion, "full");
  });

  it("a folder created after start is watched once it appears", async () => {
    const store = new ThemeStore({ userDir, appearanceFile, watch: true });
    stores.push(store);
    store.setAppearance({ theme: "tacet" });
    const changed = new Promise<void>((resolve) => store.onChange(() => resolve()));
    // The chosen theme arriving from a folder that did not exist is the visible change.
    writeFileSync(appearanceFile, JSON.stringify({ theme: "late" }));
    writeTheme(userDir, "late", { name: "Late" });
    await Promise.race([changed, new Promise((_, no) => setTimeout(() => no(new Error("no change seen")), 10000).unref())]);
    assert.ok(store.list().some((e) => e.id === "late"));
    assert.equal(store.state().theme.id, "late");
  });

  it("a throwing listener does not stop the others", () => {
    const store = open();
    let got = 0;
    store.onChange(() => {
      throw new Error("boom");
    });
    store.onChange(() => got++);
    store.setAppearance({ motion: "off" });
    assert.equal(got, 1);
  });
  it("a file that would crash the parser does not stop the store", () => {
    mkdirSync(userDir, { recursive: true });
    const chain = '{"art":["x"],"left":'.repeat(5000) + '{"art":["x"]}' + "}".repeat(5000);
    const base = { ...builtin("forest") } as Record<string, any>;
    base.scene = { ...base.scene, actors: { ...base.scene.actors, sprites: ["__DEEP__"] } };
    writeFileSync(join(userDir, "deep.json"), JSON.stringify(base).replace('"__DEEP__"', () => chain));
    const store = open();
    assert.equal(store.list().filter((e) => e.file).length, 8);
    assert.ok(store.list().find((e) => e.id === "deep")?.problems?.length);
    store.reload();
  });

  it("listeners hear when a theme file appears, changes name, or is removed", () => {
    const store = open();
    let heard = 0;
    store.onChange(() => heard++);
    writeTheme(userDir, "extra", { name: "Extra" });
    store.reload();
    assert.equal(heard, 1);
    assert.ok(store.list().some((e) => e.id === "extra"));
    store.reload();
    assert.equal(heard, 1, "nothing changed");
    writeTheme(userDir, "extra", { name: "Extra renamed" });
    store.reload();
    assert.equal(heard, 2);
    rmSync(join(userDir, "extra.json"));
    store.reload();
    assert.equal(heard, 3);
    assert.ok(!store.list().some((e) => e.id === "extra"));
  });

  it("a broken override is listed as the good theme below it, with the problem and the broken file's source", () => {
    writeTheme(userDir, "forest", { borders: "wavy" });
    const store = open();
    const entry = store.list().find((e) => e.id === "forest")!;
    assert.ok(entry.file, "the built-in is still usable");
    assert.equal(entry.source, "builtin");
    assert.equal(entry.brokenSource, "user");
    assert.ok(entry.problems?.some((p) => p.path === "borders"));
    assert.equal(store.list().find((e) => e.id === "aquarium")?.brokenSource, undefined);

    writeTheme(projectDir, "forest", { name: "Project forest" });
    const withProject = open({ project: true }).list().find((e) => e.id === "forest")!;
    assert.equal(withProject.source, "project");
    assert.equal(withProject.problems, undefined, "a working higher file hides the broken lower one");
  });

  it("files already broken at start are announced to the first listener", () => {
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(userDir, "oops.json"), "{");
    const store = open();
    const notes: Array<string | undefined> = [];
    store.onChange((_s, note) => notes.push(note));
    assert.equal(notes.length, 1);
    assert.match(notes[0] ?? "", /oops\.json/);
    const later: Array<string | undefined> = [];
    store.onChange((_s, note) => later.push(note));
    assert.deepEqual(later, [], "only the first listener is told");
  });

  it("a read-only store starts from the saved look and never writes it", () => {
    mkdirSync(join(root, "settings"));
    const text = JSON.stringify({ theme: "forest", motion: "full" });
    writeFileSync(appearanceFile, text);
    const store = new ThemeStore({ userDir, appearanceFile, readOnly: true });
    stores.push(store);
    assert.equal(store.state().theme.id, "forest");
    assert.equal(store.state().appearance.motion, "full");
    const next = store.setAppearance({ motion: "off" });
    assert.equal(next.appearance.motion, "off", "kept for the run");
    assert.equal(readFileSync(appearanceFile, "utf8"), text);
    store.reload();
    assert.equal(store.state().appearance.motion, "off", "a reload does not undo the run's choices");
    assert.deepEqual(readdirSync(join(root, "settings")), ["appearance.json"]);
  });
});
