/**
 * The gateway serves themes and appearance to both surfaces, and keeps them out of the event log.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
