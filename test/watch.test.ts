/**
 * A worker that is going nowhere is noticed: one repeating itself is interrupted, one gone quiet is put to the human.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

/** A session whose turns run until released or cancelled, and which can be made to emit tool calls. */
class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  cancels = 0;
  private finish?: (reason: string) => void;
  private calls = 0;
  constructor(readonly options: StartSessionOptions, private readonly world: World) {}
  async prompt(text: string) {
    this.prompts.push(text);
    const scripted = this.world.onPrompt?.(this, text);
    if (scripted !== undefined) {
      this.options.hooks.onUpdate({ kind: "text", text: scripted });
      return { stopReason: "end_turn" };
    }
    const reason = await new Promise<string>((resolve) => (this.finish = resolve));
    return { stopReason: reason };
  }
  tool(title: string, input?: string) {
    const toolCallId = `t${(this.calls += 1)}`;
    this.options.hooks.onUpdate({ kind: "tool", toolCallId, title, status: "in_progress", input });
    this.options.hooks.onUpdate({ kind: "tool", toolCallId, status: "failed" });
  }
  say(text: string) {
    this.options.hooks.onUpdate({ kind: "text", text });
  }
  release() {
    this.finish?.("end_turn");
  }
  async cancel() {
    this.cancels += 1;
    this.finish?.("cancelled");
  }
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  onPrompt?: (session: Session, text: string) => string | undefined;
  async start(options: StartSessionOptions) {
    const session = new Session(options, this);
    this.sessions.push(session);
    return session;
  }
}

const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];
let repo: string;
let world: World;
let gateway: Gateway;
let events: GatewayEvent[];
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const isNudge = (text: string) => text.startsWith("Tacet interrupted you: you made the same tool call");
const reports = () => events.flatMap((e) => (e.type === "worker.report" ? [e.report] : []));
const stuckCards = () => gateway.listCards().filter((c) => c.kind === "stuck");

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  world = new World();
  events = [];
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`),
    watch: { repeatLimit: 3, silentMinutes: 0, maxTurnMinutes: 0, intervalMs: 20 },
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

async function start(taskId: string): Promise<{ id: string; session: Session }> {
  const worker = await gateway.startWorker({ taskId, brief: "do the thing" });
  await until(() => world.sessions.length > 0 && world.sessions.at(-1)!.prompts.length === 1, "the first turn to begin");
  return { id: worker.id, session: world.sessions.at(-1)! };
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-watch-"));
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

test("a worker making the same tool call over and over is interrupted and told to try something else", async () => {
  await fresh();
  const { id, session } = await start("LOOP-1");
  session.tool("npm test", '{"command":"npm test"}');
  session.tool("npm test", '{"command":"npm test"}');
  assert.equal(session.cancels, 0, "two in a row is not a loop");
  session.tool("npm test", '{"command":"npm test"}');

  await until(() => session.prompts.length === 2, "the nudge turn");
  assert.equal(session.cancels, 1);
  assert.ok(isNudge(session.prompts[1]!));
  assert.match(session.prompts[1]!, /3 times in a row \(npm test\)/);
  assert.equal(reports().length, 0, "the interrupted turn is not reported as the worker's result");
  assert.equal(stuckCards().length, 0, "the first time, the human is not bothered");
  assert.equal(gateway.readWorker(id).worker.stuck?.reason, "repeating");

  // It recovers: the turn ends normally, and it is no longer marked as stuck.
  session.say("Found it: the test needed a build first.");
  session.release();
  await until(() => reports().length === 1, "its report");
  assert.equal(gateway.readWorker(id).worker.stuck, undefined);
});

test("different calls, or the same call with different arguments, are not a loop", async () => {
  await fresh();
  const { session } = await start("LOOP-2");
  for (const file of ["a.ts", "b.ts", "c.ts", "d.ts"]) session.tool("Read file", `{"path":"${file}"}`);
  for (let i = 0; i < 4; i++) {
    session.tool("npm test");
    session.tool("Edit app.ts");
  }
  await pause(60);
  assert.equal(session.cancels, 0);
});

test("a worker that loops again after being told goes to the human, who can stop it", async () => {
  await fresh();
  const { id, session } = await start("LOOP-3");
  for (let i = 0; i < 3; i++) session.tool("npm test");
  await until(() => session.prompts.length === 2, "the nudge turn");
  for (let i = 0; i < 3; i++) session.tool("npm test");

  await until(() => stuckCards().length === 1, "a card");
  const [card] = stuckCards();
  assert.equal(session.cancels, 1, "it is not interrupted a second time without being asked");
  assert.match(card!.title, new RegExp(`Worker ${id} on LOOP-3 may be stuck`));
  assert.match(card!.body, /has already been told once/);
  assert.deepEqual(card!.options.map((o) => o.id), ["wait", "nudge", "stop"]);

  world.onPrompt = (_s, text) => (text.startsWith("Tacet: the human has stopped this task") ? "I kept running the tests; they fail on a missing build." : undefined);
  await gateway.answerCard(card!.id, { optionId: "stop" });
  await until(() => reports().some((r) => r.status === "stopped"), "the stop summary");
  assert.match(reports().at(-1)!.summary, /^I kept running the tests/);
});

test("a worker that goes quiet is put to the human; output withdraws the question", async () => {
  await fresh({ watch: { repeatLimit: 0, silentMinutes: 0.002, maxTurnMinutes: 0, intervalMs: 20 } });
  const { id, session } = await start("QUIET-1");
  session.options.hooks.onUpdate({ kind: "tool", toolCallId: "long", title: "npm run build", status: "in_progress" });

  await until(() => stuckCards().length === 1, "a card");
  assert.match(stuckCards()[0]!.body, /It has produced nothing for \d+ seconds\. The last thing it started was: npm run build\./);
  assert.equal(session.cancels, 0, "silence alone never interrupts: it may be a long command");
  await pause(200);
  assert.equal(stuckCards().length, 1, "and it is asked about once, not on every pass");

  session.say("Build finished.");
  await until(() => stuckCards().length === 0, "the card to be withdrawn");
  assert.equal(gateway.readWorker(id).worker.stuck, undefined);
});

test("keep waiting starts the clock again; the human's own words interrupt the worker", async () => {
  await fresh({ watch: { repeatLimit: 0, silentMinutes: 0.005, maxTurnMinutes: 0, intervalMs: 20 } });
  const { session } = await start("QUIET-2");
  await until(() => stuckCards().length === 1, "a card");
  const first = stuckCards()[0]!;
  await gateway.answerCard(first.id, { optionId: "wait" });
  assert.equal(stuckCards().length, 0);
  assert.equal(session.cancels, 0);

  await until(() => stuckCards().length === 1, "a second card after another silence");
  await gateway.answerCard(stuckCards()[0]!.id, { text: "Skip the build and just run the unit tests." });
  await until(() => session.prompts.length === 2, "the interrupting turn");
  assert.equal(session.cancels, 1);
  assert.equal(session.prompts[1], "Message from the human:\nSkip the build and just run the unit tests.");
  assert.equal(reports().length, 0);
});

test("a turn that runs too long is put to the human even while it is producing output", async () => {
  await fresh({ watch: { repeatLimit: 0, silentMinutes: 0, maxTurnMinutes: 0.003, intervalMs: 20 } });
  const { session } = await start("LONG-1");
  const chatter = setInterval(() => session.say("still going. "), 20);
  try {
    await until(() => stuckCards().length === 1, "a card");
    assert.match(stuckCards()[0]!.body, /^It has been working on one turn for \d+ seconds without finishing or reporting\./);
    await gateway.answerCard(stuckCards()[0]!.id, { optionId: "nudge" });
    await until(() => session.prompts.length === 2, "the interrupting turn");
    assert.match(session.prompts[1]!, /the human wants to know where you are/);
  } finally {
    clearInterval(chatter);
  }
});

test("a worker waiting on the human is not counted as silent, and the tests can be turned off", async () => {
  await fresh({ watch: { repeatLimit: 0, silentMinutes: 0.002, maxTurnMinutes: 0, intervalMs: 20 } });
  const { id } = await start("ASK-1");
  await gateway.handleTool({ role: "worker", workerId: id }, "ask", { question: "Ship on Friday?", category: "scope" });
  await pause(300);
  assert.equal(stuckCards().length, 0);

  await fresh({ watch: { repeatLimit: 0, silentMinutes: 0, maxTurnMinutes: 0, intervalMs: 20 } });
  const { session } = await start("OFF-1");
  for (let i = 0; i < 10; i++) session.tool("npm test");
  await pause(200);
  assert.deepEqual([session.cancels, stuckCards().length], [0, 0]);
});
