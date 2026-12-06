/**
 * Several agents in one run: automatic choice, per-agent caps, a model or workflow that picks its agent,
 * workflows merged across agents, and the startup error helper. A stand-in adapter gives each profile
 * its own models and commands.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { commandMissing } from "../src/adapters/acp.js";
import type { AgentAdapter, AgentCommand, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { resolveSettings } from "../src/settings.js";

class FakeSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(
    readonly options: StartSessionOptions,
    readonly availableModels: string[],
    readonly commands: AgentCommand[],
  ) {}
  async prompt(text: string) {
    this.prompts.push(text);
    this.options.hooks.onUpdate({ kind: "text", text: "ok" });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class FakeAdapter implements AgentAdapter {
  sessions: FakeSession[] = [];
  models: Record<string, string[]> = {};
  commands: Record<string, AgentCommand[]> = {};
  /** Profiles whose probe sessions (no tools attached) fail to start. */
  brokenProbe = new Set<string>();
  async start(options: StartSessionOptions) {
    const name = options.profile.name;
    if (!options.mcpServers && this.brokenProbe.has(name)) throw new Error("probe failed");
    const session = new FakeSession(options, this.models[name] ?? [], this.commands[name] ?? []);
    this.sessions.push(session);
    return session;
  }
  /** Profile of each worker session, in start order. */
  workerProfiles() {
    return this.sessions.filter((s) => s.options.mcpServers).map((s) => s.options.profile.name);
  }
}

const base: AgentProfile[] = [
  { name: "a", agent: "alpha", command: "x", tags: ["backend"], description: "Alpha agent" },
  { name: "b", agent: "beta", command: "x", tags: ["frontend"] },
  { name: "c", agent: "gamma", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];

let repo: string;
let adapter: FakeAdapter;
let gateway: Gateway;
const conductor = { role: "conductor" as const };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const settle = async () => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};

async function fresh(overrides: Partial<GatewayOptions> = {}, profiles: AgentProfile[] = base): Promise<void> {
  await gateway?.shutdown();
  adapter = new FakeAdapter();
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles,
    projectRoot: repo,
    availableProfiles: ["a", "b", "c"],
    workerMode: "auto",
    rulesFile: join(repo, `rules-${Math.random().toString(36).slice(2)}.json`),
    ...overrides,
  });
  await gateway.listen();
}

const start = (args: Record<string, unknown>) => gateway.handleTool(conductor, "worker_start", args) as Promise<{ worker_id: string; agent: string }>;

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-multi-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/local/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
beforeEach(() => fresh());
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("auto mode starts workers with no card and spreads them across agents", async () => {
  for (const task of ["T-1", "T-2", "T-3", "T-4"]) await start({ task, brief: "work" });
  await settle();
  assert.deepEqual(adapter.workerProfiles(), ["a", "b", "c", "a"]);
  assert.deepEqual(gateway.listCards(), []);
});

test("auto mode prefers an agent that shares a tag, whatever its case, and falls back to all when none does", async () => {
  assert.equal((await start({ task: "T-1", brief: "ui", tags: ["Frontend"] })).agent, "beta");
  assert.equal((await start({ task: "T-2", brief: "ui again", tags: ["frontend"] })).agent, "beta", "tag fit outranks load");
  assert.equal((await start({ task: "T-3", brief: "odd", tags: ["haskell"] })).agent, "alpha", "no tag fits: everyone is a candidate");
});

test("a per-agent cap stops a hard choice, and moves a soft one to another agent in auto mode", async () => {
  const capped = base.map((p) => (p.name === "a" ? { ...p, maxWorkers: 1 } : p));
  const storage = new MemoryStorage();
  await storage.put("state", "agentChoice", { "T-soft": "a" });
  await fresh({ storage }, capped);
  await start({ task: "T-1", brief: "one", profile: "a" });
  await assert.rejects(start({ task: "T-2", brief: "two", profile: "a" }), /worker limit for a reached \(1 open\); stop a finished worker or use another agent/);
  assert.equal((await start({ task: "T-soft", brief: "soft" })).agent, "beta", "a's remembered choice is full, so Tacet picks");
  assert.equal((await start({ task: "T-3", brief: "three" })).agent, "gamma", "a is never picked while full");
});

test("a soft choice at its cap is an error when Tacet may not pick, and so is every agent being full", async () => {
  const capped = base.map((p) => ({ ...p, maxWorkers: 1 }));
  await fresh({ defaultWorkerProfile: "a", workerMode: "ask" }, capped);
  await start({ task: "T-1", brief: "one" });
  await assert.rejects(start({ task: "T-2", brief: "two" }), /worker limit for a reached/);
  await fresh({ workerMode: "auto" }, capped);
  for (const task of ["T-1", "T-2", "T-3"]) await start({ task, brief: "x" });
  await assert.rejects(start({ task: "T-4", brief: "x" }), /every agent is at its worker limit/);
});

test("ask mode still raises a card when several agents are usable", async () => {
  await fresh({ workerMode: "ask" });
  const outcome = await gateway.requestWorker({ taskId: "T-1", brief: "work" });
  assert.ok("card" in outcome);
  assert.equal(adapter.workerProfiles().length, 0);
  assert.equal(((await gateway.snapshot()) as { workerMode: string }).workerMode, "ask");
});

test("a model only one agent offers moves a soft choice there and fails a hard one", async () => {
  await fresh({ defaultWorkerProfile: "a", workerMode: "ask" });
  adapter.models = { a: ["alpha-1"], b: ["beta-1"], c: ["gamma-1"] };
  const moved = await start({ task: "T-1", brief: "x", model: "beta-1" });
  assert.equal(moved.agent, "beta");
  assert.equal((await gateway.listWorkers()).find((w) => w.id === moved.worker_id)?.model, "beta-1");
  await assert.rejects(start({ task: "T-2", brief: "x", model: "beta-1", profile: "a" }), /beta-1/);
  await assert.rejects(start({ task: "T-3", brief: "x", model: "nothing-like-it" }), /nothing-like-it/);
});

test("with no agent decided, the model alone chooses one and no card is raised", async () => {
  await fresh({ workerMode: "ask" });
  adapter.models = { a: ["alpha-1"], b: ["beta-1"], c: ["gamma-1"] };
  assert.equal((await start({ task: "T-1", brief: "x", model: "gamma-1" })).agent, "gamma");
  assert.deepEqual(gateway.listCards(), []);
  await assert.rejects(start({ task: "T-2", brief: "x", model: "unknown-model" }), /no agent offers model "unknown-model" \(tried: a, b, c\)/);
});

test("a command only one agent offers moves a soft choice; a hard choice, or a command nobody offers, stays", async () => {
  await fresh({ defaultWorkerProfile: "a", workerMode: "ask" });
  adapter.commands = { a: [{ name: "review" }], b: [{ name: "deploy" }] };
  assert.equal((await start({ task: "T-1", brief: "x", command: "/deploy" })).agent, "beta");
  assert.equal((await start({ task: "T-2", brief: "x", command: "/DEPLOY", profile: "a" })).agent, "alpha");
  assert.equal((await start({ task: "T-3", brief: "x", command: "/unheard-of" })).agent, "alpha");
  await fresh({ defaultWorkerProfile: "a", workerMode: "ask" });
  adapter.brokenProbe.add("b");
  adapter.commands = { b: [{ name: "deploy" }] };
  assert.equal((await start({ task: "T-4", brief: "x", command: "/deploy" })).agent, "alpha", "a failed probe is just a no");
});

test("when a command and a model point at different agents the command wins and the model must fit", async () => {
  await fresh({ defaultWorkerProfile: "a", workerMode: "ask" });
  adapter.commands = { b: [{ name: "deploy" }] };
  adapter.models = { a: ["alpha-1"], b: ["beta-1"] };
  await assert.rejects(start({ task: "T-1", brief: "x", command: "/deploy", model: "alpha-1" }), /alpha-1/);
  assert.equal((await start({ task: "T-2", brief: "x", command: "/deploy", model: "beta-1" })).agent, "beta");
});

test("workflowCommands merges every agent's workflows and names who offers each", async () => {
  await fresh({ defaultWorkerProfile: "b" });
  adapter.commands = {
    a: [{ name: "review", description: "from a" }, { name: "only-a" }],
    b: [{ name: "/deploy", description: "ship it" }, { name: "review", description: "from b" }],
    c: [],
  };
  const { workflows, agent } = await gateway.workflowCommands();
  assert.equal(agent, "beta");
  assert.deepEqual(workflows, [
    { name: "deploy", description: "ship it", agents: ["b"] },
    { name: "review", description: "from b", agents: ["b", "a"] },
    { name: "only-a", agents: ["a"] },
  ]);
});

test("the conductor is told which agent owns a workflow only when it is not the default agent's", async () => {
  await fresh({ conductorProfile: "boss", defaultWorkerProfile: "a" });
  adapter.commands = { a: [{ name: "review" }], b: [{ name: "deploy" }] };
  await gateway.workflowCommands();
  gateway.chat("/review the diff");
  gateway.chat("/deploy staging");
  await settle();
  const prompts = adapter.sessions.find((s) => s.options.profile.name === "boss")!.prompts.join("\n");
  assert.match(prompts, /starts with \/review, one of the human's own alpha workflows\. Start a worker with command "\/review" and the rest/);
  assert.match(prompts, /starts with \/deploy, one of the human's own beta workflows\. Start a worker with command "\/deploy" and profile "b" and the rest/);
});

test("worker_list shows what each agent is, how busy it is and the mode", async () => {
  const capped = base.map((p) => (p.name === "a" ? { ...p, maxWorkers: 2 } : p));
  await fresh({}, capped);
  await start({ task: "T-1", brief: "x", profile: "a" });
  const listed = (await gateway.handleTool(conductor, "worker_list", {})) as { worker_mode: string; profiles: Array<Record<string, unknown>> };
  assert.equal(listed.worker_mode, "auto");
  assert.deepEqual(listed.profiles[0], { name: "a", agent: "alpha", description: "Alpha agent", tags: ["backend"], active: 1, max_workers: 2, default: false });
  assert.deepEqual(listed.profiles[1], { name: "b", agent: "beta", tags: ["frontend"], active: 0, default: false });
});

test("the worker setting reads auto, ask or a profile name", () => {
  const dir = mkdtempSync(join(tmpdir(), "tacet-multi-cfg-"));
  try {
    const resolved = (worker: string) => resolveSettings({ cwd: dir, worker });
    assert.equal(resolved("auto").worker, undefined);
    assert.equal(resolved("auto").workerMode, "auto");
    assert.equal(resolved("auto").workerLabel, "auto");
    assert.equal(resolved("ask").workerMode, "ask");
    assert.equal(resolved("kiro").workerMode, "fixed");
    assert.equal(resolved("kiro").worker, "kiro");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed start says the command is missing only when it is", () => {
  assert.equal(commandMissing(true, ""), true);
  assert.equal(commandMissing(false, "'foo' is not recognized as an internal or external command"), true);
  assert.equal(commandMissing(false, "sh: 1: foo: command not found"), true);
  assert.equal(commandMissing(false, "Error: spawn foo ENOENT"), true);
  assert.equal(commandMissing(false, "Claude native binary not found for win32-x64"), false);
  assert.equal(commandMissing(false, "ENOENT: no such file or directory, open 'config.json'"), false);
  assert.equal(commandMissing(false, ""), false);
});

test("a routing rule with tags and a phase routes only work with both", async () => {
  await fresh({ defaultWorkerProfile: "a", workerMode: "ask" });
  await gateway.addRule({ text: "ui build", kind: "routing", agent: "b", when: { tags: ["frontend"], phases: ["implementation"] } });
  assert.equal((await start({ task: "T-1", brief: "x", tags: ["frontend"], phase: "implementation" })).agent, "beta");
  assert.equal((await start({ task: "T-2", brief: "x", tags: ["frontend"], phase: "analysis" })).agent, "alpha", "the phase does not fit");
  assert.equal((await start({ task: "T-3", brief: "x", tags: ["backend"], phase: "implementation" })).agent, "alpha", "the tag does not fit");
  assert.equal((await start({ task: "T-4", brief: "x", phase: "implementation" })).agent, "alpha", "no tags at all");
});

test("a routing rule for a command routes a worker started on it, and not one without", async () => {
  await fresh({ defaultWorkerProfile: "a", workerMode: "ask" });
  await gateway.addRule({ text: "reviews", kind: "routing", agent: "c", when: { commands: ["review"] } });
  assert.equal((await start({ task: "T-1", brief: "x", command: "/review" })).agent, "gamma");
  assert.equal((await start({ task: "T-2", brief: "x" })).agent, "alpha", "no command: the rule does not apply");
  assert.equal((await start({ task: "T-3", brief: "x", command: "/deploy" })).agent, "alpha", "another command");
});
