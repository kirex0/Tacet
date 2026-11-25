/**
 * Acceptance conditions, as the gateway checks them when a worker reports done.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent, WorkerReport } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

class FakeSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions, private readonly adapter: FakeAdapter) {}
  async prompt(text: string) {
    this.prompts.push(text);
    const said = (await this.adapter.onPrompt?.(this, text)) ?? "";
    if (said) this.options.hooks.onUpdate({ kind: "text", text: said });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class FakeAdapter implements AgentAdapter {
  sessions: FakeSession[] = [];
  onPrompt?: (session: FakeSession, text: string) => string | void | Promise<string | void>;
  async start(options: StartSessionOptions) {
    const session = new FakeSession(options, this);
    this.sessions.push(session);
    return session;
  }
  workers() {
    return this.sessions.filter((s) => s.options.profile.name !== "boss");
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "beta", agent: "beta", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
/** Passes only when the branch contains good.txt. */
const CHECK = { name: "unit", command: `node -e "if(!require('fs').existsSync('good.txt')){console.error('FAIL: expected good.txt to exist');process.exit(3)}console.log('1 passed')"` };

let repo: string;
let adapter: FakeAdapter;
let gateway: Gateway;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const reports = (): WorkerReport[] => events.flatMap((e) => (e.type === "worker.report" ? [e.report] : []));
const settle = async () => {
  for (let calm = 0; calm < 4; ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
const report = async (session: FakeSession, summary: string, status = "done") => {
  const worker = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
  await gateway.handleTool({ role: "worker", workerId: worker.id }, "report", { summary, status });
};
const start = (taskId: string, accept: unknown) => gateway.handleTool(conductor, "worker_start", { task: taskId, brief: "write the plan", accept }) as Promise<{ worker_id: string }>;

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  adapter = new FakeAdapter();
  events = [];
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`),
    checks: [CHECK],
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-accept-"));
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

test("a missing file is sent back once, then the work is delivered as blocked and names the condition", async () => {
  adapter.onPrompt = async (session) => {
    writeFileSync(join(session.options.cwd, "good.txt"), "ok\n");
    await report(session, "Plan written.");
  };
  const started = await start("A-1", [{ file: "docs/plan.md" }]);
  await settle();

  const worker = adapter.workers()[0]!;
  assert.equal(worker.prompts.length, 2, "one fix round");
  assert.match(worker.prompts[1]!, /^Tacet checked the conditions this task was given, and they are not met, so this is not done yet\.\n\nThis task was given conditions that must hold when it is done, and these do not:\n- file docs\/plan\.md exists \(no such file/);
  const all = reports();
  assert.equal(all.length, 1);
  const [only] = all;
  assert.deepEqual([only!.status, only!.verification?.status], ["blocked", "failed"]);
  assert.match(only!.summary, /^\[Tacet\] The worker reported this as done, but the conditions it was given are not met on its branch, and still are after it was asked to fix this once\.\nNot met:\n- file docs\/plan\.md exists \(no such file/);
  assert.match(only!.summary, /The worker's own report:\nPlan written\.$/);
  assert.deepEqual(only!.verification!.acceptance!.map((a) => [a.condition, a.passed]), [["file docs/plan.md exists", false]]);

  assert.deepEqual(gateway.readWorker(started.worker_id).worker.accept, [{ file: "docs/plan.md" }]);
  const listed = ((await gateway.handleTool(conductor, "worker_list", {})) as { workers: Array<{ accept?: unknown; acceptance?: Array<{ passed: boolean }> }> }).workers;
  assert.deepEqual([listed[0]!.accept, listed[0]!.acceptance?.map((a) => a.passed)], [[{ file: "docs/plan.md" }], [false]]);
});

test("with the file in place the report carries the met conditions, alongside the checks", async () => {
  adapter.onPrompt = async (session) => {
    mkdirSync(join(session.options.cwd, "docs"), { recursive: true });
    writeFileSync(join(session.options.cwd, "docs", "plan.md"), "# plan\n");
    writeFileSync(join(session.options.cwd, "good.txt"), "ok\n");
    await report(session, "Plan written.");
  };
  await start("A-2", [{ file: "docs\\plan.md" }, { changed: "docs/**" }]);
  await settle();
  const [only] = reports();
  assert.deepEqual([only!.status, only!.verification?.status], ["done", "passed"]);
  assert.match(only!.summary, /^Plan written\.\n\n\[Tacet\] Checked on its branch: unit passed \(\d+(\.\d)?s\)\. Conditions met: file docs\/plan\.md exists; changed a file matching docs\/\*\*\.$/);
});

test("work outside the allowed folders fails and cannot be merged until it is fixed", async () => {
  await fresh({ maxFixRounds: 0 });
  adapter.onPrompt = async (session) => {
    writeFileSync(join(session.options.cwd, "good.txt"), "ok\n");
    mkdirSync(join(session.options.cwd, "src"), { recursive: true });
    writeFileSync(join(session.options.cwd, "src", "a.ts"), "x\n");
    await report(session, "Done.");
  };
  const started = await start("A-3", [{ only: ["src/**"] }]);
  await settle();
  const [only] = reports();
  assert.equal(only!.status, "blocked");
  assert.match(only!.summary, /Not met:\n- changed only files matching src\/\*\* \(changed outside those folders: good\.txt\)/);
  await assert.rejects(gateway.handleTool(conductor, "task_merge", { worker_id: started.worker_id }), /fails its conditions \(changed only files matching src\/\*\*\), so it is not merged/);

  rmSync(join(gateway.readWorker(started.worker_id).worker.cwd, "good.txt"));
  const rerun = (await gateway.handleTool(conductor, "checks_run", { worker_id: started.worker_id })) as { status: string; acceptance: Array<{ passed: boolean }>; checks: Array<{ passed: boolean }> };
  // The project's own check wants good.txt, so the overall finding is still failed; the condition itself now holds.
  assert.deepEqual([rerun.status, rerun.acceptance.map((a) => a.passed), rerun.checks.map((c) => c.passed)], ["failed", [true], [false]]);
});

test("a worker with conditions is verified when the project has no checks, and also when it changed nothing", async () => {
  await fresh({ checks: [] });
  adapter.onPrompt = async (session) => {
    writeFileSync(join(session.options.cwd, "notes.md"), "n\n");
    await report(session, "Notes made.");
  };
  await start("A-4", [{ file: "notes.md" }]);
  await settle();
  assert.equal(reports()[0]!.verification?.status, "passed");
  assert.match(reports()[0]!.summary, /\[Tacet\] No project checks were run \(no checks are configured for this project\)\. Conditions met: file notes\.md exists\.$/);

  await fresh();
  adapter.onPrompt = async (session) => report(session, "Nothing to change.");
  await start("A-5", [{ only: ["src/**"] }]);
  await settle();
  assert.equal(reports()[0]!.verification?.status, "passed");
  assert.match(reports()[0]!.summary, /\[Tacet\] No project checks were run \(it changed no files\)\. Conditions met: changed only files matching src\/\*\*\.$/);
});

test("a worker without conditions is reported exactly as before", async () => {
  adapter.onPrompt = async (session) => {
    writeFileSync(join(session.options.cwd, "good.txt"), "ok\n");
    await report(session, "Added good.txt.");
  };
  const started = await gateway.startWorker({ taskId: "A-6", brief: "add the file" });
  await settle();
  assert.match(reports()[0]!.summary, /^Added good\.txt\.\n\n\[Tacet\] Checked on its branch: unit passed \(\d+(\.\d)?s\)\.$/);
  assert.equal(reports()[0]!.verification!.acceptance, undefined);
  assert.equal(gateway.readWorker(started.id).worker.accept, undefined);

  await fresh();
  adapter.onPrompt = async (session) => report(session, "I read the code.");
  await gateway.startWorker({ taskId: "A-7", brief: "look" });
  await settle();
  assert.equal(reports()[0]!.summary, "I read the code.\n\n[Tacet] Not checked: it changed no files.");
});

test("bad conditions start nothing, and the conditions survive the agent card", async () => {
  await assert.rejects(start("A-8", [{ file: "../x" }]), /accept\[0\]\.file must not leave the working directory/);
  await assert.rejects(start("A-8", [{ file: "a", only: ["b"] }]), /exactly one of/);
  assert.equal((await gateway.listWorkers()).length, 0);

  await fresh({ defaultWorkerProfile: undefined, availableProfiles: ["alpha", "beta"], checks: [] });
  const pending = (await start("A-9", [{ file: "docs/plan.md" }])) as unknown as { pending_card: string };
  assert.ok(pending.pending_card);
  await gateway.answerCard(pending.pending_card, { optionId: "use:alpha" });
  await settle();
  assert.deepEqual((await gateway.listWorkers())[0]!.accept, [{ file: "docs/plan.md" }]);
});
