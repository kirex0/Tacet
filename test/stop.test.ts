/**
 * Stopping a worker part-way must not lose its work: it summarises, and the report says what it left behind.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

/** A session whose turns run until they are released or cancelled, like a real agent mid-task. */
class SlowSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  cancels = 0;
  private finish?: (reason: string) => void;
  constructor(readonly options: StartSessionOptions, private readonly world: World) {}
  async prompt(text: string) {
    this.prompts.push(text);
    const scripted = await this.world.onPrompt?.(this, text);
    if (scripted !== undefined) {
      if (scripted) this.options.hooks.onUpdate({ kind: "text", text: scripted });
      return { stopReason: "end_turn" };
    }
    // No script for this prompt: work until released or cancelled.
    this.options.hooks.onUpdate({ kind: "text", text: "Halfway through the parser. " });
    const reason = await new Promise<string>((resolve) => (this.finish = resolve));
    return { stopReason: reason };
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
  sessions: SlowSession[] = [];
  /** Return a string to end the turn saying it, "" to end it silently, or undefined to keep working. */
  onPrompt?: (session: SlowSession, text: string) => string | undefined | Promise<string | undefined>;
  async start(options: StartSessionOptions) {
    const session = new SlowSession(options, this);
    this.sessions.push(session);
    return session;
  }
  workers() {
    return this.sessions.filter((s) => s.options.profile.name !== "boss");
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
let repo: string;
let world: World;
let gateway: Gateway;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isSummaryRequest = (text: string) => text.startsWith("Tacet: the human has stopped this task");
const reports = () => events.flatMap((e) => (e.type === "worker.report" ? [e.report] : []));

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
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-stop-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
beforeEach(() => fresh());
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("a worker stopped part-way is asked for a summary, and its report says what it left on its branch", async () => {
  await fresh({ conductorProfile: "boss" });
  world.onPrompt = async (session, text) => {
    if (session.options.profile.name === "boss") return "ok";
    if (!isSummaryRequest(text)) return undefined;
    const [worker] = await gateway.listWorkers();
    await gateway.handleTool({ role: "worker", workerId: worker!.id }, "report", { summary: "Finished the tokenizer. The parser is half-done in parser.ts: expressions work, statements do not.", status: "done" });
    return "Summary sent.";
  };
  const started = await gateway.startWorker({ taskId: "LANG-1", brief: "write a parser" });
  await pause(80);
  const { cwd, branch } = gateway.readWorker(started.id).worker;
  writeFileSync(join(cwd, "parser.ts"), "// half a parser\n");
  writeFileSync(join(cwd, "app.txt"), "base\nchanged\n");

  await gateway.stopWorker(started.id);

  const session = world.workers()[0]!;
  assert.equal(session.cancels, 1, "the turn in flight was interrupted");
  assert.ok(isSummaryRequest(session.prompts[1]!), "then it was asked to summarise");

  const all = reports();
  assert.equal(all.length, 1, "exactly one report: no fallback for the interrupted turn, no second copy of the summary");
  const report = all[0]!;
  assert.deepEqual([report.status, report.structured], ["stopped", true]);
  assert.match(report.summary, /^Finished the tokenizer\. The parser is half-done in parser\.ts/);
  assert.match(report.summary, new RegExp(`\\[Tacet\\] Its work is kept, unmerged, on branch ${branch}: 2 files changed \\(app\\.txt, parser\\.ts\\)`));
  assert.match(report.summary, new RegExp(`task_merge with worker id ${started.id}`));

  const { worker } = gateway.readWorker(started.id);
  assert.deepEqual([worker.state, worker.stopping, worker.workspaceRemoved], ["stopped", false, undefined]);
  assert.ok(existsSync(join(cwd, "parser.ts")), "the worktree with its work is still there");

  // The conductor is told, once.
  await pause(80);
  const boss = world.sessions.find((s) => s.options.profile.name === "boss")!;
  assert.equal(boss.prompts.join("\n").split("status stopped").length - 1, 1);
});

test("the worker's stopped work can still be merged afterwards", async () => {
  world.onPrompt = (_s, text) => (isSummaryRequest(text) ? "Wrote notes.md." : undefined);
  const started = await gateway.startWorker({ taskId: "DOC-1", brief: "write notes" });
  await pause(80);
  writeFileSync(join(gateway.readWorker(started.id).worker.cwd, "notes.md"), "notes\n");
  await gateway.stopWorker(started.id);

  const merged = (await gateway.handleTool(conductor, "task_merge", { worker_id: started.id })) as { merged: boolean; files: string[] };
  assert.deepEqual([merged.merged, merged.files], [true, ["notes.md"]]);
});

test("if it does not call report, what it said is the summary; if it changed nothing, the report says so", async () => {
  world.onPrompt = (_s, text) => (isSummaryRequest(text) ? "I had only read the code. Nothing is changed." : undefined);
  const started = await gateway.startWorker({ taskId: "READ-1", brief: "look around" });
  await pause(80);
  await gateway.stopWorker(started.id);

  const [report] = reports();
  assert.deepEqual([report!.status, report!.structured], ["stopped", false]);
  assert.equal(report!.summary, "I had only read the code. Nothing is changed.\n\n[Tacet] It changed no files.");
  assert.equal(gateway.readWorker(started.id).worker.workspaceRemoved, true, "an empty worktree is still cleaned up");
});

test("stopping an idle worker that has already reported is quick and adds no report", async () => {
  world.onPrompt = () => "All done.";
  const started = await gateway.startWorker({ taskId: "DONE-1", brief: "small job" });
  await pause(80);
  assert.equal(reports().length, 1);
  await gateway.stopWorker(started.id);
  assert.equal(world.workers()[0]!.prompts.length, 1, "no summary turn");
  assert.equal(reports().length, 1);
  assert.equal(gateway.readWorker(started.id).worker.state, "stopped");
});

test("stop now skips the summary but still reports the last output and what was left", async () => {
  const started = await gateway.startWorker({ taskId: "NOW-1", brief: "long job" });
  await pause(80);
  await gateway.stopWorker(started.id, { now: true });

  assert.equal(world.workers()[0]!.prompts.length, 1, "it was not asked to summarise");
  const [report] = reports();
  assert.equal(report!.status, "stopped");
  assert.match(report!.summary, /^It was stopped before it could summarise\. Its last output was:\nHalfway through the parser\./);
  assert.match(report!.summary, /\[Tacet\] It changed no files\.$/);
});

test("a summary that takes too long is cut off, and asking to stop now cuts it off at once", async () => {
  await fresh({ stopSummaryTimeoutMs: 60 });
  const slow = await gateway.startWorker({ taskId: "SLOW-1", brief: "job" });
  await pause(80);
  const began = Date.now();
  await gateway.stopWorker(slow.id);
  // Without the cut, this summary turn would never end. The bound also covers the git diff and worktree removal,
  // which take seconds on a busy Windows runner, so it only needs to be far short of forever.
  assert.ok(Date.now() - began < 15_000);
  assert.match(reports()[0]!.summary, /^It was cut off while summarising\. What it had written:\nHalfway through the parser\./);
  assert.equal(world.workers()[0]!.cancels, 2, "the summary turn was cancelled too");

  await fresh({ stopSummaryTimeoutMs: 60_000 });
  const stuck = await gateway.startWorker({ taskId: "SLOW-2", brief: "job" });
  await pause(80);
  const stopping = gateway.stopWorker(stuck.id);
  await pause(60);
  assert.equal(gateway.readWorker(stuck.id).worker.stopping, true);
  const again = gateway.stopWorker(stuck.id, { now: true });
  await Promise.all([stopping, again]);
  assert.equal(gateway.readWorker(stuck.id).worker.state, "stopped");
  assert.equal(reports().length, 1, "two stop requests, one stop");
});

test("the stop tool returns at once for a worker part-way through, and waits for an idle one", async () => {
  world.onPrompt = (_s, text) => (isSummaryRequest(text) ? "Summary." : text.includes("quick") ? "Done." : undefined);
  const busy = await gateway.startWorker({ taskId: "T-1", brief: "long job" });
  const idle = await gateway.startWorker({ taskId: "T-2", brief: "quick job" });
  // Both must be in their first turn before the stop means anything; on a loaded machine that can take a while.
  for (let i = 0; i < 100 && !(world.workers().length === 2 && world.workers().every((s) => s.prompts.length > 0) && reports().length === 1); i++) await pause(50);

  const first = (await gateway.handleTool(conductor, "worker_stop", { worker_id: busy.id })) as { stopping?: boolean; message?: string };
  assert.equal(first.stopping, true);
  assert.match(first.message!, /writing a summary/);
  const second = (await gateway.handleTool(conductor, "worker_stop", { worker_id: idle.id })) as { stopped?: boolean };
  assert.equal(second.stopped, true);

  // The stop runs on after the tool returns; wait for it rather than for a fixed time.
  for (let i = 0; i < 100 && !reports().some((r) => r.status === "stopped"); i++) await pause(50);
  assert.equal(gateway.readWorker(busy.id).worker.state, "stopped");
  assert.equal(reports().filter((r) => r.status === "stopped").length, 1);
});

test("a worker waiting on a question is asked for a summary too, and its card is withdrawn", async () => {
  world.onPrompt = async (_s, text) => {
    if (isSummaryRequest(text)) return "I was waiting to hear whether to ship on Friday.";
    const [worker] = await gateway.listWorkers();
    await gateway.handleTool({ role: "worker", workerId: worker!.id }, "ask", { question: "Ship on Friday?", category: "scope" });
    return "";
  };
  const started = await gateway.startWorker({ taskId: "ASK-1", brief: "plan the release" });
  await pause(80);
  assert.equal(gateway.listCards().length, 1);

  await gateway.stopWorker(started.id);
  assert.equal(gateway.listCards().length, 0);
  assert.match(reports().at(-1)!.summary, /^I was waiting to hear whether to ship on Friday\./);
});
