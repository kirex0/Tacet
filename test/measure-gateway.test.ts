/**
 * The gateway keeps a small record of how each worker's run went: brief sizes, context peak, send-backs, checks, reviews.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage, type StorageProvider } from "../src/providers/storage.js";

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions, private readonly world: World) {}
  async prompt(text: string) {
    this.prompts.push(text);
    await this.world.onPrompt(this, text);
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  onPrompt: (session: Session, text: string) => unknown = () => {};
  async start(options: StartSessionOptions) {
    const session = new Session(options, this);
    this.sessions.push(session);
    return session;
  }
}

const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];
/** Passes only when the branch contains good.txt. */
const CHECK = { name: "unit", command: `node -e "if(!require('fs').existsSync('good.txt')){console.error('FAIL');process.exit(3)}"` };

let repo: string;
let world: World;
let gateway: Gateway;
const conductor = { role: "conductor" as const };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 300 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const isReview = (text: string) => text.startsWith("You are a reviewer in Tacet");
const report = (workerId: string, summary: string) => gateway.handleTool({ role: "worker", workerId }, "report", { summary, status: "done" });
const find = (id: string) => gateway.readWorker(id).worker;

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  world = new World();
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
    checks: [],
    ...overrides,
  });
  await gateway.listen();
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-measure-"));
  execFileSync("git", ["-C", repo, "init", "-b", "main"]);
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init"]);
});
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("a worker's brief sizes are recorded and add up", async () => {
  await fresh();
  const pending = (await gateway.handleTool(conductor, "rule_set", { text: "Use Vitest", scope: "all", kind: "instruction" })) as { pending_card: string };
  await gateway.answerCard(pending.pending_card, { optionId: "accept" });
  const started = await gateway.startWorker({ taskId: "M-1", brief: "do the thing" });
  await until(() => world.sessions.at(-1)?.prompts.length === 1, "the first turn");
  const brief = world.sessions.at(-1)!.prompts[0]!;
  const sizes = find(started.id).measure!.brief!;
  assert.equal(sizes.fixed + sizes.rules + sizes.notes + sizes.task, brief.length);
  assert.ok(sizes.rules >= "Use Vitest".length);
  assert.equal(sizes.notes, 0);
  assert.equal(sizes.task, "do the thing".length);
});

test("the largest context is kept", async () => {
  await fresh();
  const started = await gateway.startWorker({ taskId: "M-2", brief: "do the thing" });
  await until(() => world.sessions.at(-1)?.prompts.length === 1, "the first turn");
  const hooks = world.sessions.at(-1)!.options.hooks;
  hooks.onUpdate({ kind: "usage", usage: { contextUsed: 500 } });
  hooks.onUpdate({ kind: "usage", usage: { contextUsed: 200 } });
  assert.equal(find(started.id).measure!.peakContext, 500);
});

test("a worker sent back once whose checks then pass is passed_after_fix", async () => {
  await fresh({ checks: [CHECK] });
  world.onPrompt = async (session, text) => {
    const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    if (text.includes("Task M-3")) {
      writeFileSync(join(me.cwd, "wrong.txt"), "oops\n");
      await report(me.id, "All done.");
    }
    else {
      writeFileSync(join(me.cwd, "good.txt"), "ok\n");
      await report(me.id, "Fixed.");
    }
  };
  const started = await gateway.startWorker({ taskId: "M-3", brief: "add the file" });
  await until(() => find(started.id).measure?.checks !== undefined, "the checks outcome");
  const info = find(started.id);
  assert.equal(info.measure!.checks, "passed_after_fix");
  assert.equal(info.measure!.sentBack!.checks, 1);
});

test("a worker sent back once for an unmet condition counts it as accept", async () => {
  await fresh();
  world.onPrompt = async (session, text) => {
    const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    if (text.includes("Task M-3b")) {
      writeFileSync(join(me.cwd, "wrong.txt"), "oops\n");
      await report(me.id, "All done.");
    } else {
      writeFileSync(join(me.cwd, "plan.md"), "the plan\n");
      await report(me.id, "Wrote the plan.");
    }
  };
  const started = await gateway.startWorker({ taskId: "M-3b", brief: "write the plan", accept: [{ file: "plan.md" }] });
  await until(() => find(started.id).measure?.checks !== undefined, "the checks outcome");
  const info = find(started.id);
  assert.deepEqual(info.measure!.sentBack, { accept: 1 });
  assert.equal(info.measure!.checks, "passed_after_fix");
});

test("a review verdict is recorded on the reviewed worker", async () => {
  await fresh();
  world.onPrompt = async (session, text) => {
    const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    if (isReview(text)) await report(me.id, "Verdict: approve\n\nChecked it.");
    else if (text.startsWith("You are a worker in Tacet")) {
      writeFileSync(join(me.cwd, "discount.js"), "exports.discount = (price) => price * 0.9;\n");
      await report(me.id, "Done.");
    }
  };
  const started = await gateway.startWorker({ taskId: "M-4", brief: "do the thing" });
  await until(() => find(started.id).state === "idle", "the worker to be idle");
  const reviewer = (await gateway.handleTool(conductor, "review_start", { worker_id: started.id })) as { reviewer_id: string };
  await until(() => find(started.id).review?.status === "approved", "the verdict");
  assert.deepEqual(find(started.id).measure!.reviews, { rounds: 1, first: "approved", last: "approved" });
  const rawSizes = find(reviewer.reviewer_id).measure!.brief!;
  assert.deepEqual([rawSizes.fixed, rawSizes.rules, rawSizes.notes], [0, 0, 0]);
  assert.equal(rawSizes.task, world.sessions.find((s) => isReview(s.prompts[0] ?? ""))!.prompts[0]!.length);
});

test("a handed-over worker is marked", async () => {
  await fresh();
  const started = await gateway.startWorker({ taskId: "M-5", brief: "do the thing" });
  await until(() => world.sessions.at(-1)?.prompts.length === 1, "the first turn");
  await gateway.stopWorker(started.id);
  await gateway.handleTool(conductor, "worker_handoff", { worker_id: started.id, profile: "alpha" });
  assert.equal(find(started.id).measure!.handedOff, true);
});

test("a worker that fails records why", async () => {
  await fresh();
  world.onPrompt = () => {
    throw new Error("usage limit reached");
  };
  const started = await gateway.startWorker({ taskId: "M-7", brief: "do the thing" });
  // The state changes a moment before the gateway has classified the failure.
  await until(() => find(started.id).measure?.failure !== undefined, "the failure to be recorded");
  assert.equal(find(started.id).state, "failed");
  assert.equal(find(started.id).measure!.failure, "limit");
});

test("the record survives a restart", async () => {
  const storage: StorageProvider = new MemoryStorage();
  await fresh({ storage, checks: [CHECK] });
  world.onPrompt = async (session) => {
    const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    writeFileSync(join(me.cwd, "good.txt"), "ok\n");
    await report(me.id, "Done.");
  };
  const started = await gateway.startWorker({ taskId: "M-6", brief: "do the thing" });
  await until(() => find(started.id).measure?.checks !== undefined, "the checks outcome");
  await gateway.shutdown();
  await fresh({ storage, checks: [CHECK] });
  assert.equal(find(started.id).measure!.checks, "passed_first");
});
