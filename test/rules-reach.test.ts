/**
 * How a standing rule reaches a worker through the gateway, and the one send-back for a rule it was pointed at and did not read.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, afterEach, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent, RuleInput, WorkerInfo, WorkerReport } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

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

const UI_RULE: RuleInput = { text: "Follow the UI style.", title: "UI style", doc: "docs/ui.md", when: { paths: ["gui/**"] }, kind: "instruction" };
const SEND_BACK = /you had not read it/;

const repos: string[] = [];
let world: World;
let gateway: Gateway | undefined;
let events: GatewayEvent[];

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 300 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const settle = async () => {
  for (let calm = 0; calm < 4; ) {
    await pause(25);
    calm = gateway!.isQuiet() ? calm + 1 : 0;
  }
};
const reports = (workerId: string): WorkerReport[] => events.flatMap((e) => (e.type === "worker.report" && e.workerId === workerId ? [e.report] : []));
const logs = (workerId: string): string[] => events.flatMap((e) => (e.type === "worker.log" && e.workerId === workerId ? [e.line] : []));
const find = (id: string): WorkerInfo => gateway!.readWorker(id).worker;
const me = async (session: Session): Promise<WorkerInfo> => (await gateway!.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
const write = (cwd: string, path: string, content: string) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};
const report = (workerId: string, summary: string, status = "done") => gateway!.handleTool({ role: "worker", workerId }, "report", { summary, status });

/** A git repository holding `files`, committed. */
function repoWith(files: Record<string, string>): string {
  const repo = mkdtempSync(join(tmpdir(), "tacet-reach-"));
  repos.push(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  git("init", "-b", "main");
  write(repo, ".gitignore", ".tacet/\n");
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  git("add", ".");
  git("commit", "-m", "init");
  return repo;
}

async function fresh(repo: string, rules: RuleInput[], overrides: Partial<GatewayOptions> = {}): Promise<Gateway> {
  await gateway?.shutdown();
  world = new World();
  events = [];
  const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(repo, ".tacet", "rules.json"),
    checks: [],
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
  for (const rule of rules) await gateway.addRule(rule);
  return gateway;
}

afterEach(async () => {
  await gateway?.shutdown();
  gateway = undefined;
});
after(() => {
  for (const repo of repos) rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("a path rule reaches a worker whatever its tags", async () => {
  await fresh(repoWith({ "app.txt": "base\n" }), [{ text: "No inline styles", when: { paths: ["gui/**"] }, kind: "instruction" }]);
  await gateway!.startWorker({ taskId: "R-1", brief: "backend work", tags: ["backend"] });
  await gateway!.startWorker({ taskId: "R-2", brief: "untagged work" });
  await until(() => world.sessions.length === 2 && world.sessions.every((s) => s.prompts.length === 1), "both first turns");
  for (const session of world.sessions) {
    assert.match(session.prompts[0]!, /Standing rules from the human\. Follow them:\n- For files matching `gui\/\*\*`: No inline styles/);
  }
});

test("the brief's rules size is the section the worker was given", async () => {
  await fresh(repoWith({ "app.txt": "base\n" }), [UI_RULE]);
  const started = await gateway!.startWorker({ taskId: "R-3", brief: "do it" });
  await until(() => world.sessions.at(-1)?.prompts.length === 1, "the first turn");
  const section = "Standing rules from the human. Follow them:\n- Before changing files matching `gui/**`, read the rule 'UI style' with rule_read.";
  assert.ok(world.sessions[0]!.prompts[0]!.includes(section));
  assert.equal(find(started.id).measure!.brief!.rules, section.length);
  assert.equal(find(started.id).rulesPointed!.length, 1);
});

test("a worker that changed matching files without reading the rule is sent back once, with the rule", async () => {
  await fresh(repoWith({ "docs/ui.md": "Use the design tokens.\n" }), [UI_RULE]);
  world.onPrompt = async (session) => {
    const worker = await me(session);
    write(worker.cwd, "gui/a.ts", `export const n = ${session.prompts.length};\n`);
    await report(worker.id, `Done, round ${session.prompts.length}.`);
  };
  const started = await gateway!.startWorker({ taskId: "R-4", brief: "build the screen" });
  await until(() => reports(started.id).length === 1, "the second report to be delivered");
  await settle();
  const session = world.sessions[0]!;
  assert.match(session.prompts[1]!, SEND_BACK);
  assert.match(session.prompts[1]!, /UI style/);
  assert.match(session.prompts[1]!, /Follow the UI style\./);
  assert.match(session.prompts[1]!, /Use the design tokens\./, "the file's content is given");
  // It reported done again without reading: the report is delivered, and it is not sent back a second time.
  assert.equal(session.prompts.length, 2);
  assert.equal(reports(started.id)[0]!.summary, "Done, round 2.");
  const info = find(started.id);
  assert.equal(info.measure!.sentBack!.rule, 1);
  assert.equal(info.ruleSentBack, true);
  assert.deepEqual(logs(started.id).filter((l) => l.includes("did not read")), ["tacet: changed files match a rule the worker did not read (UI style); sent back once"]);
});

test("a rule whose file cannot be read is sent with its name and text", async () => {
  await fresh(repoWith({ "app.txt": "base\n" }), [{ ...UI_RULE, doc: "docs/missing.md" }]);
  world.onPrompt = async (session) => {
    const worker = await me(session);
    write(worker.cwd, "gui/a.ts", "x\n");
    await report(worker.id, "Done.");
  };
  const started = await gateway!.startWorker({ taskId: "R-5", brief: "build the screen" });
  await until(() => reports(started.id).length === 1, "the report to be delivered");
  const fix = world.sessions[0]!.prompts[1]!;
  assert.match(fix, /Rule 'UI style' \(for files matching `gui\/\*\*`\):\nFollow the UI style\.$/);
});

test("a worker whose changes do not touch the rule's paths is not sent back", async () => {
  await fresh(repoWith({ "docs/ui.md": "Use the design tokens.\n" }), [UI_RULE]);
  world.onPrompt = async (session) => {
    const worker = await me(session);
    write(worker.cwd, "src/a.ts", "x\n");
    await report(worker.id, "Done.");
  };
  const started = await gateway!.startWorker({ taskId: "R-6", brief: "backend" });
  await until(() => reports(started.id).length === 1, "the report to be delivered");
  await settle();
  assert.equal(world.sessions[0]!.prompts.length, 1);
  assert.equal(reports(started.id)[0]!.summary, "Done.");
  assert.equal(find(started.id).measure!.sentBack, undefined);
});

test("a worker that read the rule is not sent back", async () => {
  await fresh(repoWith({ "docs/ui.md": "Use the design tokens.\n" }), [UI_RULE]);
  world.onPrompt = async (session) => {
    const worker = await me(session);
    const read = (await gateway!.handleTool({ role: "worker", workerId: worker.id }, "rule_read", { rule: "UI style" })) as { text: string };
    assert.equal(read.text, "Follow the UI style.");
    write(worker.cwd, "gui/a.ts", "x\n");
    await report(worker.id, "Done after reading.");
  };
  const started = await gateway!.startWorker({ taskId: "R-7", brief: "build the screen" });
  await until(() => reports(started.id).length === 1, "the report to be delivered");
  await settle();
  assert.equal(world.sessions[0]!.prompts.length, 1);
  assert.equal(reports(started.id)[0]!.summary, "Done after reading.");
  assert.equal(find(started.id).ruleSentBack, undefined);
});

test("a rule treated as loaded is never a reason to send back", async () => {
  const repo = repoWith({ ".kiro/steering/ui.md": "Use the design tokens.\n" });
  await fresh(repo, [{ ...UI_RULE, doc: ".kiro/steering/ui.md" }], {
    profiles: [{ name: "alpha", agent: "alpha", command: "x", loads: [".kiro/steering/**"] }],
  });
  world.onPrompt = async (session) => {
    const worker = await me(session);
    write(worker.cwd, "gui/a.ts", "x\n");
    await report(worker.id, "Done.");
  };
  const started = await gateway!.startWorker({ taskId: "R-8", brief: "build the screen" });
  await until(() => reports(started.id).length === 1, "the report to be delivered");
  await settle();
  const session = world.sessions[0]!;
  assert.match(session.prompts[0]!, /- Your agent normally loads `\.kiro\/steering\/ui\.md` by itself\. If you do not already have it, read the rule 'UI style' with rule_read\./);
  assert.equal(session.prompts.length, 1);
  assert.equal(find(started.id).rulesPointed, undefined);
  assert.equal(find(started.id).ruleSentBack, undefined);
});

test("a worker that shares the main checkout is not sent back and does not loop", async () => {
  const repo = repoWith({ "docs/ui.md": "Use the design tokens.\n" });
  await fresh(repo, [UI_RULE]);
  world.onPrompt = async (session) => {
    const worker = await me(session);
    write(worker.cwd, "gui/a.ts", "x\n");
    await report(worker.id, "Done in the main checkout.");
  };
  const started = await gateway!.startWorker({ taskId: "R-9", brief: "build the screen", cwd: repo });
  await until(() => reports(started.id).length === 1, "the report to be delivered");
  await settle();
  assert.equal(find(started.id).branch, undefined);
  assert.equal(world.sessions[0]!.prompts.length, 1);
  assert.equal(reports(started.id).length, 1);
  assert.equal(reports(started.id)[0]!.summary, "Done in the main checkout.");
  assert.equal(find(started.id).ruleSentBack, undefined);
});

test("a report on work that changed a rule's file says so", async () => {
  await fresh(repoWith({ "docs/ui.md": "Use the design tokens.\n" }), [{ ...UI_RULE, when: {} }]);
  world.onPrompt = async (session) => {
    const worker = await me(session);
    write(worker.cwd, "docs/ui.md", "Use the new tokens.\n");
    await report(worker.id, "Updated the style guide.");
  };
  const started = await gateway!.startWorker({ taskId: "R-10", brief: "update the guide" });
  await until(() => reports(started.id).length === 1, "the report to be delivered");
  const [delivered] = reports(started.id);
  assert.equal(
    delivered!.summary,
    "Updated the style guide.\n\n[Tacet] This worker changed `docs/ui.md`, the file behind the rule 'UI style'. The change applies to later workers once it is merged.",
  );
  assert.equal(world.sessions[0]!.prompts.length, 1, "a rule with no paths sends nobody back");
});

test("the note about a rule's file follows the checks' own note", async () => {
  await fresh(repoWith({ "docs/ui.md": "Use the design tokens.\n" }), [{ ...UI_RULE, when: {} }], { checks: [{ name: "unit", command: `node -e "process.exit(0)"` }] });
  world.onPrompt = async (session) => {
    const worker = await me(session);
    write(worker.cwd, "docs/ui.md", "Use the new tokens.\n");
    await report(worker.id, "Updated the style guide.");
  };
  const started = await gateway!.startWorker({ taskId: "R-11", brief: "update the guide" });
  await until(() => reports(started.id).length === 1, "the report to be delivered");
  assert.match(
    reports(started.id)[0]!.summary,
    /^Updated the style guide\.\n\n\[Tacet\] Checked on its branch: unit passed \([\d.]+s\)\.\n\n\[Tacet\] This worker changed `docs\/ui\.md`, the file behind the rule 'UI style'\./,
  );
});

test("a handed-over worker may be sent back once of its own", async () => {
  await fresh(repoWith({ "docs/ui.md": "Use the design tokens.\n" }), [UI_RULE]);
  world.onPrompt = async (session) => {
    const worker = await me(session);
    if (session === world.sessions[0] && session.prompts.length === 2) {
      // The first agent gives up after it is sent back.
      await report(worker.id, "Cannot go on.", "blocked");
      return;
    }
    write(worker.cwd, `gui/${worker.id}-${session.prompts.length}.ts`, "x\n");
    await report(worker.id, `Done, round ${session.prompts.length}.`);
  };
  const first = await gateway!.startWorker({ taskId: "R-12", brief: "build the screen" });
  await until(() => reports(first.id).length === 1, "the first worker's blocked report");
  await settle();
  assert.match(world.sessions[0]!.prompts[1]!, SEND_BACK);
  assert.equal(find(first.id).measure!.sentBack!.rule, 1);
  await gateway!.stopWorker(first.id);

  const next = await gateway!.handoffWorker(first.id, { profile: "alpha" });
  assert.equal(next.cwd, first.cwd, "it works in the same worktree");
  assert.equal(next.rulesPointed!.length, 1);
  await until(() => reports(next.id).length === 1, "the new worker's report");
  await settle();
  const session = world.sessions[1]!;
  assert.match(session.prompts[1]!, SEND_BACK);
  assert.equal(session.prompts.length, 2);
  assert.equal(reports(next.id)[0]!.summary, "Done, round 2.");
  assert.equal(find(next.id).measure!.sentBack!.rule, 1);
});

test("a commands rule reaches a worker whose command came from its profile's entry", async () => {
  await fresh(repoWith({ "app.txt": "base\n" }), [{ text: "Run the whole workflow.", when: { commands: ["sdlc"] }, kind: "instruction" }], {
    profiles: [{ name: "alpha", agent: "alpha", command: "x", entry: "/sdlc" }],
  });
  const started = await gateway!.startWorker({ taskId: "R-13", brief: "do the work" });
  await until(() => world.sessions.at(-1)?.prompts.length === 1, "the first turn");
  assert.equal(find(started.id).command, "/sdlc");
  assert.match(world.sessions[0]!.prompts[0]!, /Standing rules from the human\. Follow them:\n- Run the whole workflow\./);
});

/** Storage that stops the gateway once, just after a worker's final check result is stored. */
class StopAfterChecks extends MemoryStorage {
  stopOnce?: () => void;
  override async put(collection: string, id: string, value: unknown): Promise<void> {
    const stored = super.put(collection, id, value);
    const status = (value as { info?: WorkerInfo }).info?.verification?.status;
    if (this.stopOnce && status === "passed") {
      const stop = this.stopOnce;
      this.stopOnce = undefined;
      // After the gateway has gone on to its next await, as when it is stopped while reading the changed files.
      queueMicrotask(stop);
    }
    return stored;
  }
}

test("a done report held for the rules when the gateway stops is delivered once after a restart", async () => {
  const repo = repoWith({ "docs/ui.md": "Use the design tokens.\n" });
  const storage = new MemoryStorage();
  await fresh(repo, [{ ...UI_RULE, when: {} }], { storage });
  world.onPrompt = async (session) => write((await me(session)).cwd, "src/a.ts", "x\n");
  const started = await gateway!.startWorker({ taskId: "R-14", brief: "do it" });
  await until(() => find(started.id).turns === 1 && find(started.id).state === "idle", "the first turn to end");
  await report(started.id, "Done before the stop.");
  assert.deepEqual(find(started.id).reportHeld, { checks: false });
  await gateway!.shutdown();
  gateway = undefined;
  assert.equal(reports(started.id).length, 0, "nothing was delivered before the stop");

  await fresh(repo, [], { storage });
  await until(() => reports(started.id).length === 1, "the held report after the restart");
  await settle();
  assert.equal(reports(started.id).length, 1);
  assert.equal(reports(started.id)[0]!.summary, "Done before the stop.");
  assert.equal(find(started.id).reportHeld, undefined);
  assert.equal(find(started.id).lastReport!.summary, "Done before the stop.");
});

test("a report whose checks were stored when the gateway stopped is delivered once after a restart", async () => {
  const repo = repoWith({ "docs/ui.md": "Use the design tokens.\n" });
  const storage = new StopAfterChecks();
  const checks = [{ name: "unit", command: `node -e "process.exit(0)"` }];
  await fresh(repo, [{ ...UI_RULE, when: {} }], { storage, checks });
  world.onPrompt = async (session) => write((await me(session)).cwd, "src/a.ts", "x\n");
  const started = await gateway!.startWorker({ taskId: "R-15", brief: "do it" });
  await until(() => find(started.id).turns === 1 && find(started.id).state === "idle", "the first turn to end");
  let stopped: Promise<void> | undefined;
  const first = gateway!;
  storage.stopOnce = () => (stopped = first.shutdown());
  await report(started.id, "Done before the stop.");
  await until(() => stopped !== undefined, "the stop after the checks");
  await stopped;
  gateway = undefined;
  assert.equal(reports(started.id).length, 0, "nothing was delivered before the stop");

  await fresh(repo, [], { storage, checks });
  await until(() => reports(started.id).length === 1, "the held report after the restart");
  await settle();
  assert.equal(reports(started.id).length, 1);
  assert.match(reports(started.id)[0]!.summary, /^Done before the stop\.\n\n\[Tacet\] Checked on its branch: unit passed/);
  assert.equal(find(started.id).reportHeld, undefined);
});

test("two done reports at once send a worker back only once", async () => {
  await fresh(repoWith({ "docs/ui.md": "Use the design tokens.\n" }), [UI_RULE]);
  world.onPrompt = async (session) => {
    if (session.prompts.length === 1) write((await me(session)).cwd, "gui/a.ts", "x\n");
  };
  const started = await gateway!.startWorker({ taskId: "R-16", brief: "build the screen" });
  await until(() => find(started.id).turns === 1 && find(started.id).state === "idle", "the first turn to end");
  await Promise.all([report(started.id, "Done, first."), report(started.id, "Done, second.")]);
  await settle();
  const session = world.sessions[0]!;
  assert.equal(session.prompts.filter((p) => SEND_BACK.test(p)).length, 1);
  assert.equal(find(started.id).measure!.sentBack!.rule, 1);
});

test("of two done reports at once, neither is delivered once the worker is sent back for a rule; the report after it is", async () => {
  await fresh(repoWith({ "docs/ui.md": "Use the design tokens.\n" }), [UI_RULE]);
  world.onPrompt = async (session) => {
    const worker = await me(session);
    if (session.prompts.length > 1) return void (await report(worker.id, "Done, brought into line."));
    write(worker.cwd, "gui/a.ts", "x\n");
    // Two reports in one turn, both held at once.
    await Promise.all([report(worker.id, "Done, first."), report(worker.id, "Done, second.")]);
  };
  const started = await gateway!.startWorker({ taskId: "R-16b", brief: "build the screen" });
  await until(() => reports(started.id).length > 0 && find(started.id).turns === 2, "the fix turn's report");
  await settle();
  assert.equal(world.sessions[0]!.prompts.filter((p) => SEND_BACK.test(p)).length, 1);
  assert.deepEqual(reports(started.id).map((r) => r.summary), ["Done, brought into line."], "only the report made after the send-back reaches the conductor");
  assert.equal(find(started.id).reportHeld, undefined);
});

test("of two done reports at once, neither is delivered once the worker is sent back for failing checks; the report after it is", async () => {
  const check = { name: "unit", command: `node -e "process.exit(require('fs').existsSync('fixed.txt') ? 0 : 1)"` };
  await fresh(repoWith({ "app.txt": "base\n" }), [], { checks: [check] });
  world.onPrompt = async (session) => {
    const worker = await me(session);
    if (session.prompts.length > 1) {
      write(worker.cwd, "fixed.txt", "x\n");
      return void (await report(worker.id, "Done, fixed."));
    }
    write(worker.cwd, "src/a.ts", "x\n");
    // Two reports in one turn, both held at once.
    await Promise.all([report(worker.id, "Done, first."), report(worker.id, "Done, second.")]);
  };
  const started = await gateway!.startWorker({ taskId: "R-16c", brief: "build it" });
  await until(() => reports(started.id).length > 0 && find(started.id).turns === 2, "the fix turn's report");
  await settle();
  assert.equal(find(started.id).measure!.sentBack!.checks, 1, "sent back once");
  assert.deepEqual(reports(started.id).map((r) => r.summary.split("\n")[0]), ["Done, fixed."], "only the report made after the send-back reaches the conductor");
  assert.equal(reports(started.id)[0]!.verification?.status, "passed");
});
