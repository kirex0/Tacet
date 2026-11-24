/** Who did what: changes that come through the API name the person behind them; nobody else's do. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { GatewayEvent } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { HostedAuth } from "../src/providers/hosted-auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { render } from "ink";
import { readFileSync } from "node:fs";
import { PassThrough, Writable } from "node:stream";
import { createElement } from "react";
import { initial, reduce } from "../gui/src/reducer.js";
import { DEFAULT_APPEARANCE, type AppearanceState } from "../src/theme/appearance.js";
import { parseTheme } from "../src/theme/schema.js";
import { App, type TuiGateway } from "../src/tui/app.js";
import { fakeIssuer, raw, settingsFor, startHosted } from "./fixtures/hosted.js";

const tacet = parseTheme("tacet", readFileSync("themes/tacet.json", "utf8")).theme!;

const h = { host: "tacet.test", "content-type": "application/json" };
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

/** A stand-in agent whose turns last until they are cancelled. */
class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  private finish?: (reason: string) => void;
  constructor(readonly options: StartSessionOptions) {}
  prompt() {
    return new Promise<{ stopReason: string }>((resolve) => (this.finish = (stopReason) => resolve({ stopReason })));
  }
  async cancel() {
    this.finish?.("cancelled");
  }
  async close() {
    this.finish?.("cancelled");
  }
}

let root: string;
let gateway: Gateway;
let port: number;
let localToken: string;
let umaToken: string;
let auth: HostedAuth;

before(async () => {
  root = mkdtempSync(join(tmpdir(), "tacet-actor-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.ts"), "export const app = 1;\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");

  const settings = settingsFor({ serverKeyHashes: [sha256("server-key")], sessionSecret: new Uint8Array(randomBytes(32)) });
  auth = new HostedAuth({ issuers: [], sessionSecret: settings.sessionSecret, publicUrl: settings.publicUrl });
  const local = new LocalTokenAuth();
  const adapter: AgentAdapter = { start: async (o) => new Session(o) };
  gateway = new Gateway({
    auth: local,
    publicAuth: auth,
    server: settings,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles: [{ name: "alpha", agent: "alpha", command: "x" }],
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    conductorProfile: "alpha",
    availableProfiles: ["alpha"],
  });
  await gateway.listen();
  port = gateway.publicPort!;
  localToken = local.token;
  umaToken = (await auth.mint({ userId: "u1", tenantId: settings.publicUrl, name: "Uma" }, 3600)).token;
});
after(async () => {
  await gateway.shutdown();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const uma = { userId: "u1", name: "Uma" };
const api = async (method: string, path: string, body?: unknown) => {
  const r = await raw(port, method, `/v1${path}`, { ...h, authorization: `Bearer ${umaToken}` }, body === undefined ? undefined : JSON.stringify(body));
  assert.equal(r.status, 200, r.body);
  return JSON.parse(r.body).result;
};
const events = async (): Promise<Array<GatewayEvent & Record<string, any>>> => {
  const log: GatewayEvent[] = [];
  const off = await gateway.subscribe((e) => log.push(e), 0);
  off();
  return log as never;
};
const worker = async () => (await gateway.startWorker({ taskId: `T-${Math.random().toString(36).slice(2, 6)}`, brief: "work" })).id;

test("a chat message through the API names its sender", async () => {
  await api("POST", "/chat/messages", { text: "hello" });
  assert.deepEqual((await events()).find((e) => e.type === "chat.message" && e.from === "human")?.actor, uma);
});

test("an interrupt names who asked, and the conductor's own reply names nobody", async () => {
  const before = (await events()).length;
  await api("POST", "/chat/messages", { text: "think about it" });
  const busy = Date.now() + 10_000;
  while (!(gateway as any).conductor.busy && Date.now() < busy) await new Promise((resolve) => setTimeout(resolve, 20));
  await api("POST", "/chat/interrupt", {});
  const reply = Date.now() + 10_000;
  const said = () => events().then((log) => log.slice(before).filter((e) => e.type === "chat.message" && e.from === "conductor"));
  while ((await said()).length === 0 && Date.now() < reply) await new Promise((resolve) => setTimeout(resolve, 20));
  const replies = await said();
  // The gateway wrote this reply itself when the turn ended: it is the conductor's, not Uma's.
  assert.equal(replies.length, 1);
  assert.match(replies[0]!.text, /stop reason "cancelled"/);
  assert.equal("actor" in replies[0]!, false);
  const asked = (await events()).slice(before).filter((e) => e.type === "conductor.interrupt_requested");
  assert.deepEqual(asked.map((e) => e.actor), [uma]);
});

test("an interrupt from inside the gateway names nobody and emits nothing", async () => {
  const before = (await events()).length;
  await gateway.interruptConductor();
  assert.equal((await events()).slice(before).some((e) => e.type === "conductor.interrupt_requested"), false);
});

test("a message to a worker and a stop request are recorded", async () => {
  const id = await worker();
  await api("POST", `/workers/${id}/messages`, { text: "go on" });
  await api("POST", `/workers/${id}/stop`, { now: true });
  const log = await events();
  const said = log.find((e) => e.type === "worker.message" && e.workerId === id)!;
  assert.deepEqual([said.workerId, said.text, said.actor], [id, "go on", uma]);
  const stop = log.find((e) => e.type === "worker.stop_requested" && e.workerId === id)!;
  assert.deepEqual([stop.workerId, stop.now, stop.actor?.userId], [id, true, "u1"]);
});

test("the conductor's message to a worker, and a stop it asks for, name nobody", async () => {
  const id = await worker();
  await gateway.sendToWorker(id, "from the conductor");
  await gateway.stopWorker(id, { now: true });
  const log = await events();
  assert.equal(log.some((e) => e.type === "worker.message" && e.workerId === id), false);
  assert.equal(log.some((e) => e.type === "worker.stop_requested" && e.workerId === id), false);
});

test("rule, model and schedule changes name who made them", async () => {
  const rule = await api("POST", "/rules", { text: "be kind", scope: "all" });
  await api("DELETE", `/rules/${rule.id}`);
  await api("PUT", "/models", { conductorModel: null });
  await (gateway as any).schedules.set({ name: "nightly", prompt: "tidy", every: "1d", createdAt: new Date().toISOString() });
  await api("POST", "/schedules/nightly/pause");
  await api("POST", "/schedules/nightly/resume");
  await api("POST", "/schedules/nightly/run");
  await api("DELETE", "/schedules/nightly");
  const log = await events();
  const by = (type: string) => log.filter((e) => e.type === type).map((e) => e.actor?.userId);
  assert.deepEqual(by("rule.changed"), ["u1", "u1"]);
  assert.deepEqual(by("models.changed"), ["u1"]);
  assert.deepEqual(by("schedule.changed"), ["u1", "u1", "u1", "u1"]);
  assert.deepEqual(by("schedule.run"), ["u1"]);
});

test("a schedule that fires on its timer names nobody", async () => {
  await (gateway as any).schedules.set({ name: "tick", prompt: "tick", every: "5m", createdAt: new Date().toISOString() });
  const before = (await events()).length;
  gateway.runSchedules(new Date(Date.now() + 3_600_000));
  const log = (await events()).slice(before);
  const run = log.filter((e) => e.type === "schedule.run" || e.type === "schedule.changed");
  assert.ok(run.length > 0);
  assert.ok(run.every((e) => !("actor" in e)));
});

test("answering a card names the person and keeps the old by field", async () => {
  const id = await worker();
  (gateway as any).askQuestion((gateway as any).worker(id), { question: "which one?", category: "scope", options: ["a", "b"] });
  const card = gateway.listCards().find((c) => c.workerId === id)!;
  await api("POST", `/cards/${card.id}/answer`, { optionId: "o1" });
  const log = await events();
  const answered = log.find((e) => e.type === "question.answered" && e.workerId === id)!;
  assert.equal(answered.by, "human");
  assert.equal(answered.actor?.userId, "u1");
  assert.equal(log.find((e) => e.type === "card.resolved" && e.card.id === card.id)?.actor?.userId, "u1");
  await gateway.stopWorker(id, { now: true });
});

test("clearing the conversation names the person", async () => {
  await (gateway as any).saveConductor();
  (gateway as any).conductor.resumeId = "r1";
  await api("POST", "/chat/clear");
  assert.equal((await events()).find((e) => e.type === "chat.cleared")?.actor?.userId, "u1");
});

test("issuing a pass records a sign-in for that user", async () => {
  const r = await raw(port, "POST", "/v1/passes", { ...h, authorization: "Bearer server-key" }, '{"userId":"u7"}');
  assert.equal(r.status, 200, r.body);
  const started = (await events()).find((e) => e.type === "session.started")!;
  assert.deepEqual([started.method, started.actor], ["pass", { userId: "u7" }]);
});

test("the local listener records the local user", async () => {
  const before = (await events()).length;
  const r = await fetch(`${gateway.url}/v1/chat/messages`, { method: "POST", headers: { authorization: `Bearer ${localToken}`, "content-type": "application/json" }, body: '{"text":"from here"}' });
  assert.equal(r.status, 200);
  const sent = (await events()).slice(before).find((e) => e.type === "chat.message" && e.text === "from here")!;
  assert.deepEqual(sent.actor, { userId: "local" });
});

test("no token and no server key reach the event log", async () => {
  const log = JSON.stringify(await events());
  assert.equal(log.includes(umaToken), false);
  assert.equal(log.includes("server-key"), false);
});

test("the redirect sign-in records a sign-in too", async () => {
  const idp = await fakeIssuer();
  const issuer = { issuer: idp.issuer, audience: "tacet-client", require: [] };
  const settings = settingsFor({ issuers: [issuer], login: { issuer, clientId: "tacet-client", scopes: ["openid"] } });
  const hosted = await startHosted({ settings, publicAuth: new HostedAuth({ issuers: settings.issuers, sessionSecret: settings.sessionSecret, publicUrl: settings.publicUrl }) });
  try {
    idp.nextUser({ sub: "u9", name: "Una" });
    const start = await raw(hosted.port, "GET", "/auth/login", { host: "tacet.test" });
    const back = new URL((await fetch(start.headers.location!, { redirect: "manual" })).headers.get("location")!);
    const cookie = String(start.headers["set-cookie"]).split(";")[0]!;
    const done = await raw(hosted.port, "GET", back.pathname + back.search, { host: "tacet.test", cookie });
    assert.equal(done.status, 302);
    const log: GatewayEvent[] = [];
    (await hosted.gateway.subscribe((e) => log.push(e), 0))();
    const started = log.find((e) => e.type === "session.started")!;
    assert.deepEqual([(started as any).method, (started as any).actor], ["login", { userId: "u9", name: "Una" }]);
  } finally {
    await hosted.close();
    await idp.close();
  }
});

test("a site token used directly is not a sign-in", async () => {
  const before = (await events()).filter((e) => e.type === "session.started").length;
  await api("GET", "/state");
  assert.equal((await events()).filter((e) => e.type === "session.started").length, before);
});

class Sink extends Writable {
  columns = 100;
  rows = 30;
  isTTY = true;
  text = "";
  override _write(chunk: unknown, _encoding: string, done: () => void): void {
    this.text += String(chunk);
    done();
  }
}
class Keys extends PassThrough {
  isTTY = true;
  setRawMode(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
}

test("both front ends ignore event types they do not know", async () => {
  const unknown = [
    { type: "worker.message", workerId: "w1", text: "private words", actor: uma },
    { type: "worker.stop_requested", workerId: "w1", now: false, actor: uma },
    { type: "conductor.interrupt_requested", actor: uma },
    { type: "session.started", method: "pass", actor: uma },
  ];
  // The web GUI's reducer changes nothing but its place in the log.
  let state = initial;
  unknown.forEach((body, i) => {
    state = reduce(state, { type: "event", event: { ...body, seq: i + 1, at: new Date().toISOString() } as GatewayEvent });
  });
  assert.deepEqual({ ...state, lastSeq: 0 }, { ...initial, lastSeq: 0 });

  // The terminal UI takes them without throwing and shows nothing for them.
  let listener: ((event: GatewayEvent) => void) | undefined;
  const stub = {
    subscribe: async (l: (event: GatewayEvent) => void) => {
      listener = l;
      return () => {};
    },
    chat: () => {},
    clearConversation: async () => ({ cleared: false }),
    answerCard: async () => {},
    snapshot: async () => ({ models: { conductor: { profile: null, model: null }, workers: {} } }) as never,
    listModels: async () => [],
    listModelChoices: async () => [],
    setModels: async () => ({}) as never,
    listSchedules: () => [],
    listScheduleRuns: () => [],
    runScheduleNow: async () => ({}) as never,
    setSchedulePaused: async () => ({}) as never,
    workflowCommands: async () => ({ workflows: [], agent: null }),
    stopWorker: async () => {},
    listWorkerFiles: () => ({ files: [], truncated: false }),
    listThemes: () => [],
    getAppearance: () => ({ appearance: { ...DEFAULT_APPEARANCE }, theme: { id: "tacet", file: tacet } }) as AppearanceState,
    setAppearance: () => ({}) as never,
    onAppearance: () => () => {},
    loginLink: () => "",
    shutdown: async () => {},
  } satisfies TuiGateway;
  const out = new Sink();
  const app = render(createElement(App, { gateway: stub, title: "test", caps: { depth: "truecolor", ascii: false }, background: "dark", signals: { reduced: false, ssh: false } }), {
    stdout: out as never,
    stdin: new Keys() as never,
    patchConsole: false,
    exitOnCtrlC: false,
    interactive: true,
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    unknown.forEach((body, i) => assert.doesNotThrow(() => listener!({ ...body, seq: i + 1, at: new Date().toISOString() } as GatewayEvent)));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(out.text.includes("private words"), false);
  } finally {
    app.unmount();
  }
});

test("a stop asked for a worker that is already stopped records nothing", async () => {
  const id = await worker();
  await gateway.stopWorker(id, { now: true });
  const before = (await events()).length;
  await api("POST", `/workers/${id}/stop`, { now: true });
  assert.equal((await events()).slice(before).some((e) => e.type === "worker.stop_requested"), false);
});

test("a rule saved from a card names the person who answered it", async () => {
  const proposed = (await gateway.handleTool({ role: "conductor" }, "rule_set", { text: "use tabs", scope: "all" })) as { pending_card: string };
  const before = (await events()).length;
  await api("POST", `/cards/${proposed.pending_card}/answer`, { optionId: "accept" });
  const changed = (await events()).slice(before).filter((e) => e.type === "rule.changed");
  assert.deepEqual(changed.map((e) => e.actor), [uma]);
  assert.ok(gateway.listRules().some((rule) => rule.text === "use tabs"));
});
