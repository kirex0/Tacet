/**
 * Session modes (Tacet's trust mode reaching each agent), an agent that stops working, and handing its work to another.
 * A stand-in adapter drives the gateway; the mode selection itself runs against the mock ACP agent.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, mock, test } from "node:test";
import { AcpAdapter, readModes } from "../src/adapters/acp.js";
import type { AdapterHooks, AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { classifyFailure, limitWait } from "../src/agents/health.js";
import { defaultProfiles, nodeScript } from "../src/config.js";
import type { AgentProfile, WorkerInfo } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

class FakeSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(
    readonly options: StartSessionOptions,
    private readonly adapter: FakeAdapter,
  ) {
    this.availableModels = adapter.models[options.profile.name] ?? [];
  }
  async prompt(text: string) {
    this.prompts.push(text);
    const name = this.options.profile.name;
    if (this.options.mcpServers) {
      const write = this.adapter.writes.get(name);
      if (write) {
        writeFileSync(join(this.options.cwd, write.file), `${write.file}\n`);
        if (write.commit) {
          git(this.options.cwd, "add", ".");
          git(this.options.cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "wip");
        }
      }
      const failure = this.adapter.failures.get(name);
      if (failure) throw new Error(failure);
    }
    this.options.hooks.onUpdate({ kind: "text", text: "ok" });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class FakeAdapter implements AgentAdapter {
  sessions: FakeSession[] = [];
  models: Record<string, string[]> = {};
  /** What a worker's prompt throws, per profile. */
  failures = new Map<string, string>();
  /** A file a worker's prompt writes into its cwd, per profile, and whether it commits it. */
  writes = new Map<string, { file: string; commit?: boolean }>();
  async start(options: StartSessionOptions) {
    const session = new FakeSession(options, this);
    this.sessions.push(session);
    return session;
  }
  workerSessions(profile?: string) {
    return this.sessions.filter((s) => s.options.mcpServers && (!profile || s.options.profile.name === profile));
  }
  probeSessions() {
    return this.sessions.filter((s) => !s.options.mcpServers);
  }
}

const base: AgentProfile[] = [
  { name: "a", agent: "alpha", command: "x", tags: ["backend"] },
  { name: "b", agent: "beta", command: "x", tags: ["frontend"] },
  { name: "c", agent: "gamma", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];

let repo: string;
let adapter: FakeAdapter;
let gateway: Gateway;
const conductor = { role: "conductor" as const };
const settle = async () => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
/** Failing a worker waits a moment for the process exit, so tests wait for what they expect, not for quiet. */
async function until(what: string, condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.fail(`timed out waiting for: ${what}`);
}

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
  unsubscribe?.();
  ended = new Set();
  unsubscribe = await gateway.subscribe((event) => {
    if (event.type === "worker.ended") ended.add(event.worker.id);
  });
}

const start = (args: Record<string, unknown>) => gateway.handleTool(conductor, "worker_start", args) as Promise<{ worker_id: string; agent: string; branch: string | null }>;
const handoff = (args: Record<string, unknown>) => gateway.handleTool(conductor, "worker_handoff", args) as Promise<{ worker_id: string; agent: string; branch: string | null }>;
/** Workers whose close is done: their worktree is kept or gone for good, so they can be handed over. */
let ended = new Set<string>();
let unsubscribe: (() => void) | undefined;
const closed = async (id: string) => ended.has(id);
const info = async (id: string): Promise<WorkerInfo> => (await gateway.listWorkers()).find((w) => w.id === id)!;
const listed = () => gateway.handleTool(conductor, "worker_list", {}) as Promise<{ profiles: Array<Record<string, unknown>> }>;
const bossPrompts = () => adapter.sessions.filter((s) => s.options.profile.name === "boss").flatMap((s) => s.prompts).join("\n");

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-handoff-"));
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

// ---- classifying failures -----------------------------------------------------

test("classifyFailure sorts an agent's error into login, limit or crash, login first", () => {
  for (const text of ["Authentication required", "Failed to authenticate", "You are not logged in", "this agent needs a login", "OAuth token expired", "401 Unauthorized", "unauthorised", "Invalid API key"]) {
    assert.equal(classifyFailure(text), "login", text);
  }
  for (const text of ["You hit your usage limit", "rate limit exceeded", "quota exceeded", "HTTP 429", "Too Many Requests", "the API is overloaded", "out of credits"]) {
    assert.equal(classifyFailure(text), "limit", text);
  }
  for (const text of ["agent process exited with code 3 mid-turn", 'could not start "kiro-cli"', '"x" is not installed or not on PATH', "agent failed during startup: boom", "connection closed"]) {
    assert.equal(classifyFailure(text), "crash", text);
  }
  assert.equal(classifyFailure("the build failed"), undefined);
  assert.equal(classifyFailure(""), undefined);
  assert.equal(classifyFailure("connection closed after 401"), "login", "login is tested before crash");
  assert.equal(classifyFailure("rate limit, then connection closed"), "limit", "limit is tested before crash");
});

test("an agent that is out of credit reads as a limit, however it says so", () => {
  for (const text of [
    "Your credit balance is too low to access the API",
    "insufficient credits",
    "Insufficient credit remaining",
    "You have run out of credits",
    "no credits remaining",
    "not enough credits to continue",
    "402 Payment Required",
    "insufficient balance",
    "insufficient funds",
    "Your credits are exhausted",
    "You have used all your credits",
    "monthly spending limit reached",
    "You've hit your limit",
  ]) {
    assert.equal(classifyFailure(text), "limit", text);
  }
  assert.equal(classifyFailure("added a credit card form"), undefined);
  assert.equal(classifyFailure("the payment page is required"), undefined);
});

test("the wait after a limit doubles, up to four hours", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 60].map((n) => limitWait(n) / 60_000), [15, 30, 60, 120, 240, 240, 240]);
});

type Trouble = Map<string, { at: number; until?: number }>;
const waitOf = (name: string): number | undefined => {
  const entry = (gateway as unknown as { trouble: Trouble }).trouble.get(name);
  return entry?.until === undefined ? undefined : (entry.until - entry.at) / 60_000;
};
/** Ends the wait now, as if the time had passed. */
const waitOver = (name: string) => {
  (gateway as unknown as { trouble: Trouble }).trouble.get(name)!.until = Date.now() - 1;
};
async function failOn(profile: string): Promise<void> {
  const { worker_id } = await start({ task: "LIMIT", brief: "x", profile });
  await until("the worker to fail", () => closed(worker_id));
}

test("an agent still at its limit is left alone for longer each time, until it finishes a turn", async () => {
  adapter.failures.set("a", "You are out of credits");
  await failOn("a");
  assert.equal(waitOf("a"), 15);
  await failOn("a");
  assert.equal(waitOf("a"), 15, "a second failure during the wait is the same outage");
  waitOver("a");
  await failOn("a");
  assert.equal(waitOf("a"), 30);
  waitOver("a");
  adapter.failures.delete("a");
  await start({ task: "LIMIT", brief: "x", profile: "a" });
  await settle();
  adapter.failures.set("a", "You are out of credits");
  await failOn("a");
  assert.equal(waitOf("a"), 15, "a finished turn starts it again");
});

// ---- session modes ------------------------------------------------------------

test("readModes reads a mode config option, the older modes list, and nothing else", () => {
  assert.deepEqual(
    readModes({
      configOptions: [
        { id: "model", category: "model", options: [{ value: "m1" }] },
        { id: "mode", category: "mode", currentValue: "agent", options: [{ value: "read-only", name: "Read Only" }, { value: "agent", name: "Agent" }, { value: "read-only" }] },
      ],
    }),
    { optionId: "mode", current: "agent", modes: ["read-only", "agent"] },
  );
  assert.deepEqual(readModes({ configOptions: [{ id: "x", category: "mode", currentValue: "p", options: [{ name: "Group", options: [{ value: "p" }, { value: "q" }] }] }] }), { optionId: "x", current: "p", modes: ["p", "q"] });
  assert.deepEqual(readModes({ modes: { currentModeId: "kiro_default", availableModes: [{ id: "kiro_default", name: "Default" }, { id: "kiro_planner" }] } }), { current: "kiro_default", modes: ["kiro_default", "kiro_planner"] });
  assert.equal(readModes({ sessionId: "s" }), undefined);
  assert.equal(readModes(undefined), undefined);
});

async function openMock(modes: "config" | "modes" | undefined, mode: string | undefined): Promise<{ session: AgentSession; logs: string[] }> {
  const logs: string[] = [];
  const hooks: AdapterHooks = {
    onUpdate: () => {},
    onPermission: async () => ({ outcome: "cancelled", reason: "test" }),
    onQuestion: async () => ({ action: "cancel" }),
    onLog: (line) => logs.push(line),
  };
  const profile: AgentProfile = { name: "mock", agent: "mock", ...nodeScript("test/fixtures/mock-agent.ts"), env: modes ? { MOCK_MODES: modes } : {} };
  const session = await new AcpAdapter().start({ profile, cwd: repo, runner: new LocalProcessRunner(), hooks, mode });
  return { session, logs };
}

test("the adapter selects a session mode through a config option, and through set_mode", async () => {
  for (const shape of ["config", "modes"] as const) {
    const { session, logs } = await openMock(shape, "default");
    try {
      assert.equal(session.mode, "default", shape);
      await until("the agent says it changed mode", () => logs.some((l) => (shape === "config" ? /config option mode set to default/ : /mode set to default/).test(l)));
    } finally {
      await session.close();
    }
  }
});

test("a mode the agent already has is not set again, and an unknown one is logged, not fatal", async () => {
  const same = await openMock("config", "auto");
  try {
    assert.equal(same.session.mode, "auto");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(same.logs.filter((l) => l.startsWith("mock:")), []);
  } finally {
    await same.session.close();
  }
  for (const shape of ["config", "modes", undefined] as const) {
    const { session, logs } = await openMock(shape, "plan");
    try {
      assert.equal(session.mode, shape ? "auto" : undefined, "the agent's own mode stays");
      assert.ok(logs.includes('tacet: mock does not offer session mode "plan"; its own mode stays'), String(shape));
    } finally {
      await session.close();
    }
  }
});

test("the built-in profiles ask Claude Code and Codex for the modes that let permission requests through", () => {
  const profile = (name: string) => defaultProfiles.find((p) => p.name === name)!;
  assert.equal(profile("claude-code").sessionMode, "default");
  assert.deepEqual(profile("codex").sessionMode, { ask: "read-only", standard: "workspace-write", trust: "workspace-write" });
  assert.equal(profile("kiro").sessionMode, undefined);
});

test("workers get the profile's mode for the trust mode in force, and probes get none", async () => {
  const modal = (sessionMode: AgentProfile["sessionMode"]) => base.map((p) => (p.name === "a" ? { ...p, sessionMode } : p));
  const objectMode = { ask: "m-ask", standard: "m-standard" };
  for (const [trust, expected] of [["ask", "m-ask"], ["standard", "m-standard"], ["trust", undefined]] as const) {
    await fresh({ trustMode: trust }, modal(objectMode));
    await start({ task: `T-${trust}`, brief: "x", profile: "a" });
    await until("the worker's session", () => adapter.workerSessions("a").length === 1);
    assert.equal(adapter.workerSessions("a")[0]!.options.mode, expected, `trust ${trust}: a missing key leaves the agent's mode alone`);
  }
  await fresh({ trustMode: "trust" }, modal("always"));
  await start({ task: "T-str", brief: "x", profile: "a" });
  await until("the worker's session", () => adapter.workerSessions("a").length === 1);
  assert.equal(adapter.workerSessions("a")[0]!.options.mode, "always", "a string applies to every trust mode");
  await start({ task: "T-none", brief: "x", profile: "b" });
  await until("the other worker's session", () => adapter.workerSessions("b").length === 1);
  assert.equal(adapter.workerSessions("b")[0]!.options.mode, undefined, "a profile without sessionMode asks for nothing");

  // Probes only read the agent's workflows and models; they must not change its mode.
  await gateway.workflowCommands();
  assert.ok(adapter.probeSessions().length > 0);
  assert.ok(adapter.probeSessions().every((s) => s.options.mode === undefined));
});

test("the conductor treats ask as standard when it picks its mode", async () => {
  const modal = base.map((p) => (p.name === "boss" ? { ...p, sessionMode: { ask: "c-ask", standard: "c-standard", trust: "c-trust" } } : p));
  for (const [trust, expected] of [["ask", "c-standard"], ["standard", "c-standard"], ["trust", "c-trust"]] as const) {
    await fresh({ trustMode: trust, conductorProfile: "boss" }, modal);
    gateway.chat("hello");
    await until("the conductor's session", () => adapter.sessions.some((s) => s.options.profile.name === "boss"));
    assert.equal(adapter.sessions.find((s) => s.options.profile.name === "boss")!.options.mode, expected, `trust ${trust}`);
    await settle();
  }
});

// ---- an agent that stops working -----------------------------------------------

test("a login failure marks the agent, tells the conductor how to move the work, and the next auto pick avoids it", async () => {
  await fresh({ conductorProfile: "boss" });
  adapter.failures.set("a", "Authentication required");
  const worker = await start({ task: "T-login", brief: "build it", profile: "a" });
  await until("the worker to fail", () => closed(worker.worker_id));
  await until("the conductor to hear", () => /\[Tacet\] \w+ looks unusable right now/.test(bossPrompts()));
  assert.match(bossPrompts(), new RegExp(`\\[Tacet\\] a looks unusable right now \\(login\\)\\. What it did so far is kept\\. worker_handoff\\("${worker.worker_id}"\\) continues the work on another agent: b, c\\.`));
  const entry = (await listed()).profiles.find((p) => p.name === "a")!;
  assert.match(String(entry.trouble), /^login: alpha is not logged in/);
  assert.equal(((await gateway.snapshot()).profiles.find((p) => p.name === "a") as { trouble?: string }).trouble, entry.trouble);
  assert.equal("trouble" in (await listed()).profiles.find((p) => p.name === "b")!, false);

  // "a" would be first by order and load; it is passed over, but a named profile still gets it.
  assert.equal((await start({ task: "T-next", brief: "x" })).agent, "beta");
  assert.equal((await start({ task: "T-named", brief: "x", profile: "a" })).agent, "alpha");
});

test("every agent being in trouble does not stop an auto pick", async () => {
  await fresh();
  for (const name of ["a", "b", "c"]) {
    adapter.failures.set(name, "Authentication required");
    const worker = await start({ task: `T-all-${name}`, brief: "x", profile: name });
    await until(`${name} to fail`, () => closed(worker.worker_id));
  }
  assert.equal((await start({ task: "T-try", brief: "x" })).agent, "alpha", "trying is better than refusing");
});

test("no handoff line when nobody else can take the work, nor for an error that says nothing about the agent", async () => {
  await fresh({ conductorProfile: "boss", availableProfiles: ["a"] });
  adapter.failures.set("a", "Authentication required");
  const worker = await start({ task: "T-alone", brief: "x", profile: "a" });
  await until("the conductor to hear", () => bossPrompts().includes("The worker failed"));
  assert.ok(!/\[Tacet\] \w+ looks unusable right now/.test(bossPrompts()));
  await assert.rejects(handoff({ worker_id: worker.worker_id }), /no other agent is available/);

  await fresh({ conductorProfile: "boss" });
  adapter.failures.set("a", "the build exploded");
  const odd = await start({ task: "T-odd", brief: "x", profile: "a" });
  await until("the worker to fail", () => closed(odd.worker_id));
  await until("the conductor to hear", () => bossPrompts().includes("The worker failed"));
  assert.ok(!/\[Tacet\] \w+ looks unusable right now/.test(bossPrompts()));
  assert.equal("trouble" in (await listed()).profiles.find((p) => p.name === "a")!, false);
});

test("trouble clears after a normal turn on that profile, and a limit entry expires on its own", async () => {
  adapter.failures.set("a", "Authentication required");
  const failed = await start({ task: "T-clear", brief: "x", profile: "a" });
  await until("the worker to fail", () => closed(failed.worker_id));
  assert.ok("trouble" in (await listed()).profiles.find((p) => p.name === "a")!);
  adapter.failures.delete("a");
  await start({ task: "T-clear-2", brief: "x", profile: "a" });
  await until("a normal turn", async () => !("trouble" in (await listed()).profiles.find((p) => p.name === "a")!));

  await fresh();
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    adapter.failures.set("b", "You hit your usage limit");
    const limited = await start({ task: "T-limit", brief: "x", profile: "b" });
    await until("the worker to fail", () => closed(limited.worker_id));
    assert.match(String((await listed()).profiles.find((p) => p.name === "b")!.trouble), /^limit: /);
    mock.timers.tick(14 * 60_000);
    assert.ok("trouble" in (await listed()).profiles.find((p) => p.name === "b")!, "still in trouble after 14 minutes");
    mock.timers.tick(2 * 60_000);
    assert.equal("trouble" in (await listed()).profiles.find((p) => p.name === "b")!, false, "gone after 15");
  } finally {
    mock.timers.reset();
  }
});

// ---- handing work over ------------------------------------------------------------

test("worker_handoff continues on another agent in the same worktree and branch, with the brief and a handover", async () => {
  await fresh({ conductorProfile: "boss" });
  adapter.models = { a: ["alpha-1"], b: ["beta-1"] };
  adapter.writes.set("a", { file: "wip.txt" });
  adapter.failures.set("a", "rate limit exceeded");
  const first = await start({ task: "T-hand", brief: "build the thing", profile: "a", tags: ["backend"], phase: "implementation", model: "alpha-1" });
  await until("the worker to fail", () => closed(first.worker_id));
  const old = await info(first.worker_id);
  assert.ok(old.branch && existsSync(old.cwd), "its worktree holds the file it wrote and is kept");

  adapter.failures.clear();
  adapter.writes.clear();
  const next = await handoff({ worker_id: first.worker_id, note: "The tests live in test/." });
  assert.equal(next.agent, "beta", "another agent by default");
  assert.equal(next.branch, old.branch);
  await until("the new worker's session", () => adapter.workerSessions("b").length === 1);
  const session = adapter.workerSessions("b")[0]!;
  assert.equal(session.options.cwd, old.cwd);
  await until("its first turn", () => session.prompts.length === 1);
  assert.match(session.prompts[0]!, /build the thing/);
  assert.match(session.prompts[0]!, /Another agent \(alpha\) started this task and stopped before finishing: rate limit exceeded\./);
  assert.match(session.prompts[0]!, /Run git status and git log to see what is there, then finish the task\. Do not start over\. The tests live in test\/\./);
  assert.equal(session.options.model, undefined, "a model is not carried to another agent");

  await settle();
  const fresher = await info(next.worker_id);
  const older = await info(first.worker_id);
  assert.equal(fresher.cwd, old.cwd);
  assert.equal(fresher.baseCommit, old.baseCommit);
  assert.deepEqual([fresher.tags, fresher.phase, fresher.brief], [["backend"], "implementation", "build the thing"]);
  assert.equal(fresher.continues, first.worker_id);
  assert.equal(older.handedTo, next.worker_id);
  const row = (await gateway.handleTool(conductor, "worker_list", {})) as { workers: Array<{ worker_id: string; handed_to?: string; continues?: string }> };
  assert.equal(row.workers.find((w) => w.worker_id === first.worker_id)!.handed_to, next.worker_id);
  assert.equal(row.workers.find((w) => w.worker_id === next.worker_id)!.continues, first.worker_id);
  const read = gateway.readWorker(next.worker_id);
  assert.equal(read.worker.continues, first.worker_id);

  // The two are one piece of work, not two that collide.
  assert.equal(fresher.overlaps, undefined);
  assert.equal(older.overlaps, undefined);
  assert.ok(!bossPrompts().includes("have both changed"));

  await assert.rejects(handoff({ worker_id: next.worker_id }), /still idle; stop it with worker_stop first/);
  await assert.rejects(handoff({ worker_id: first.worker_id }), new RegExp(`already handed to worker ${next.worker_id}, which is still open`));
});

test("a handover to the same agent keeps the model, and a worker handed over twice is allowed once the first successor is gone", async () => {
  adapter.models = { a: ["alpha-1"] };
  adapter.failures.set("a", "Authentication required");
  const first = await start({ task: "T-same", brief: "work", profile: "a", model: "alpha-1" });
  await until("the worker to fail", () => closed(first.worker_id));
  adapter.failures.clear();
  const again = await handoff({ worker_id: first.worker_id, profile: "a" });
  assert.equal(again.agent, "alpha");
  await until("its session", () => adapter.workerSessions("a").length === 2);
  assert.equal(adapter.workerSessions("a")[1]!.options.model, "alpha-1");
  await gateway.stopWorker(again.worker_id, { now: true });
  const third = await handoff({ worker_id: first.worker_id, profile: "b" });
  assert.equal(third.agent, "beta");
});

test("a stopped worker can be handed over, and its last report is the handover's reason", async () => {
  adapter.writes.set("a", { file: "s.txt" });
  const first = await start({ task: "T-stopped", brief: "work", profile: "a" });
  await until("its turn to end", async () => (await info(first.worker_id)).state === "idle");
  // Its changes were read after that turn, so the two would overlap if they were told apart by id alone.
  await until("its changes to be read", () => ((gateway as unknown as { live: Map<string, { files?: string[] }> }).live.get(first.worker_id)!.files ?? []).includes("s.txt"));
  await gateway.stopWorker(first.worker_id);
  adapter.writes.clear();
  const next = await handoff({ worker_id: first.worker_id });
  await until("the new worker's first turn", () => adapter.workerSessions().some((s) => s.options.profile.name === next.agent && s.prompts.length > 0) || adapter.workerSessions("b").some((s) => s.prompts.length > 0));
  const prompt = adapter.workerSessions().flatMap((s) => s.prompts).find((p) => p.includes("Another agent (alpha)"))!;
  assert.match(prompt, /stopped before finishing: .*(ok|stopped)/s);
  await until("its turn to end", async () => (await info(next.worker_id)).state === "idle");
  await until("its changes to be read", () => ((gateway as unknown as { live: Map<string, { files?: string[] }> }).live.get(next.worker_id)!.files ?? []).includes("s.txt"));
  await settle();
  assert.equal((await info(next.worker_id)).overlaps, undefined, "one branch is not an overlap");
  assert.equal((await info(first.worker_id)).overlaps, undefined);
});

test("a worker that left nothing gets a fresh worktree on handover", async () => {
  adapter.failures.set("a", "Authentication required");
  const first = await start({ task: "T-empty", brief: "work", profile: "a" });
  await until("the worker to fail", () => closed(first.worker_id));
  const old = await info(first.worker_id);
  assert.equal(old.workspaceRemoved, true, "nothing in it, so it was removed");
  const next = await handoff({ worker_id: first.worker_id });
  const fresher = await info(next.worker_id);
  assert.notEqual(fresher.cwd, old.cwd);
  assert.notEqual(fresher.branch, old.branch);
  assert.ok(existsSync(fresher.cwd));
  await until("its first turn", () => adapter.workerSessions("b").some((s) => s.prompts.length === 1));
  assert.match(adapter.workerSessions("b")[0]!.prompts[0]!, /fresh one/);
});

test("stopping the new worker keeps a worktree with the old worker's work, and merging through one marks both", async () => {
  adapter.writes.set("a", { file: "kept.txt", commit: true });
  adapter.failures.set("a", "Authentication required");
  const first = await start({ task: "T-share", brief: "work", profile: "a" });
  await until("the worker to fail", () => closed(first.worker_id));
  adapter.failures.clear();
  adapter.writes.clear();
  const old = await info(first.worker_id);
  const next = await handoff({ worker_id: first.worker_id });
  await until("its turn to end", async () => (await info(next.worker_id)).state === "idle");

  // Its own work is unmerged, so closing the new worker must leave the worktree for the old one's commits.
  await gateway.stopWorker(next.worker_id);
  assert.ok(existsSync(old.cwd), "the worktree stays while its branch holds unmerged work");
  assert.equal((await info(first.worker_id)).workspaceRemoved, undefined);

  const second = await handoff({ worker_id: first.worker_id, profile: "c" });
  await until("its turn to end", async () => (await info(second.worker_id)).state === "idle");
  const merged = (await gateway.handleTool(conductor, "task_merge", { worker_id: second.worker_id })) as { merged: boolean };
  assert.equal(merged.merged, true);
  assert.equal((await info(first.worker_id)).merged, true, "the old worker was on the same branch");

  // Everything is merged and nothing is left: now the worktree goes, for both names of it.
  await gateway.stopWorker(second.worker_id);
  assert.equal(existsSync(old.cwd), false);
  assert.equal((await info(first.worker_id)).workspaceRemoved, true);
  assert.equal((await info(second.worker_id)).workspaceRemoved, true);
});

test("closing an old worker leaves the worktree while another open worker uses it", async () => {
  adapter.writes.set("a", { file: "kept.txt", commit: true });
  const first = await start({ task: "T-inuse", brief: "work", profile: "a" });
  await until("its turn to end", async () => (await info(first.worker_id)).state === "idle");
  const old = await info(first.worker_id);
  // Merged, so on its own the worktree would count as untouched once the worker closes.
  await gateway.handleTool(conductor, "task_merge", { worker_id: first.worker_id });
  const stopping = gateway.stopWorker(first.worker_id);
  await stopping;
  assert.equal(existsSync(old.cwd), false, "alone, it is removed");

  const other = await start({ task: "T-inuse-2", brief: "work", profile: "a" });
  await until("its turn to end", async () => (await info(other.worker_id)).state === "idle");
  const shared = await info(other.worker_id);
  await gateway.handleTool(conductor, "task_merge", { worker_id: other.worker_id });
  // A second worker on the same tree, as a handover makes it; the first one's close must not take the tree away.
  const internal = gateway as unknown as { live: Map<string, { info: WorkerInfo }> };
  const twin = await start({ task: "T-inuse-3", brief: "work", profile: "b" });
  const twinLive = internal.live.get(twin.worker_id)!;
  Object.assign(twinLive.info, { cwd: shared.cwd, branch: shared.branch, baseCommit: shared.baseCommit, isolated: true });
  await until("its turn to end", async () => (await info(twin.worker_id)).state === "idle");
  await gateway.stopWorker(other.worker_id);
  assert.ok(existsSync(shared.cwd), "the twin still works there");
  await gateway.stopWorker(twin.worker_id);
  assert.equal(existsSync(shared.cwd), false, "the last one out removes it");
});
