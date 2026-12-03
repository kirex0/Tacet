/**
 * The gateway serves themes and appearance to both surfaces, and keeps them out of the event log.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AppearanceState } from "../src/theme/appearance.js";
import type { GatewayEvent } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { ThemeStore, builtinThemesDir } from "../src/theme/store.js";

const idle: AgentAdapter = {
  async start(_options: StartSessionOptions) {
    throw new Error("no agent in this test");
  },
};

let dir: string;
let auth: LocalTokenAuth;
let gateway: Gateway;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "tacet-theme-gw-"));
  auth = new LocalTokenAuth();
  gateway = new Gateway({
    auth,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: idle,
    profiles: [],
    projectRoot: dir,
    availableProfiles: [],
    rulesFile: join(dir, "rules.json"),
  });
  await gateway.listen();
});
after(async () => {
  await gateway.shutdown();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${gateway.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${auth.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: (await response.json()) as { ok: boolean; result?: any; error?: string } };
};

test("the snapshot carries the appearance and theme", async () => {
  assert.equal((await gateway.snapshot()).appearance.theme.id, "tacet");
});

test("setting the appearance tells listeners and stores no event", async () => {
  const events: GatewayEvent[] = [];
  const unsubscribe = await gateway.subscribe((e) => events.push(e), 0);
  const heard: AppearanceState[] = [];
  const stop = gateway.onAppearance((state) => heard.push(state));
  const before = events.length;

  const state = gateway.setAppearance({ theme: "forest" });
  assert.equal(state.theme.id, "forest");
  assert.equal(heard.at(-1)?.theme.id, "forest");
  assert.equal(gateway.getAppearance().theme.id, "forest");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(events.length, before, "no event was emitted");
  assert.equal((await gateway.snapshot()).appearance.theme.id, "forest");
  stop();
  unsubscribe();
  gateway.setAppearance({ theme: "tacet" });
});

test("a bad value is refused by name", () => {
  assert.throws(() => gateway.setAppearance({ motion: "wild" as never }), /motion/);
  assert.throws(() => gateway.setAppearance({ idleMinutes: -1 }), /idleMinutes/);
});

const MINE = { id: "mine", name: "Mine", colors: { dark: { bg: "#101010", text: "#f0f0f0", accent: "#ff00aa" } } };

test("colours are chosen apart from the theme: another theme's, or a palette of your own made in the same request", () => {
  const forest = gateway.setAppearance({ theme: "aquarium", palette: "from:forest" });
  assert.equal(forest.theme.id, "aquarium", "the style stays");
  assert.equal(forest.palette?.id, "from:forest");
  assert.equal(forest.palette?.name, "Forest");
  const own = gateway.setAppearance({ customPalettes: [MINE], palette: "custom:mine" });
  assert.equal(own.palette?.name, "Mine");
  assert.equal(own.appearance.customPalettes.length, 1);
  // Deleting the palette in use puts the theme's own colours back.
  const gone = gateway.setAppearance({ customPalettes: [] });
  assert.equal(gone.appearance.palette, "theme");
  assert.equal(gone.palette, null);
  gateway.setAppearance({ theme: "tacet", palette: "theme" });
});

test("a palette that is malformed or does not exist is refused by name", () => {
  assert.throws(() => gateway.setAppearance({ palette: "forest" }), /palette/);
  assert.throws(() => gateway.setAppearance({ palette: "from:nothing" }), /palette.*does not exist/);
  assert.throws(() => gateway.setAppearance({ palette: "custom:ghost" }), /palette.*does not exist/);
  assert.throws(() => gateway.setAppearance({ customPalettes: [{ ...MINE, colors: { dark: { bg: "red" } } }] }), /customPalettes/);
  assert.throws(() => gateway.setAppearance({ customPalettes: [MINE, MINE] }), /customPalettes/);
  assert.throws(() => gateway.setAppearance({ customPalettes: "x" as never }), /customPalettes/);
  assert.equal(gateway.getAppearance().appearance.palette, "theme", "nothing changed");
});

test("the HTTP routes read and change it", async () => {
  const put = await call("PUT", "/v1/appearance", { motion: "full" });
  assert.equal(put.status, 200);
  assert.equal(put.body.result.appearance.motion, "full");
  const got = await call("GET", "/v1/appearance");
  assert.deepEqual(got.body.result, put.body.result);
  const themes = await call("GET", "/v1/themes");
  assert.equal(themes.body.result.length, 8);
  const bad = await call("PUT", "/v1/appearance", { motion: "wild" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error ?? "", /motion/);
  await call("PUT", "/v1/appearance", { motion: "calm" });
});

test("the event stream sends appearance as a named event without an id", async () => {
  const controller = new AbortController();
  const response = await fetch(`${gateway.url}/v1/events`, { headers: { authorization: `Bearer ${auth.token}` }, signal: controller.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  while (!seen.includes("event: appearance\ndata: ") || !/event: appearance\ndata: .*\n\n/.test(seen)) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value);
  }
  const chunk = seen.split("\n\n").find((c) => c.includes("event: appearance"))!;
  assert.ok(chunk, "the appearance event arrived");
  assert.ok(!chunk.includes("id:"), "it carries no id line");
  assert.equal((JSON.parse(chunk.split("data: ")[1]!) as AppearanceState).theme.id, "tacet");

  // A change arrives as another named event.
  gateway.setAppearance({ scene: "tall" });
  let after = "";
  while (!after.includes('"scene":"tall"')) {
    const { value, done } = await reader.read();
    if (done) break;
    after += decoder.decode(value);
  }
  assert.match(after, /^event: appearance\n/);
  controller.abort();
  gateway.setAppearance({ scene: "small" });
});

// Reads the stream until a chunk satisfies `done`, so a test never waits on a fixed delay.
const readUntil = async (reader: ReadableStreamDefaultReader<Uint8Array>, done: (text: string) => boolean): Promise<string> => {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + 8000;
  while (!done(text) && Date.now() < deadline) {
    const { value, done: ended } = await reader.read();
    if (ended) break;
    text += decoder.decode(value);
  }
  return text;
};

test("the event stream says ready after the replayed events and before live ones", async () => {
  const emit = (body: object) => (gateway as unknown as { emit: (b: object) => void }).emit(body);
  emit({ type: "conductor.state", state: "idle" });
  emit({ type: "conductor.state", state: "idle" });
  await new Promise((resolve) => setTimeout(resolve, 50));

  const controller = new AbortController();
  const response = await fetch(`${gateway.url}/v1/events?after=0`, { headers: { authorization: `Bearer ${auth.token}` }, signal: controller.signal });
  const reader = response.body!.getReader();
  let seen = await readUntil(reader, (t) => t.includes("event: ready"));
  assert.ok(seen.includes("event: ready\n"), "ready arrived");
  const ready = seen.indexOf("event: ready");
  assert.ok(seen.lastIndexOf("id: ", ready) >= 0, "replayed events came first");
  const readyChunk = seen.split("\n\n").find((c) => c.includes("event: ready"))!;
  assert.ok(!readyChunk.includes("id:"), "ready carries no id, so it never affects resume");

  emit({ type: "conductor.state", state: "idle" });
  seen += await readUntil(reader, (t) => t.includes("conductor.state"));
  assert.ok(seen.indexOf("event: ready") < seen.lastIndexOf("conductor.state"), "a live event comes after ready");
  controller.abort();
});

test("a body that is not a JSON object is a 400", async () => {
  for (const body of [null, [], "text", 5]) {
    const put = await call("PUT", "/v1/appearance", body);
    assert.equal(put.status, 400, JSON.stringify(body));
    assert.match(put.body.error ?? "", /JSON object/);
  }
});

const withStore = async (run: (ctx: { gateway: Gateway; store: ThemeStore; userDir: string }) => Promise<void>) => {
  const folder = mkdtempSync(join(tmpdir(), "tacet-theme-gw2-"));
  const userDir = join(folder, "themes");
  mkdirSync(userDir);
  const store = new ThemeStore({ userDir });
  const second = new Gateway({
    auth,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: idle,
    profiles: [],
    projectRoot: folder,
    availableProfiles: [],
    rulesFile: join(folder, "rules.json"),
    themes: store,
  });
  await second.listen();
  try {
    await run({ gateway: second, store, userDir });
  } finally {
    await second.shutdown();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
};

test("a theme file added while running shows in the list and fires the appearance listeners", async () => {
  await withStore(async ({ gateway: gw, store, userDir }) => {
    let fired = 0;
    gw.onAppearance(() => fired++);
    const forest = readFileSync(join(builtinThemesDir(), "forest.json"), "utf8");
    writeFileSync(join(userDir, "fresh.json"), JSON.stringify({ ...JSON.parse(forest), name: "Fresh" }));
    store.reload();
    assert.ok(gw.listThemes().some((t) => t.id === "fresh" && t.file));
    assert.equal(fired, 1);
    unlinkSync(join(userDir, "fresh.json"));
    store.reload();
    assert.ok(!gw.listThemes().some((t) => t.id === "fresh"));
    assert.equal(fired, 2);
  });
});

test("the appearance event carries the note about a file that would not load", async () => {
  await withStore(async ({ gateway: gw, store, userDir }) => {
    const controller = new AbortController();
    const response = await fetch(`${gw.url}/v1/events`, { headers: { authorization: `Bearer ${auth.token}` }, signal: controller.signal });
    const reader = response.body!.getReader();
    await readUntil(reader, (t) => t.includes("event: ready"));
    writeFileSync(join(userDir, "oops.json"), "{");
    store.reload();
    const text = await readUntil(reader, (t) => t.includes('"note"'));
    controller.abort();
    const chunk = text.split("\n\n").find((c) => c.includes('"note"'))!;
    assert.ok(chunk.startsWith("event: appearance\n"));
    assert.match((JSON.parse(chunk.split("data: ")[1]!) as { note: string }).note, /oops\.json/);
    assert.ok(!chunk.includes("id:"));
  });
});

test("a file already broken at start is announced to the first surface that connects", async () => {
  const folder = mkdtempSync(join(tmpdir(), "tacet-theme-gw3-"));
  const userDir = join(folder, "themes");
  mkdirSync(userDir);
  writeFileSync(join(userDir, "early.json"), "{");
  const store = new ThemeStore({ userDir });
  const gw = new Gateway({ auth, storage: new MemoryStorage(), runner: new LocalProcessRunner(), adapter: idle, profiles: [], projectRoot: folder, availableProfiles: [], rulesFile: join(folder, "rules.json"), themes: store });
  try {
    const notes: Array<string | undefined> = [];
    gw.onAppearance((_s, note) => notes.push(note));
    assert.match(notes[0] ?? "", /early\.json/);
    const again: Array<string | undefined> = [];
    gw.onAppearance((_s, note) => again.push(note));
    assert.deepEqual(again, []);
  } finally {
    await gw.shutdown();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
});
