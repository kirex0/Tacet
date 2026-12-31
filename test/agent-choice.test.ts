/** Which agent gets the work in auto mode: the person's word first, then the record, then the conductor's pick. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { AgentAdapter, AgentCommand, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, WorkerInfo, WorkerMeasure, WorkKind } from "../src/core/types.js";
import { CONDUCTOR_BRIEF } from "../src/conductor/briefs.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

class FakeSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly exited = new Promise<{ code: number | null }>(() => {});
  constructor(readonly options: StartSessionOptions, readonly availableModels: string[], readonly commands: AgentCommand[], readonly world: FakeAdapter) {}
  async prompt() {
    const failure = this.world.failures.get(this.options.profile.name);
    if (failure && this.options.mcpServers) throw new Error(failure);
    this.options.hooks.onUpdate({ kind: "text", text: "ok" });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}
class FakeAdapter implements AgentAdapter {
  commands: Record<string, AgentCommand[]> = {};
  models: Record<string, string[]> = {};
  failures = new Map<string, string>();
  async start(options: StartSessionOptions) {
    return new FakeSession(options, this.models[options.profile.name] ?? [], this.commands[options.profile.name] ?? [], this);
  }
}

const profiles: AgentProfile[] = ["a", "b", "c"].map((name) => ({ name, agent: `${name}-agent`, command: "x" }));
const conductor = { role: "conductor" as const };
let repo: string;
let storage: MemoryStorage;
let adapter: FakeAdapter;
let gateway: Gateway;
let made = 0;

/** Ended workers as an earlier run left them: `good` clean results and `bad` that failed their checks. */
function past(profile: string, good: number, bad = 0, kind: WorkKind = "frontend"): WorkerInfo[] {
  return Array.from({ length: good + bad }, (_, i): WorkerInfo => {
    const measure: WorkerMeasure = { checks: i < good ? "passed_first" : "failed" };
    return {
      id: `old${++made}`, taskId: "OLD", profile, agent: `${profile}-agent`, cwd: repo, isolated: false, workspaceRemoved: true, state: "stopped",
      turns: 1, tags: [], kind, measure, startedAt: new Date(1_700_000_000_000 + made * 1000).toISOString(), endedAt: new Date(1_700_000_000_000 + made * 1000).toISOString(),
    };
  });
}

async function fresh(record: WorkerInfo[] = [], overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  storage = new MemoryStorage();
  for (const info of record) await storage.put("workers", info.id, { info, queue: [], transcript: "" });
  await open(overrides);
}
async function open(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  adapter = new FakeAdapter();
  gateway = new Gateway({
    auth: new LocalTokenAuth(), storage, runner: new LocalProcessRunner(), adapter, profiles, projectRoot: repo,
    availableProfiles: ["a", "b", "c"], workerMode: "auto", maxWorkers: 20,
    rulesFile: join(repo, `rules-${Math.random().toString(36).slice(2)}.json`), ...overrides,
  });
  await gateway.listen();
}

interface Started { worker_id: string; agent: string; agent_choice?: string; pending_card?: string }
const start = (args: Record<string, unknown> = {}) =>
  gateway.handleTool(conductor, "worker_start", { task: "T", brief: "Build the login form.", label: "Login form", kind: "frontend", ...args }) as Promise<Started>;
const info = async (id: string) => (await gateway.listWorkers()).find((w) => w.id === id)!;
const until = async (what: string, condition: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 400; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.fail(`timed out waiting for: ${what}`);
};
const says = (text: string) => {
  const { conductor: turn } = gateway as unknown as { conductor: { turnHuman?: string; named: Set<string> } };
  turn.turnHuman = text;
  turn.named = new Set();
};

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-choice-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
  git("init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/local/\nrules-*\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
beforeEach(() => fresh());
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("early on the conductor's pick is used, and its reason is kept", async () => {
  const started = await start({ pick: { profile: "c", reason: "  it knows\nthis UI library. " } });
  assert.equal(started.agent, "c-agent");
  const text = 'Started "Login form" on c, the conductor\'s choice: it knows this UI library. Not enough frontend results yet to compare agents.';
  assert.equal(started.agent_choice, text);
  const worker = await info(started.worker_id);
  assert.equal(worker.kind, "frontend");
  assert.deepEqual(worker.choice, { why: "pick", text });
});

test("a long reason is cut to 120 characters", async () => {
  const started = await start({ pick: { profile: "c", reason: "x".repeat(400) } });
  assert.match(started.agent_choice!, /: x{120}\. Not enough/);
});

test("the conductor cannot stay with a favourite", async () => {
  await fresh(past("c", 5));
  const started = await start({ pick: { profile: "c" } });
  assert.notEqual(started.agent, "c-agent");
  assert.match(started.agent_choice!, /Your pick was not used\.$/);
  assert.equal((await info(started.worker_id)).choice!.why, "learning");
});

test("the record decides once two agents have five results, and says the pick was not used", async () => {
  await fresh([...past("a", 1, 4), ...past("b", 5)]);
  const started = await start({ pick: { profile: "a", reason: "habit" } });
  assert.equal(started.agent, "b-agent");
  assert.equal(started.agent_choice, 'Started "Login form" on b. Frontend work: 5 of 5 clean, against 1 of 5 for a. Your pick was not used.');
  assert.ok(!(await info(started.worker_id)).choice!.text.includes("pick"), "that part is for the conductor only");
});

test("an agent the person named, a rule, a card answer and a default each beat the record", async () => {
  const record = () => [...past("a", 0, 5), ...past("b", 5)];
  await fresh(record());
  const named = await start({ profile: "a" });
  assert.deepEqual([named.agent, named.agent_choice], ["a-agent", undefined]);
  assert.equal((await info(named.worker_id)).kind, "frontend", "the result still counts towards the record");
  await gateway.addRule({ text: "ui on a", when: { tags: ["ui"] }, kind: "routing", agent: "a" });
  assert.equal((await start({ tags: ["ui"] })).agent, "a-agent");
  await fresh(record());
  (gateway as unknown as { agentChoice: Map<string, string> }).agentChoice.set("T", "a");
  assert.equal((await start()).agent, "a-agent");
  await fresh(record(), { defaultWorkerProfile: "a" });
  assert.equal((await start({ pick: { profile: "c" } })).agent, "a-agent");
});

test("an agent in the person's own words wins in auto mode, though the conductor left it out", async () => {
  await fresh([...past("a", 0, 5), ...past("b", 5)]);
  says("use a-agent for the login form please");
  const started = await start({ pick: { profile: "b" } });
  assert.deepEqual([started.agent, (await info(started.worker_id)).choice], ["a-agent", undefined]);
});

test("an agent out of credit is skipped and holds nobody back, but is tried when the person names it", async () => {
  await fresh([...past("a", 5), ...past("b", 0, 5)]);
  adapter.failures.set("a", "Your credit balance is too low");
  const first = await start();
  assert.equal(first.agent, "a-agent");
  await until("a to end", async () => (await info(first.worker_id)).endedAt !== undefined);
  const second = await start({ pick: { profile: "c" } });
  assert.equal(second.agent, "c-agent", "with a out, only b has results, so the conductor picks");
  says("I topped up, use a-agent");
  assert.equal((await start()).agent, "a-agent");
});

test("workers started in the same instant are spread", async () => {
  const started = await Promise.all(Array.from({ length: 6 }, () => start()));
  const agents = started.map((s) => s.agent).sort();
  assert.deepEqual(agents, ["a-agent", "a-agent", "b-agent", "b-agent", "c-agent", "c-agent"]);
});

test("an unknown kind, or a pick that is not installed or not a pick at all, still starts a worker", async () => {
  const odd = await start({ kind: "gardening", pick: { profile: "nope" } });
  assert.ok(odd.worker_id);
  assert.equal((await info(odd.worker_id)).kind, undefined);
  assert.ok((await start({ kind: 7, pick: "c" })).worker_id);
  assert.ok((await start({ kind: "Frontend", pick: null })).worker_id);
  assert.equal((await gateway.listWorkers()).filter((w) => w.kind === "frontend").length, 1, "the case does not matter");
});

test("a workflow or a model that decides the agent leaves no reason", async () => {
  await fresh([...past("a", 0, 5), ...past("b", 5)]);
  adapter.commands = { c: [{ name: "deploy" }] };
  adapter.models = { a: ["a-1"], b: ["b-1"], c: ["c-1"] };
  const moved = await start({ command: "/deploy" });
  assert.deepEqual([moved.agent, moved.agent_choice], ["c-agent", undefined]);
  assert.equal((await info(moved.worker_id)).choice, undefined);
  assert.equal((await start({ model: "c-1" })).agent_choice, undefined);
});

test("a handover follows the record among the others and keeps the kind", async () => {
  await fresh([...past("a", 5), ...past("b", 0, 5), ...past("c", 4, 1)]);
  adapter.failures.set("a", "You are out of credits");
  const first = await start({ profile: "a" });
  await until("a to end", async () => (await info(first.worker_id)).endedAt !== undefined);
  const next = (await gateway.handleTool(conductor, "worker_handoff", { worker_id: first.worker_id })) as Started;
  const worker = await info(next.worker_id);
  assert.deepEqual([worker.agent, worker.kind, worker.choice?.why], ["c-agent", "frontend", "lead"]);
});

test("the record survives a restart", async () => {
  await fresh([...past("a", 0, 5), ...past("b", 5)]);
  await gateway.shutdown();
  await open();
  assert.equal((await start()).agent, "b-agent");
});

test("agents that share a tag with the work are the only ones considered", async () => {
  await fresh([...past("a", 0, 5), ...past("b", 5)], { profiles: profiles.map((p) => (p.name === "a" ? { ...p, tags: ["legacy"] } : p)) });
  assert.equal((await start({ tags: ["legacy"] })).agent, "a-agent");
});

test("the card shows each agent's record and marks one leader; without a kind it is as before", async () => {
  await fresh([...past("a", 1, 4), ...past("b", 5), ...past("c", 1)], { workerMode: "ask" });
  await start({ pick: { profile: "c" } });
  const uses = gateway.listCards()[0]!.options.filter((o) => o.id.startsWith("use:"));
  assert.deepEqual(uses, [
    { id: "use:a", label: "Use a for this task", detail: "Frontend work: 1 of 5 clean" },
    { id: "use:b", label: "Use b for this task", detail: "Frontend work: 5 of 5 clean", lead: true },
    { id: "use:c", label: "Use c for this task", detail: "Frontend work: only 1 result so far" },
  ]);
  await start({ task: "OTHER", kind: undefined });
  const plain = gateway.listCards().find((c) => c.taskId === "OTHER")!;
  assert.ok(plain.options.every((o) => o.detail === undefined && o.lead === undefined));
});

test("worker_list shows the record by kind, and who may be picked", async () => {
  await fresh([...past("a", 4, 1), ...past("b", 1)]);
  const listed = (await gateway.handleTool(conductor, "worker_list", {})) as { profiles: Array<{ name: string; record?: unknown }> };
  assert.deepEqual(listed.profiles.map((p) => p.record), [
    { frontend: { clean: 4, counted: 5, offered: false } },
    { frontend: { clean: 1, counted: 1, offered: true } },
    undefined,
  ]);
});

test("an agent named for one job does not take the message's other jobs", async () => {
  await fresh([...past("a", 0, 5), ...past("b", 5)]);
  says("Have a-agent do the API. Also build the settings page and write the docs.");
  assert.equal((await start({ profile: "a", label: "API" })).agent, "a-agent");
  assert.equal((await start({ label: "Settings page" })).agent, "b-agent");
});

test("an agent named in passing while it is out of credit is not tried; one asked for is", async () => {
  await fresh([...past("a", 5), ...past("b", 5)]);
  adapter.failures.set("a", "You are out of credits");
  const first = await start({ profile: "a" });
  await until("a to end", async () => (await info(first.worker_id)).endedAt !== undefined);
  says("a-agent ran out of credit, carry on with the other tasks");
  assert.notEqual((await start()).agent, "a-agent");
  says("something is wrong with a-agent");
  assert.notEqual((await start()).agent, "a-agent");
  for (const text of ["I topped up, use a-agent", "topped up. Switch back to a-agent", "run it on a-agent again"]) {
    says(text);
    assert.equal((await start()).agent, "a-agent", text);
  }
});

test("an agent in the person's words that is full gives way to the others", async () => {
  await fresh([], { profiles: profiles.map((p) => (p.name === "a" ? { ...p, maxWorkers: 1 } : p)) });
  says("a-agent is good at this");
  assert.equal((await start()).agent, "a-agent");
  assert.notEqual((await start()).agent, "a-agent");
});

test("a model several agents offer leaves the choice to the person's words, then the record", async () => {
  await fresh([...past("a", 0, 5), ...past("b", 5)]);
  adapter.models = { a: ["m"], b: ["m"], c: ["m"] };
  const byRecord = await start({ model: "m" });
  assert.equal(byRecord.agent, "b-agent");
  assert.match(byRecord.agent_choice!, /5 of 5 clean/);
  says("use c-agent");
  assert.equal((await start({ model: "m" })).agent, "c-agent");
});

test("a cap holds for workers started in the same instant", async () => {
  await fresh([], { profiles: profiles.map((p) => (p.name === "a" ? { ...p, maxWorkers: 1 } : p)) });
  const agents = (await Promise.all(Array.from({ length: 6 }, () => start()))).map((s) => s.agent);
  assert.equal(agents.filter((agent) => agent === "a-agent").length, 1);
});

/** Workers that have ended on `a`, ready to be handed over. */
async function failed(count: number, args: Record<string, unknown> = {}): Promise<string[]> {
  adapter.failures.set("a", "You are out of credits");
  const ids: string[] = [];
  for (let i = 0; i < count; i++) ids.push((await start({ profile: "a", ...args })).worker_id);
  for (const id of ids) await until("a to end", async () => (await info(id)).endedAt !== undefined);
  return ids;
}
const handOver = (id: string) => gateway.handleTool(conductor, "worker_handoff", { worker_id: id }) as Promise<Started>;

test("handovers made together are spread, with a kind or without", async () => {
  for (const kind of ["frontend", undefined]) {
    await fresh();
    const ids = await failed(4, { kind });
    const agents = (await Promise.all(ids.map(handOver))).map((s) => s.agent).sort();
    assert.deepEqual(agents, ["b-agent", "b-agent", "c-agent", "c-agent"], String(kind));
  }
});

test("a handover goes to the agent the person asked for", async () => {
  await fresh([...past("b", 5), ...past("c", 0, 5)]);
  const [id] = await failed(1);
  says("a-agent is out, move it to c-agent");
  assert.equal((await handOver(id!)).agent, "c-agent");
});

test("the reason says when a better agent could not be used", async () => {
  await fresh([...past("a", 5), ...past("b", 1, 4), ...past("c", 0, 5)]);
  await failed(1);
  assert.equal((await start()).agent_choice, 'Started "Login form" on b. Frontend work: 1 of 5 clean, against 0 of 5 for c. a has a better record, 5 of 5, but is out of usage.');
});

test("the conductor is told to leave profile to the person, everywhere it is told about profile", () => {
  assert.doesNotMatch(CONDUCTOR_BRIEF, /or pass one when the task clearly fits|picks the least busy agent/);
  assert.match(CONDUCTOR_BRIEF, /worker_mode is "auto"[^\n]*pick/);
});
