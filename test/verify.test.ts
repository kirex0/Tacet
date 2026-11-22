/**
 * "Done" is a worker's claim. The gateway runs the project's checks on its branch before anyone is told.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { detectChecks, runCheck } from "../src/checks.js";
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
  { name: "boss", agent: "boss", command: "x" },
];
/** Passes only when the branch contains good.txt, and says why when it does not. */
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
  repo = mkdtempSync(join(tmpdir(), "tacet-verify-"));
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

test("a done report is delivered only after the checks pass, and says so in the gateway's own words", async () => {
  await fresh({ conductorProfile: "boss" });
  adapter.onPrompt = async (session) => {
    if (session.options.profile.name === "boss") return "ok";
    writeFileSync(join(session.options.cwd, "good.txt"), "ok\n");
    await report(session, "Added good.txt.");
  };
  const started = await gateway.startWorker({ taskId: "V-1", brief: "add the file" });
  await settle();

  const all = reports();
  assert.equal(all.length, 1);
  assert.deepEqual([all[0]!.status, all[0]!.verification?.status], ["done", "passed"]);
  assert.match(all[0]!.summary, /^Added good\.txt\.\n\n\[Tacet\] Checked on its branch: unit passed \(\d+(\.\d)?s\)\.$/);
  assert.deepEqual(all[0]!.verification!.checks.map((c) => [c.name, c.passed, c.exitCode]), [["unit", true, 0]]);
  assert.equal(gateway.readWorker(started.id).worker.verification?.status, "passed");
  assert.deepEqual(events.flatMap((e) => (e.type === "worker.checks" ? [e.verification.status] : [])), ["running", "passed"]);
  const boss = adapter.sessions.find((s) => s.options.profile.name === "boss")!;
  assert.match(boss.prompts.join("\n"), /\[Tacet\] Checked on its branch: unit passed/);
});

test("failing checks go back to the worker first; nobody is told it is done until they pass", async () => {
  await fresh({ conductorProfile: "boss" });
  adapter.onPrompt = async (session, text) => {
    if (session.options.profile.name === "boss") return "ok";
    if (text.includes("Task V-2")) {
      writeFileSync(join(session.options.cwd, "wrong.txt"), "oops\n");
      await report(session, "All done and tested.");
    } else {
      writeFileSync(join(session.options.cwd, "good.txt"), "ok\n");
      await report(session, "Fixed: added the missing file.");
    }
  };
  await gateway.startWorker({ taskId: "V-2", brief: "add the file" });
  await settle();

  const worker = adapter.workers()[0]!;
  assert.equal(worker.prompts.length, 2);
  assert.match(worker.prompts[1]!, /^Tacet ran the project's checks on your branch and they do not pass, so this is not done yet\./);
  assert.match(worker.prompts[1]!, /unit: `node -e .*` failed with exit code 3\. The end of its output:\nFAIL: expected good\.txt to exist/);
  assert.match(worker.prompts[1]!, /Do not weaken, skip or delete a check/);

  const all = reports();
  assert.equal(all.length, 1, "the false 'done' was never delivered");
  assert.match(all[0]!.summary, /^Fixed: added the missing file\.\n\n\[Tacet\] Checked on its branch: unit passed/);
  const boss = adapter.sessions.find((s) => s.options.profile.name === "boss")!;
  assert.doesNotMatch(boss.prompts.join("\n"), /All done and tested/);
});

test("work that still fails after the fix round is reported as not done, with the failing output first", async () => {
  adapter.onPrompt = async (session) => {
    writeFileSync(join(session.options.cwd, "wrong.txt"), `attempt ${session.prompts.length}\n`);
    await report(session, "Everything works.");
  };
  const started = await gateway.startWorker({ taskId: "V-3", brief: "add the file" });
  await settle();

  assert.equal(adapter.workers()[0]!.prompts.length, 2, "one fix round, not an endless loop");
  const [only] = reports();
  assert.deepEqual([only!.status, only!.verification?.status], ["blocked", "failed"]);
  assert.match(only!.summary, /^\[Tacet\] The worker reported this as done, but the project's checks fail on its branch, and still fail after it was asked to fix them once: unit \(exit 3\)\./);
  assert.match(only!.summary, /FAIL: expected good\.txt to exist/);
  assert.match(only!.summary, /The worker's own report:\nEverything works\.$/);

  await assert.rejects(gateway.handleTool(conductor, "task_merge", { worker_id: started.id }), /fails the project's checks \(unit\), so it is not merged/);
});

test("a fix made later can be confirmed with checks_run, and then the work can be merged", async () => {
  await fresh({ maxFixRounds: 0 });
  adapter.onPrompt = async (session) => {
    writeFileSync(join(session.options.cwd, "wrong.txt"), "x\n");
    await report(session, "Done.");
  };
  const started = await gateway.startWorker({ taskId: "V-4", brief: "add the file" });
  await settle();
  assert.equal(reports()[0]!.status, "blocked");
  assert.equal(adapter.workers()[0]!.prompts.length, 1, "no fix round when maxFixRounds is 0");

  writeFileSync(join(gateway.readWorker(started.id).worker.cwd, "good.txt"), "ok\n");
  const rerun = (await gateway.handleTool(conductor, "checks_run", { worker_id: started.id })) as { status: string; checks: Array<{ name: string; passed: boolean }> };
  assert.deepEqual([rerun.status, rerun.checks.map((c) => [c.name, c.passed])], ["passed", [["unit", true]]]);
  const merged = (await gateway.handleTool(conductor, "task_merge", { worker_id: started.id })) as { merged: boolean };
  assert.equal(merged.merged, true);
});

test("a worker that changed nothing is not checked, and the report says it was not", async () => {
  adapter.onPrompt = async (session) => report(session, "I read the code. No change was needed.");
  await gateway.startWorker({ taskId: "V-5", brief: "look" });
  await settle();
  const [only] = reports();
  assert.deepEqual([only!.status, only!.verification?.status], ["done", "skipped"]);
  assert.match(only!.summary, /\[Tacet\] Not checked: it changed no files\.$/);
  assert.equal(events.filter((e) => e.type === "worker.checks" && e.verification.status === "running").length, 0);
});

test("a worker that never calls report is checked too, and only done reports are", async () => {
  adapter.onPrompt = (session, text) => {
    if (text.includes("Task V-6")) {
      writeFileSync(join(session.options.cwd, "good.txt"), "ok\n");
      return "I added the file.";
    }
  };
  await gateway.startWorker({ taskId: "V-6", brief: "add the file" });
  await settle();
  assert.deepEqual([reports()[0]!.structured, reports()[0]!.verification?.status], [false, "passed"]);

  await fresh();
  adapter.onPrompt = async (session) => {
    writeFileSync(join(session.options.cwd, "wrong.txt"), "x\n");
    await report(session, "I cannot continue without credentials.", "blocked");
  };
  await gateway.startWorker({ taskId: "V-7", brief: "deploy" });
  await settle();
  assert.deepEqual([reports()[0]!.status, reports()[0]!.verification], ["blocked", undefined]);
});

test("without configured checks, reports are delivered as before", async () => {
  await fresh({ checks: [] });
  adapter.onPrompt = async (session) => {
    writeFileSync(join(session.options.cwd, "wrong.txt"), "x\n");
    await report(session, "Done.");
  };
  await gateway.startWorker({ taskId: "V-8", brief: "anything" });
  await settle();
  assert.deepEqual([reports()[0]!.summary, reports()[0]!.verification], ["Done.", undefined]);
});

test("a check reports its real exit code and the end of its output, and is cut off when it runs too long", async () => {
  const failing = await runCheck({ name: "t", command: `node -e "console.log('line one');console.error('boom');process.exit(7)"` }, repo, 10_000);
  assert.deepEqual([failing.passed, failing.exitCode, failing.timedOut], [false, 7, undefined]);
  assert.match(failing.output, /line one\s+boom/);

  const slow = await runCheck({ name: "slow", command: `node -e "setTimeout(()=>{},60000)"` }, repo, 300);
  assert.deepEqual([slow.passed, slow.timedOut], [false, true]);
  assert.ok(slow.seconds < 10);

  const missing = await runCheck({ name: "missing", command: "tacet-no-such-command-xyz" }, repo, 10_000);
  assert.equal(missing.passed, false);
});

test("checks are detected from package.json scripts when the project lists none", () => {
  const dir = mkdtempSync(join(tmpdir(), "tacet-detect-"));
  try {
    assert.deepEqual(detectChecks(dir), []);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest run", typecheck: "tsc --noEmit", build: "vite build" } }));
    assert.deepEqual(detectChecks(dir), [{ name: "typecheck", command: "npm run typecheck" }, { name: "test", command: "npm test" }]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
    assert.deepEqual(detectChecks(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
