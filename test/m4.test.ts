/**
 * M4 checks: SQLite storage, restart recovery, the ledger, budgets, config and doctor.
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { checkAgent } from "../src/commands/doctor.js";
import { defaultProfiles } from "../src/config.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { SqliteStorage } from "../src/providers/sqlite.js";
import { loadConfig, mergeProfiles, parseFlags, resolveSettings } from "../src/settings.js";

/** Stands in for agents. Sessions outlive a gateway, as a real agent's stored sessions do. */
class World implements AgentAdapter {
  known = new Set<string>();
  starts: Array<{ profile: string; resumed?: string; prompts: string[] }> = [];
  canResume = true;
  /** Resolves each prompt when released, so a test can stop the gateway mid-turn. */
  hold = false;
  private pending: Array<() => void> = [];
  onPrompt?: (profile: string, text: string, sessionId: string) => void | Promise<void>;

  release() {
    this.hold = false;
    for (const go of this.pending.splice(0)) go();
  }

  async start(options: StartSessionOptions): Promise<AgentSession> {
    if (options.resumeSessionId && (!this.canResume || !this.known.has(options.resumeSessionId))) {
      throw new Error("session not found");
    }
    const sessionId = options.resumeSessionId ?? `s-${this.known.size + 1}`;
    this.known.add(sessionId);
    const record = { profile: options.profile.name, resumed: options.resumeSessionId, prompts: [] as string[] };
    this.starts.push(record);
    const world = this;
    return {
      sessionId,
      capabilities: { resume: true, needsLogin: false },
      availableModels: [],
      exited: new Promise(() => {}),
      async prompt(text) {
        record.prompts.push(text);
        await world.onPrompt?.(options.profile.name, text, sessionId);
        if (world.hold) await new Promise<void>((resolve) => world.pending.push(resolve));
        options.hooks.onUpdate({ kind: "text", text: `done ${record.prompts.length}` });
        return { stopReason: "end_turn" };
      },
      async cancel() {},
      async close() {},
    };
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
let dir: string;
let world: World;
const conductor = { role: "conductor" as const };

function open(name: string, overrides: Partial<GatewayOptions> = {}): Gateway {
  return new Gateway({
    auth: new LocalTokenAuth(),
    storage: new SqliteStorage(join(dir, `${name}.db`)),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: dir,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(dir, `${name}-rules.json`),
    ...overrides,
  });
}
const settle = async (gateway: Gateway) => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

before(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-m4-"));
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

test("SQLite storage keeps events in order and documents by collection across reopen", async () => {
  const file = join(dir, "plain.db");
  const first = new SqliteStorage(file);
  await first.appendEvent({ type: "chat.message", from: "human", text: "one" });
  await first.appendEvent({ type: "chat.message", from: "conductor", text: "two" });
  await first.put("things", "a", { n: 1 });
  await first.put("things", "a", { n: 2 });
  await first.put("things", "b", { n: 3 });
  await first.put("other", "a", { n: 9 });
  await first.close();

  const second = new SqliteStorage(file);
  const next = await second.appendEvent({ type: "chat.delta", text: "three" });
  assert.equal(next.seq, 3, "sequence numbers continue after a restart");
  assert.deepEqual((await second.listEvents(1)).map((e) => [e.seq, e.type]), [[2, "chat.message"], [3, "chat.delta"]]);
  assert.deepEqual(await second.list("things"), [{ n: 2 }, { n: 3 }]);
  assert.deepEqual(await second.get("other", "a"), { n: 9 });
  await second.remove("things", "a");
  assert.equal(await second.get("things", "a"), undefined);
  await second.close();
});

test("a restart mid-turn loses no task: running workers resume, idle ones wait, and history is kept", async () => {
  world = new World();
  let gateway = open("restart");
  await gateway.listen();
  const idle = await gateway.startWorker({ taskId: "IDLE-1", brief: "quick job" });
  await settle(gateway);

  world.hold = true;
  const busy = await gateway.startWorker({ taskId: "BUSY-1", brief: "long job" });
  await pause(60);
  assert.equal(gateway.readWorker(busy.id).worker.state, "running");
  await gateway.handleTool(conductor, "worker_send", { worker_id: busy.id, message: "also add tests" });
  await gateway.shutdown();
  world.release();

  // A new process: same database, fresh gateway.
  world.starts.length = 0;
  const events: GatewayEvent[] = [];
  gateway = open("restart");
  await gateway.subscribe((event) => events.push(event));
  await gateway.listen();
  await settle(gateway);

  const workers = await gateway.listWorkers();
  assert.deepEqual(workers.map((w) => [w.taskId, w.state]).sort(), [["BUSY-1", "idle"], ["IDLE-1", "idle"]]);
  // Only the worker with outstanding work was reattached; the idle one costs nothing until used.
  assert.deepEqual(world.starts.map((s) => s.resumed), [busy.sessionId ?? "s-2"]);
  const resumed = world.starts[0]!;
  assert.match(resumed.prompts[0]!, /Tacet was restarted while you were working/);
  assert.match(resumed.prompts[1]!, /also add tests/, "the queued follow-up was not lost");
  assert.deepEqual(events.filter((e) => e.type === "worker.recovered").map((e) => e.type === "worker.recovered" && e.how), ["resumed"]);
  assert.ok(events.some((e) => e.type === "gateway.restarted" && e.workers === 2));

  // The idle worker is reattached on demand.
  await gateway.sendToWorker(idle.id, "one more thing");
  await settle(gateway);
  assert.equal(world.starts.at(-1)!.resumed, "s-1");
  assert.match(world.starts.at(-1)!.prompts[0]!, /one more thing/);

  // The full event history from before the restart is still replayable.
  const history = await new Promise<GatewayEvent[]>((resolve) => {
    const seen: GatewayEvent[] = [];
    void gateway.subscribe((event) => seen.push(event), 0).then(() => resolve(seen));
  });
  assert.equal(history[0]!.seq, 1);
  assert.ok(history.filter((e) => e.type === "worker.started").length >= 2);
  await gateway.shutdown();
});

test("a worker that cannot be resumed is restarted if it never finished a turn, and failed otherwise", async () => {
  world = new World();
  let gateway = open("noresume");
  await gateway.listen();
  const done = await gateway.startWorker({ taskId: "DONE-1", brief: "finished one turn" });
  await settle(gateway);
  world.hold = true;
  const fresh = await gateway.startWorker({ taskId: "FRESH-1", brief: "the original brief" });
  await gateway.handleTool(conductor, "worker_send", { worker_id: done.id, message: "second turn" });
  await pause(60);
  await gateway.shutdown();
  world.release();

  world.canResume = false;
  world.starts.length = 0;
  gateway = open("noresume");
  await gateway.listen();
  await settle(gateway);

  const byTask = Object.fromEntries((await gateway.listWorkers()).map((w) => [w.taskId, w]));
  assert.equal(byTask["FRESH-1"]!.state, "idle");
  assert.match(world.starts.find((s) => !s.resumed)!.prompts[0]!, /the original brief/, "its first turn was run again from the stored brief");
  assert.equal(byTask["DONE-1"]!.state, "failed");
  assert.match(byTask["DONE-1"]!.error!, /could not be resumed after a restart/);
  assert.equal(fresh.id, byTask["FRESH-1"]!.id);
  await gateway.shutdown();
});

test("open cards and questions survive a restart and still do their job when answered", async () => {
  world = new World();
  world.onPrompt = async (profile, text) => {
    if (profile !== "alpha" || !text.includes("Task ASK-1")) return;
    const [worker] = await current.listWorkers();
    await current.handleTool({ role: "worker", workerId: worker!.id }, "ask", { question: "Ship dark mode?", category: "scope", options: ["Yes", "No"] });
  };
  let current = open("cards");
  await current.listen();
  await current.handleTool(conductor, "worker_start", { task: "ASK-1", brief: "work" });
  await current.handleTool(conductor, "rule_set", { text: "Write tests first", scope: "all", kind: "instruction" });
  await settle(current);
  assert.equal(current.listCards().length, 2);
  await current.shutdown();

  world.starts.length = 0;
  current = open("cards");
  await current.listen();
  const cards = current.listCards();
  assert.deepEqual(cards.map((c) => c.kind).sort(), ["question", "rule"]);

  await current.answerCard(cards.find((c) => c.kind === "rule")!.id, { optionId: "accept" });
  assert.deepEqual(current.listRules().map((r) => r.text), ["Write tests first"]);

  await current.answerCard(cards.find((c) => c.kind === "question")!.id, { optionId: "o1" });
  await settle(current);
  assert.match(world.starts.at(-1)!.prompts[0]!, /Answer to your question "Ship dark mode\?" \(from the human\):\nYes/);
  assert.equal(current.listCards().length, 0);
  await current.shutdown();
});

test("the conductor resumes its session after a restart, or is told where things stand if it cannot", async () => {
  world = new World();
  let gateway = open("boss", { conductorProfile: "boss" });
  await gateway.listen();
  gateway.chat("hello");
  await settle(gateway);
  await gateway.handleTool(conductor, "ledger_record", { task: "SHOP-1", goal: "Build the cart", phase: "implementation", next_step: "merge the API worker", rejected: "client-side totals: rounding errors" });
  await gateway.shutdown();

  world.starts.length = 0;
  gateway = open("boss", { conductorProfile: "boss" });
  await gateway.listen();
  gateway.chat("status?");
  await settle(gateway);
  assert.equal(world.starts[0]!.resumed, "s-1");
  assert.doesNotMatch(world.starts[0]!.prompts[0]!, /You are the conductor in Tacet/, "a resumed conductor is not briefed again");
  await gateway.shutdown();

  world.canResume = false;
  world.starts.length = 0;
  gateway = open("boss", { conductorProfile: "boss" });
  await gateway.listen();
  gateway.chat("status again?");
  await settle(gateway);
  const prompt = world.starts[0]!.prompts[0]!;
  assert.match(prompt, /^You are the conductor in Tacet/);
  assert.match(prompt, /earlier conversation could not be restored/);
  assert.match(prompt, /SHOP-1: Build the cart\n  phase: implementation\n  next step: merge the API worker\n  ruled out: client-side totals: rounding errors/);
  const entry = (await gateway.handleTool(conductor, "ledger_read", { task: "SHOP-1" })) as { nextStep: string; rejected: string[] };
  assert.equal(entry.nextStep, "merge the API worker");
  assert.deepEqual(entry.rejected, ["client-side totals: rounding errors"]);
  await gateway.shutdown();
});

test("turn budgets pause work, raise one card, and resume when the human allows more", async () => {
  world = new World();
  const gateway = open("budget", { budget: { maxTurnsPerTask: 2, maxTurnsPerDay: 5 } });
  await gateway.listen();
  const worker = await gateway.startWorker({ taskId: "B-1", brief: "work" });
  await settle(gateway);
  await gateway.handleTool(conductor, "worker_send", { worker_id: worker.id, message: "turn two" });
  await settle(gateway);
  assert.equal(gateway.readWorker(worker.id).worker.turns, 2);

  await assert.rejects(gateway.handleTool(conductor, "worker_send", { worker_id: worker.id, message: "turn three" }), /turn budget for task B-1 is used up \(2 of 2\)/);
  await assert.rejects(gateway.handleTool(conductor, "worker_start", { task: "B-1", brief: "another worker" }), /used up/);
  const cards = gateway.listCards().filter((c) => c.kind === "budget");
  assert.equal(cards.length, 1, "one card, not one per refused call");
  assert.deepEqual(cards[0]!.options.map((o) => o.label), ["Allow 1 more turns", "Keep it paused"]);

  // Another task is unaffected by this task's limit.
  await gateway.startWorker({ taskId: "B-2", brief: "other work" });
  await settle(gateway);

  await gateway.answerCard(cards[0]!.id, { optionId: "raise" });
  await gateway.handleTool(conductor, "worker_send", { worker_id: worker.id, message: "turn three" });
  await settle(gateway);
  assert.equal(gateway.readWorker(worker.id).worker.turns, 3);
  assert.equal((await gateway.snapshot()).turnsToday, 4);
  await gateway.shutdown();
});

test("project config is read, flags override it, and custom profiles replace built-ins by name", () => {
  const project = join(dir, "proj");
  mkdirSync(join(project, ".tacet"), { recursive: true });
  writeFileSync(
    join(project, ".tacet", "config.json"),
    JSON.stringify({ conductor: "claude-code", worker: "ask", trust: "ask", budget: { maxTurnsPerDay: 40 }, profiles: [{ name: "kiro", agent: "kiro", command: "my-kiro" }, { name: "local", agent: "x", command: "x" }] }),
  );
  assert.equal(loadConfig(project).budget!.maxTurnsPerDay, 40);
  const fromConfig = resolveSettings({ cwd: project });
  assert.deepEqual([fromConfig.conductor, fromConfig.worker, fromConfig.workerLabel, fromConfig.trust], ["claude-code", undefined, "ask", "ask"]);
  assert.equal(fromConfig.profiles.find((p) => p.name === "kiro")!.command, "my-kiro");
  assert.ok(fromConfig.profiles.some((p) => p.name === "local") && fromConfig.profiles.some((p) => p.name === "codex"));

  const { flags, rest } = parseFlags(["serve", "--conductor", "kiro", "--worker", "mock", "--memory", "hello there"]);
  assert.deepEqual(rest, ["serve", "hello there"]);
  const withFlags = resolveSettings({ ...flags, cwd: project });
  assert.deepEqual([withFlags.conductor, withFlags.worker, flags.memory], ["kiro", "mock", true]);

  assert.deepEqual(resolveSettings({ cwd: dir }).conductor, "kiro", "defaults apply without a config file");
  writeFileSync(join(project, ".tacet", "config.json"), "{ not json");
  assert.throws(() => loadConfig(project), /could not read .*config\.json/);
  assert.deepEqual(mergeProfiles().map((p) => p.name), ["mock", "claude-code", "kiro", "codex", "opencode", "goose", "antigravity"]);
});

test("doctor reports a working agent, a missing one with its install hint, and never sends a prompt", async () => {
  const mock = defaultProfiles.find((p) => p.name === "mock")!;
  const ok = await checkAgent(mock);
  assert.deepEqual([ok.status, ok.canResume, ok.models], ["ok", false, 0]);

  const missing = await checkAgent({ name: "ghost", agent: "ghost", command: "tacet-no-such-agent", installHint: "Install Ghost first" });
  assert.deepEqual([missing.status, missing.detail], ["not-installed", "Install Ghost first"]);

  const broken = await checkAgent({ name: "broken", agent: "broken", command: process.execPath, args: ["-e", "process.exit(3)"] });
  assert.equal(broken.status, "error");
  assert.match(broken.detail, /exited with code 3/);
});

test("rule_set takes a when, a title and a doc, and the card says where it applies", async () => {
  world = new World();
  const gateway = open("rule-when");
  await gateway.listen();
  await gateway.handleTool(conductor, "rule_set", { text: "Use Tailwind", kind: "instruction", title: "UI style", doc: "docs/ui.md", when: { paths: ["gui/**"], roles: ["worker", "reviewer"] } });
  const card = gateway.listCards()[0]!;
  assert.match(card.body, /UI style/);
  assert.match(card.body, /Applies to: worker, reviewer; files gui\/\*\*/);
  assert.match(card.body, /docs\/ui\.md/);
  await gateway.answerCard(card.id, { optionId: "accept" });
  const [saved] = gateway.listRules();
  assert.deepEqual([saved?.title, saved?.doc, saved?.when], ["UI style", "docs/ui.md", { paths: ["gui/**"], roles: ["worker", "reviewer"] }]);
  await gateway.shutdown();
});

test("rule_set still takes an old scope, and says every worker and reviewer for none", async () => {
  world = new World();
  const gateway = open("rule-scope");
  await gateway.listen();
  await gateway.handleTool(conductor, "rule_set", { text: "Check the layout", kind: "instruction", scope: "tag:frontend" });
  await gateway.handleTool(conductor, "rule_set", { text: "Be kind", kind: "instruction" });
  const [old, none] = gateway.listCards();
  assert.match(old!.body, /Applies to: tags frontend/);
  assert.match(none!.body, /Applies to: every worker and reviewer/);
  await gateway.answerCard(old!.id, { optionId: "accept" });
  assert.deepEqual(gateway.listRules()[0]?.when, { tags: ["frontend"] });
  await assert.rejects(gateway.handleTool(conductor, "rule_set", { text: "x", kind: "instruction", when: { tags: "x" } }), /when\.tags/);
  await gateway.shutdown();
});
