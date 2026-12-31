/**
 * Models: a name said loosely becomes an id the agent offers, and the choice can come from a request,
 * a routing rule, the review settings or the project's defaults, and be changed while running.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AcpAdapter } from "../src/adapters/acp.js";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { classifyFailure } from "../src/agents/health.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { resolveModel } from "../src/models.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

/** What a real Claude Code agent reports, in its order. */
const CLAUDE = ["default", "opus", "claude-fable-5-2", "sonnet", "haiku", "claude-fable-5-1", "claude-haiku-4-5-20251001", "claude-sonnet-5", "claude-opus-5", "claude-fable-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6"];

function startupAgent(options: { crash?: boolean; missing?: boolean; rpcError?: { code: number; message: string; data?: unknown } } = {}) {
  const liveId = "claude-fable-5-2[1m]";
  const selected: string[] = [];
  let kills = 0;
  let output!: ReadableStreamDefaultController<Uint8Array>;
  let exit!: (result: { code: number | null; error?: Error }) => void;
  let drain!: () => void;
  let stderr!: (line: string) => void;
  const exited = new Promise<{ code: number | null; error?: Error }>((resolve) => { exit = resolve; });
  const stderrClosed = new Promise<void>((resolve) => { drain = resolve; });
  // A command that cannot be spawned has its stderr closed at once, as the real runner sees it. Left open, the
  // adapter's wait for it rests on an unref'd timer alone, and Node 22 ends the test's event loop before it fires.
  if (options.missing) { exit({ code: null, error: new Error("spawn test-agent ENOENT") }); drain(); }
  const stdout = new ReadableStream<Uint8Array>({ start(controller) { output = controller; } });
  const stdin = new WritableStream<Uint8Array>({
    write(chunk) {
      const { id, method, params } = JSON.parse(new TextDecoder().decode(chunk));
      if (method === "session/new" && options.crash) {
        output.close();
        setTimeout(() => {
          exit({ code: 7 });
          setImmediate(() => {
            stderr("native binary failed to initialize");
            for (let i = 0; i < 50; i++) stderr(`[session/create] phase=timing-${i}`);
            drain();
          });
        }, 10);
        return;
      }
      if (method === "session/set_config_option") selected.push(params.value);
      const result = method === "initialize" ? { protocolVersion: params.protocolVersion }
        : method === "session/new" ? {
          sessionId: "startup-test",
          configOptions: [{ id: "model", category: "model", type: "select", name: "Model", currentValue: liveId, options: [{ value: liveId, name: "Fable 5.2 (1M context)" }] }],
        } : { configOptions: [] };
      const response = method === "session/set_config_option" && options.rpcError ? { error: options.rpcError } : { result };
      output.enqueue(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\n"));
    },
  });
  const start = (model?: string, modelRequest?: StartSessionOptions["modelRequest"]) => new AcpAdapter().start({
    profile: { name: "claude", agent: "claude", command: "test-agent" },
    cwd: process.cwd(),
    model,
    modelRequest,
    runner: { async start() {
      return {
        stdin, stdout, exited, stderrClosed,
        onStderrLine(listener) { stderr = listener; },
        kill() { kills++; exit({ code: 1 }); drain(); },
      };
    } },
    hooks: {
      onLog() {},
      onUpdate() {},
      async onPermission() { return { outcome: "cancelled", reason: "unexpected permission request" }; },
      async onQuestion() { return { action: "cancel" }; },
    },
  });
  return { start, selected, liveId, get kills() { return kills; } };
}

test("ACP keeps the staged model RPC error when cleanup exits with code 1", async () => {
  const agent = startupAgent({ rpcError: { code: -32602, message: "model is unavailable for this account" } });
  await assert.rejects(agent.start(agent.liveId), { message: "model selection: model is unavailable for this account" });
  assert.equal(agent.kills, 1);
});

test("ACP startup keeps the reason an agent sends in the error's data, and reads an expired login from it", async () => {
  const details = "Unable to validate model: OAuth refresh token is no longer valid; run /login to re-authenticate";
  const agent = startupAgent({ rpcError: { code: -32603, message: "Internal error", data: { details } } });
  await assert.rejects(agent.start(agent.liveId), (error: Error) => {
    assert.equal(error.message, `model selection: Internal error: ${details}`);
    assert.equal(classifyFailure(error.message), "login");
    return true;
  });
  const other = startupAgent({ rpcError: { code: -32603, message: "Internal error", data: { reason: "x" } } });
  await assert.rejects(other.start(other.liveId), { message: 'model selection: Internal error: {"reason":"x"}' });
  assert.equal(classifyFailure("Internal error: run /login"), "login");
  assert.equal(classifyFailure("could not login to the build server"), undefined);
});

test("ACP recognizes an authentication refusal during model selection", async () => {
  const agent = startupAgent({ rpcError: { code: -32000, message: "renew your credentials" } });
  await assert.rejects(agent.start(agent.liveId), (error: Error) => {
    assert.match(error.message, /model selection: Authentication required: renew your credentials/);
    assert.equal(classifyFailure(error.message), "login");
    return true;
  });
});

test("ACP reports a spontaneous startup exit and drains stderr after exit", async () => {
  const agent = startupAgent({ crash: true });
  await assert.rejects(agent.start(), /session creation: .*exited with code 7 during startup[\s\S]*native binary failed to initialize/);
  assert.equal(agent.kills, 0);
});

test("ACP names a missing command and keeps the spawn failure", async () => {
  const agent = startupAgent({ missing: true });
  await assert.rejects(agent.start(), (error: Error) => {
    assert.match(error.message, /initialization: could not start "test-agent": spawn test-agent ENOENT; "test-agent" is not installed or not on PATH/);
    assert.equal(classifyFailure(error.message), "crash");
    return true;
  });
  assert.equal(agent.kills, 0);
});

test("ACP does not guess when the live catalogue does not offer the request", async () => {
  const agent = startupAgent();
  await assert.rejects(agent.start("fable", { name: "fable 9" }), /model selection: claude has no model matching "fable 9"\. It offers: claude-fable-5-2\[1m\] \(Fable 5\.2/);
  assert.deepEqual(agent.selected, []);
  assert.equal(agent.kills, 1);
});

test("a context-window suffix does not hide a version, and two suffixes are not guessed between", () => {
  const live = ["default", "claude-fable-5-2[1m]", "sonnet"];
  assert.equal(resolveModel(live, "fable 5.2"), "claude-fable-5-2[1m]");
  assert.equal(resolveModel(live, "claude-fable-5-2"), "claude-fable-5-2[1m]");
  assert.equal(resolveModel(live, "fable"), "claude-fable-5-2[1m]");
  assert.throws(() => resolveModel(["claude-fable-5-2", "claude-fable-5-2[1m]"], "fable 5.2"), /more than one model matching "fable 5\.2"\. It offers: claude-fable-5-2, claude-fable-5-2\[1m\]/);
  assert.equal(resolveModel(["claude-fable-5-2", "claude-fable-5-2[1m]"], "claude-fable-5-2[1m]"), "claude-fable-5-2[1m]");
  assert.throws(() => resolveModel(live, "fable 5.3"), /has no model matching/);
});

test("ACP resolves stale and absent cached IDs against the live model catalogue", async () => {
  for (const [cached, name] of [["fable", "fable 5.2"], [undefined, "fable"], ["retired", "fast"]] as const) {
    const agent = startupAgent();
    const session = await agent.start(cached, { name, aliases: { fast: "fable 5.2" } });
    try {
      assert.deepEqual(agent.selected, [agent.liveId]);
    } finally {
      await session.close();
    }
  }
});

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: true, needsLogin: false };
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  readonly setModelCalls: string[] = [];
  closed = false;
  setModel?: (model: string) => Promise<void>;
  constructor(readonly options: StartSessionOptions, readonly availableModels: string[], private readonly world: World) {
    if (world.canSetModel) this.setModel = async (model) => void this.setModelCalls.push(model);
  }
  async prompt(text: string) {
    this.prompts.push(text);
    await this.world.onPrompt(this, text);
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {
    this.closed = true;
  }
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  canSetModel = true;
  models: Record<string, string[]> = { alpha: CLAUDE, beta: ["only-one"], boss: CLAUDE };
  onPrompt: (session: Session, text: string) => unknown = () => {};
  async start(options: StartSessionOptions) {
    const session = new Session(options, this.models[options.profile.name] ?? [], this);
    this.sessions.push(session);
    return session;
  }
  /** Sessions opened only to read a model list carry no tools. */
  get probes() {
    return this.sessions.filter((s) => !s.options.mcpServers);
  }
  of(profile: string) {
    return this.sessions.filter((s) => s.options.profile.name === profile && s.options.mcpServers);
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "beta", agent: "beta", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
let repo: string;
let world: World;
let gateway: Gateway;
let events: GatewayEvent[];
let storage: MemoryStorage;
let auth: LocalTokenAuth;
const conductor = { role: "conductor" as const };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const unique = () => Math.random().toString(36).slice(2);

async function fresh(overrides: Partial<GatewayOptions> = {}, keep?: { storage: MemoryStorage; world: World }): Promise<void> {
  await gateway?.shutdown();
  world = keep?.world ?? new World();
  storage = keep?.storage ?? new MemoryStorage();
  events = [];
  auth = new LocalTokenAuth();
  gateway = new Gateway({
    auth,
    storage,
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha", "beta", "boss"],
    rulesFile: join(repo, ".tacet", `rules-${unique()}.json`),
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

const startWorker = async (args: Record<string, unknown>) =>
  (await gateway.handleTool(conductor, "worker_start", { task: `T-${unique()}`, brief: "do it", ...args })) as { worker_id: string; model: string | null };
const workerModelOf = async (id: string) => {
  const session = () => world.sessions.find((s) => s.sessionId === gateway.readWorker(id).worker.sessionId);
  await until(() => session() !== undefined, "the worker to start");
  return session()!.options.model;
};

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-models-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("resolveModel: exact, alias, first whole-token match, no partial words, and what is offered on failure", () => {
  assert.equal(resolveModel(CLAUDE, "  Sonnet "), "sonnet", "an exact entry beats the token match on claude-sonnet-5");
  assert.equal(resolveModel(CLAUDE, "claude-opus-5"), "claude-opus-5");
  assert.equal(resolveModel(CLAUDE, "fable"), "claude-fable-5-2", "the agent's own order decides");
  assert.equal(resolveModel(["gpt-4.1", "gpt-5"], "1"), "gpt-4.1", "dots and spaces separate tokens too");
  assert.equal(resolveModel(CLAUDE, "fast", { fast: "haiku" }), "haiku");
  assert.equal(resolveModel(CLAUDE, "BEST", { best: "claude-fable-5" }), "claude-fable-5");
  assert.throws(() => resolveModel(CLAUDE, "son"), /has no model matching "son"\. It offers: default, opus, claude-fable-5-2/);
  // One level only: an alias pointing at another alias is looked up as a model name.
  assert.throws(() => resolveModel(CLAUDE, "a", { a: "b", b: "haiku" }), /no model matching "a"/);
  assert.throws(() => resolveModel([], "sonnet", {}, "codex"), /^Error: codex offers no choice of model\.$/);
  assert.throws(() => resolveModel(["x", "y"], "z", {}, "codex"), /^Error: codex has no model matching "z"\. It offers: x, y\.$/);
});

test("a worker's model: the request, then a routing rule; otherwise Tacet selects nothing", async () => {
  await fresh();
  // Nothing said about models: the agent's own configuration decides, for plain workers and workflows alike.
  const plain = await startWorker({});
  assert.equal(plain.model, null);
  assert.equal(await workerModelOf(plain.worker_id), undefined, "no model is selected on its session");
  const workflow = await startWorker({ command: "/design" });
  assert.equal(await workerModelOf(workflow.worker_id), undefined);

  await gateway.addRule({ text: "opus for implementation", scope: "phase:implementation", kind: "routing", model: "opus" });
  const routed = await startWorker({ phase: "implementation" });
  assert.equal(routed.model, "opus");
  const unrouted = await startWorker({ phase: "analysis" });
  assert.equal(unrouted.model, null, "a rule reaches only the work it is scoped to");

  const named = await startWorker({ phase: "implementation", model: "fable" });
  assert.equal(named.model, "claude-fable-5-2", "what was said is resolved, and beats the rule");
  assert.equal(await workerModelOf(named.worker_id), "claude-fable-5-2");
  assert.equal(world.of("alpha").find((session) => session.options.model === named.model)?.options.modelRequest?.name, "fable");
  const namedWorkflow = await startWorker({ command: "/design", model: "sonnet" });
  assert.equal(namedWorkflow.model, "sonnet", "a model named for a workflow is used");
});

test("a routing rule's model goes through the resolver too", async () => {
  await fresh();
  await gateway.addRule({ text: "sonnet for review-ish work", scope: "phase:analysis", kind: "routing", model: "sonet" });
  // A misspelling matches nothing, and a rule with a bad model fails the start the same way a request does.
  await assert.rejects(startWorker({ phase: "analysis" }), /no model matching "sonet"/);
});

test("an unknown model fails the start with what the agent offers, and nothing is created", async () => {
  await fresh();
  await assert.rejects(startWorker({ model: "gpt" }), /alpha has no model matching "gpt"\. It offers: default, opus, claude-fable-5-2, sonnet/);
  assert.equal((await gateway.listWorkers()).length, 0);
  assert.equal(world.of("alpha").length, 0);
});

test("a model is resolved against the agent that will run it", async () => {
  await fresh();
  const other = await startWorker({ profile: "beta" });
  assert.equal(other.model, null);
  await assert.rejects(startWorker({ profile: "beta", model: "haiku" }), /beta has no model matching "haiku"\. It offers: only-one\./);
});

test("review_start takes a model; review.model is the default for reviewers", async () => {
  const finished = async (): Promise<string> => {
    world.onPrompt = async (session, text) => {
      const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
      if (text.startsWith("You are a worker in Tacet")) {
        writeFileSync(join(me.cwd, `f-${unique()}.js`), "exports.x = 1;\n");
        await gateway.handleTool({ role: "worker", workerId: me.id }, "report", { summary: "done", status: "done" });
      }
    };
    const worker = await startWorker({});
    await until(() => gateway.readWorker(worker.worker_id).worker.lastReport?.status === "done", "the report");
    await until(() => gateway.readWorker(worker.worker_id).worker.state === "idle", "idle");
    return worker.worker_id;
  };

  await fresh({ review: { model: "haiku" } });
  const id = await finished();
  const byConfig = (await gateway.handleTool(conductor, "review_start", { worker_id: id })) as { reviewer_id: string; model: string };
  assert.equal(byConfig.model, "haiku", "review.model is used for a reviewer");
  assert.equal(gateway.readWorker(byConfig.reviewer_id).worker.model, "haiku");

  // Another finished worker, since this one is already under review.
  const second = await finished();
  const named = (await gateway.handleTool(conductor, "review_start", { worker_id: second, model: "sonnet" })) as { reviewer_id: string; model: string };
  assert.equal(named.model, "sonnet", "an explicit model beats review.model");
  assert.equal(await workerModelOf(named.reviewer_id), "sonnet");

  await fresh();
  const plainId = await finished();
  const plain = (await gateway.handleTool(conductor, "review_start", { worker_id: plainId, model: "nonesuch" }).catch((e: Error) => e)) as Error;
  assert.match(plain.message, /no model matching "nonesuch"/);
  assert.equal((await gateway.listWorkers()).length, 1, "no reviewer was created");
});

test("model_list reports the catalogue, the conductor's model and the aliases", async () => {
  await fresh({ conductorModel: "opus", conductorProfile: "boss", modelAliases: { fast: "haiku" } });
  const listed = (await gateway.handleTool(conductor, "model_list", {})) as { profile: string; models: string[]; details: unknown[]; conductor_model: string; aliases: Record<string, string> };
  assert.deepEqual(listed, { profile: "alpha", models: CLAUDE, details: [], conductor_model: "opus", aliases: { fast: "haiku" } });
  const other = (await gateway.handleTool(conductor, "model_list", { profile: "beta" })) as { models: string[] };
  assert.deepEqual(other.models, ["only-one"]);
});

test("the conductor starts with conductorModel; setModels switches an idle one in place", async () => {
  await fresh({ conductorProfile: "boss", conductorModel: "sonnet" });
  gateway.chat("hello");
  await until(() => gateway.isQuiet() && world.of("boss").length === 1 && world.of("boss")[0]!.prompts.length === 1, "the first turn");
  const session = world.of("boss")[0]!;
  assert.equal(session.options.model, "sonnet");

  const settings = await gateway.setModels({ conductorModel: "haiku" });
  assert.deepEqual(session.setModelCalls, ["haiku"]);
  assert.equal(world.of("boss").length, 1, "the same session carries on");
  assert.deepEqual(settings.conductor, { profile: "boss", model: "haiku" });
  assert.deepEqual(events.filter((e) => e.type === "models.changed").map((e) => (e.type === "models.changed" ? e.models.conductor.model : null)), ["haiku"]);
});

test("a model chosen during a turn is applied when the turn ends", async () => {
  await fresh({ conductorProfile: "boss" });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  world.onPrompt = async (session) => {
    if (session.options.profile.name === "boss") await gate;
  };
  gateway.chat("think about it");
  await until(() => world.of("boss")[0]?.prompts.length === 1, "the turn to start");
  const session = world.of("boss")[0]!;

  await gateway.setModels({ conductorModel: "fable" });
  assert.deepEqual(session.setModelCalls, [], "not while the turn runs");
  release();
  await until(() => session.setModelCalls.length === 1, "the model to be applied");
  assert.deepEqual(session.setModelCalls, ["claude-fable-5-2"]);
  await until(() => gateway.isQuiet(), "the turn to end");
});

test("clearing the conductor's model reopens the session by resume", async () => {
  await fresh({ conductorProfile: "boss", conductorModel: "sonnet" });
  gateway.chat("one");
  await until(() => gateway.isQuiet() && world.of("boss")[0]?.prompts.length === 1, "the first turn");
  const first = world.of("boss")[0]!;

  await gateway.setModels({ conductorModel: null });
  assert.equal(first.closed, true);
  assert.deepEqual(first.setModelCalls, []);
  gateway.chat("two");
  await until(() => world.of("boss").length === 2, "the session to reopen");
  const second = world.of("boss")[1]!;
  assert.equal(second.options.resumeSessionId, first.sessionId, "the conversation is kept");
  assert.equal(second.options.model, undefined, "back to the agent's default");
});

test("an agent that cannot change model mid-session is reopened by resume with the new model", async () => {
  world = new World();
  world.canSetModel = false;
  await fresh({ conductorProfile: "boss" }, { storage: new MemoryStorage(), world });
  gateway.chat("one");
  await until(() => gateway.isQuiet() && world.of("boss")[0]?.prompts.length === 1, "the first turn");
  const first = world.of("boss")[0]!;
  await gateway.setModels({ conductorModel: "opus" });
  assert.equal(first.closed, true);
  gateway.chat("two");
  await until(() => world.of("boss").length === 2, "the session to reopen");
  assert.deepEqual([world.of("boss")[1]!.options.resumeSessionId, world.of("boss")[1]!.options.model], [first.sessionId, "opus"]);
});

test("setModels writes only its own keys to the config file; a bad name changes nothing", async () => {
  const configFile = join(repo, ".tacet", `config-${unique()}.json`);
  writeFileSync(configFile, JSON.stringify({ trust: "ask", budget: { maxTurnsPerDay: 5 }, conductorModel: "sonnet" }));
  await fresh({ configFile, conductorProfile: "boss", conductorModel: "sonnet" });

  const settings = await gateway.setModels({ conductorModel: "fable" });
  assert.equal(settings.conductor.model, "claude-fable-5-2");
  assert.deepEqual(JSON.parse(readFileSync(configFile, "utf8")), { trust: "ask", budget: { maxTurnsPerDay: 5 }, conductorModel: "claude-fable-5-2" });

  const before = readFileSync(configFile, "utf8");
  await assert.rejects(gateway.setModels({ conductorModel: "nonesuch" }), /no model matching "nonesuch"/);
  assert.equal(readFileSync(configFile, "utf8"), before);
  assert.equal((await gateway.snapshot()).models.conductor.model, "claude-fable-5-2");
  await pause(50);
  assert.equal(events.filter((e) => e.type === "models.changed").length, 1);

  await gateway.setModels({ conductorModel: null });
  assert.deepEqual(JSON.parse(readFileSync(configFile, "utf8")), { trust: "ask", budget: { maxTurnsPerDay: 5 } });
  assert.equal((await gateway.snapshot()).models.conductor.model, null);
});

test("setModels creates the config file when it is missing, and writes nothing without a config path", async () => {
  const configFile = join(repo, ".tacet", `new-${unique()}.json`);
  await fresh({ configFile, conductorProfile: "boss" });
  await gateway.setModels({ conductorModel: "haiku" });
  assert.deepEqual(JSON.parse(readFileSync(configFile, "utf8")), { conductorModel: "haiku" });

  await fresh({ conductorProfile: "boss" });
  const settings = await gateway.setModels({ conductorModel: "haiku" });
  assert.equal(settings.conductor.model, "haiku");
  assert.equal(existsSync(join(repo, ".tacet", "config.json")), false);
});

test("the model list survives a restart without opening a probe session", async () => {
  await fresh();
  assert.deepEqual(await gateway.listModels("alpha"), CLAUDE);
  assert.equal(world.probes.length, 1);
  const stored = await storage.get<Record<string, { models: string[] }>>("state", "models");
  assert.deepEqual(stored?.alpha?.models, CLAUDE);

  const again = new World();
  await fresh({}, { storage, world: again });
  assert.deepEqual(await gateway.listModels("alpha"), CLAUDE);
  const started = await startWorker({ model: "fable" });
  assert.equal(started.model, "claude-fable-5-2");
  assert.equal(again.probes.length, 0, "the stored list was enough");
});

test("a session opened for real refreshes the list at no cost", async () => {
  await fresh();
  const started = await startWorker({});
  await workerModelOf(started.worker_id);
  assert.equal(world.probes.length, 0);
  assert.deepEqual(await gateway.listModels("alpha"), CLAUDE);
  assert.equal(world.probes.length, 0, "the worker's own session supplied the list");
});

test("API: GET and PUT /v1/models", async () => {
  await fresh({ conductorProfile: "boss", defaultWorkerProfile: "alpha" });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${gateway.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${auth.token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as { ok: boolean; result?: any; error?: string } };
  };

  const one = await call("GET", "/v1/models?profile=beta");
  assert.deepEqual([one.status, one.body.result], [200, { profile: "beta", models: ["only-one"], details: [{ id: "only-one" }] }]);

  const all = await call("GET", "/v1/models");
  assert.equal(all.status, 200);
  assert.deepEqual(Object.keys(all.body.result.catalogue).sort(), ["alpha", "boss"]);
  assert.deepEqual(all.body.result.catalogue.alpha, CLAUDE);
  assert.deepEqual(all.body.result.settings, { conductor: { profile: "boss", model: null }, worker: { profile: "alpha" }, reviewModel: null, aliases: {} });

  const good = await call("PUT", "/v1/models", { conductorModel: "fable" });
  assert.equal(good.status, 200);
  assert.deepEqual(good.body.result.conductor, { profile: "boss", model: "claude-fable-5-2" });
  const state = await call("GET", "/v1/state");
  assert.deepEqual(state.body.result.models, good.body.result);

  const bad = await call("PUT", "/v1/models", { conductorModel: "nonesuch" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error!, /boss has no model matching "nonesuch"\. It offers: default, opus/);
  const wrongType = await call("PUT", "/v1/models", { conductorModel: 5 });
  assert.equal(wrongType.status, 400);
  // There is no blanket model for workers, and asking for one says where a model can be named instead.
  const blanket = await call("PUT", "/v1/models", { workerModel: "opus" });
  assert.equal(blanket.status, 400);
  assert.match(blanket.body.error!, /there is no default model for workers/);
  assert.equal((await gateway.snapshot()).models.conductor.model, "claude-fable-5-2");
});

test("the model flags are read from the command line", async () => {
  const { parseFlags } = await import("../src/settings.js");
  const { flags, rest } = parseFlags(["start", "--conductor-model", "sonnet", "--conductor", "claude-code"]);
  assert.deepEqual([flags.conductorModel, flags.conductor, rest], ["sonnet", "claude-code", ["start"]]);
});

test("a session that renames its selected model does not make that model's id unknown", async () => {
  await fresh();
  // Claude Code lists the model a session is running under a short name: "claude-fable-5-2" becomes "fable".
  const real = world.start.bind(world);
  world.start = async (options) => {
    const session = await real(options);
    if (options.model) (session as { availableModels: string[] }).availableModels = CLAUDE.map((m) => (m === options.model ? "renamed" : m));
    return session;
  };
  const first = await startWorker({ model: "fable" });
  assert.equal(first.model, "claude-fable-5-2");
  await workerModelOf(first.worker_id);
  const second = await startWorker({ model: "claude-fable-5-2" });
  assert.equal(second.model, "claude-fable-5-2", "the full id still resolves straight afterwards");
  assert.deepEqual(await gateway.listModels("alpha"), CLAUDE);
});

test("a full id saved earlier still resolves when the agent now lists that model under a short name", () => {
  const later = ["default", "opus", "fable", "sonnet", "haiku", "claude-fable-5-1", "claude-sonnet-5"];
  assert.equal(resolveModel(later, "claude-fable-5-2"), "fable");
  assert.equal(resolveModel(later, "claude-sonnet-5"), "claude-sonnet-5", "an exact entry still wins");
  assert.equal(resolveModel(later, "claude-opus-5"), "opus");
  assert.throws(() => resolveModel(later, "gpt-5-default"), /no model matching/, '"default" is never matched this way');
});

test("reading an agent's model list: names, groups, the older shape, and messages that say nothing about models", async () => {
  const { readModels } = await import("../src/adapters/acp.js");
  // Claude Code: a flat config option whose values are aliases and whose names say which model each is.
  const claude = readModels({
    configOptions: [
      { id: "mode", category: "mode", options: [{ value: "plan", name: "Plan" }] },
      { id: "model", category: "model", options: [{ value: "default", name: "Default (recommended)", description: "Opus 5.5" }, { value: "opus", name: "Opus 5.5", description: "Best for everyday tasks" }, { value: "claude-sonnet-5", name: "Sonnet 5" }] },
    ],
  });
  assert.equal(claude?.optionId, "model");
  assert.deepEqual(claude?.models, [
    { id: "default", name: "Default (recommended)", description: "Opus 5.5", group: undefined },
    { id: "opus", name: "Opus 5.5", description: "Best for everyday tasks", group: undefined },
    { id: "claude-sonnet-5", name: "Sonnet 5", description: undefined, group: undefined },
  ]);
  // Kiro: the name repeats the id, which tells nobody anything, so it is dropped.
  assert.deepEqual(readModels({ configOptions: [{ id: "model", category: "model", options: [{ value: "auto", name: "auto", description: "Chosen by task" }] }] })?.models, [{ id: "auto", name: undefined, description: "Chosen by task", group: undefined }]);
  // An agent that groups its models by provider: every model is found, with its heading.
  const grouped = readModels({ configOptions: [{ id: "llm", category: "model", options: [{ group: "anthropic", name: "Anthropic", options: [{ value: "a/opus", name: "Opus" }] }, { group: "openai", name: "OpenAI", options: [{ value: "o/gpt", name: "GPT" }, { value: "a/opus", name: "dup" }] }] }] });
  assert.equal(grouped?.optionId, "llm");
  assert.deepEqual(grouped?.models.map((m) => [m.id, m.name, m.group]), [["a/opus", "Opus", "Anthropic"], ["o/gpt", "GPT", "OpenAI"]]);
  // The older shape.
  const legacy = readModels({ models: { currentModelId: "m1", availableModels: [{ modelId: "m1", name: "Model One", description: "d" }, { modelId: "m2", name: "m2" }] } });
  assert.equal(legacy?.optionId, undefined);
  assert.deepEqual(legacy?.models.map((m) => [m.id, m.name]), [["m1", "Model One"], ["m2", undefined]]);
  // Nothing about models: undefined, so a list already known is not wiped by an unrelated update.
  assert.equal(readModels({ configOptions: [{ id: "mode", category: "mode", options: [] }] }), undefined);
  assert.equal(readModels({}), undefined);
  assert.equal(readModels(null), undefined);
});

test("a model can be asked for by the agent's own name for it, so a version finds the right one", () => {
  const ids = ["default", "opus", "fable", "sonnet", "haiku", "claude-sonnet-5", "claude-opus-4-8"];
  const labels = { default: "Default (recommended)", opus: "Opus 5.5", fable: "Fable 5.2", sonnet: "Sonnet 5.5", haiku: "Haiku 5.5", "claude-sonnet-5": "Sonnet 5", "claude-opus-4-8": "Opus 4.8" };
  const pick = (name: string) => resolveModel(ids, name, {}, "claude", labels);
  assert.equal(pick("Sonnet 5.5"), "sonnet");
  assert.equal(pick("sonnet 5"), "claude-sonnet-5", "the older one, not the newest");
  assert.equal(pick("claude opus 4.8"), "claude-opus-4-8");
  assert.equal(pick("Opus 5.5"), "opus");
  assert.equal(pick("sonnet"), "sonnet", "a bare alias is still an exact id");
  assert.throws(() => pick("claude-sonnet-9"), /no model matching/, "a saved id is not matched across versions");
  assert.equal(resolveModel(ids, "claude-fable-5-2", {}, "claude", labels), "fable", "but the same version under a short name is found");
  assert.throws(() => pick("sonnet 9"), /It offers: default \(Default \(recommended\)\), opus \(Opus 5\.5\), fable \(Fable 5\.2\)/, "and a miss says what each id really is");
});

test("the catalogue keeps the agent's names, and a list that arrives after the session opens is not missed", async () => {
  await fresh();
  const real = world.start.bind(world);
  // An agent like Kiro on a slow day: nothing with the new session, the list a moment later.
  world.start = async (options) => {
    const session = await real(options);
    const late = [{ id: "auto", description: "Chosen by task" }, { id: "big", name: "Big One" }];
    if (options.profile.name === "beta") {
      (session as { availableModels: string[] }).availableModels = options.awaitModels ? late.map((m) => m.id) : [];
      (session as { models?: unknown }).models = options.awaitModels ? late : [];
      if (!options.awaitModels) setTimeout(() => options.hooks.onModels?.(late), 30);
    }
    return session;
  };
  assert.deepEqual(await gateway.listModelChoices("beta"), [{ id: "auto", description: "Chosen by task" }, { id: "big", name: "Big One" }], "the session opened to read the list waits for it");
  const listed = (await gateway.handleTool(conductor, "model_list", { profile: "beta" })) as { models: string[]; details: Array<{ id: string; name?: string }> };
  assert.deepEqual([listed.models, listed.details.map((m) => m.name ?? null)], [["auto", "big"], [null, "Big One"]]);
  assert.equal((await startWorker({ profile: "beta", model: "big one" })).model, "big", "and the name resolves");

  // A fresh gateway whose first beta session is a worker: the late announcement fills the catalogue.
  await fresh();
  const again = world.start.bind(world);
  world.start = async (options) => {
    const session = await again(options);
    if (options.profile.name === "beta") {
      (session as { availableModels: string[] }).availableModels = [];
      setTimeout(() => options.hooks.onModels?.([{ id: "late-one", name: "Late One" }]), 30);
    }
    return session;
  };
  await startWorker({ profile: "beta" });
  await until(() => world.of("beta").length === 1, "the worker's session");
  await pause(80);
  assert.deepEqual(await gateway.listModelChoices("beta"), [{ id: "late-one", name: "Late One" }]);
  assert.equal(world.probes.length, 0, "without opening a session just to ask");
});
