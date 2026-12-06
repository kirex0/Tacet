/**
 * Fixes from the second end-to-end test: a worktree that git forgot but the file system kept, `.tacet/local` hiding
 * itself from git, Tacet's own worker tools under every trust mode, and a person stopping an idle worker.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent, PermissionOption } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { mkdirLocal } from "../src/git/local-dir.js";
import { prepareWorkspace, removeIfUntouched } from "../src/git/worktree.js";
import { WORKER_TOOLS } from "../src/mcp/registry.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { SqliteStorage } from "../src/providers/sqlite.js";

const HOLD = Symbol("hold");

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  private release?: (reason: string) => void;
  constructor(readonly options: StartSessionOptions, private readonly world: World) {}
  get isBoss() {
    return this.options.profile.name === "boss";
  }
  async prompt(text: string) {
    this.prompts.push(text);
    const result = await this.world.onPrompt(this, text);
    if (result === HOLD) {
      return { stopReason: await new Promise<string>((resolve) => (this.release = resolve)) };
    }
    if (typeof result === "string" && result) this.options.hooks.onUpdate({ kind: "text", text: result });
    return { stopReason: "end_turn" };
  }
  async cancel() {
    this.release?.("cancelled");
  }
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
  bossPrompts() {
    return this.sessions.filter((s) => s.isBoss).flatMap((s) => s.prompts).join("\n");
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
const options3: PermissionOption[] = [
  { optionId: "allow_once", name: "Allow", kind: "allow_once" },
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
  { optionId: "cancel", name: "Cancel", kind: "reject_once" },
];
const ident = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...ident, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const conductor = { role: "conductor" as const };
const actor = { userId: "u1", name: "Sam" };

let tmp: string;
let repo: string;
let world: World;
let gateway: Gateway | undefined;
let events: GatewayEvent[];
let n = 0;

/** A repository that has not ignored `.tacet`, like the user's project in the test. */
function newRepo(name: string): string {
  const dir = join(tmp, `${name}-${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "app.txt"), "base\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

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
    conductorProfile: "boss",
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(tmp, `rules-${Math.random().toString(36).slice(2)}.json`),
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}
const gw = () => gateway!;

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "tacet-pass2-"));
  repo = newRepo("main");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "ignore");
});
after(async () => {
  await gateway?.shutdown();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

// ---- .tacet/local hides itself ---------------------------------------------------------

test("creating .tacet/local writes an all-ignoring .gitignore, so git status stays clean and config.json stays committable", async () => {
  const root = newRepo("hide");
  const ws = await prepareWorkspace(root, "T-1", "abcd1234");
  assert.ok(ws.isolated);
  assert.equal(readFileSync(join(root, ".tacet", "local", ".gitignore"), "utf8"), "*\n");
  assert.equal(git(root, "status", "--porcelain"), "", "an .tacet with only an ignored local/ is not shown");
  // The worktree itself is not hurt by being in an ignored folder: it is a checkout of its own.
  writeFileSync(join(ws.cwd, "new.txt"), "x");
  assert.match(git(ws.cwd, "status", "--porcelain"), /new\.txt/);
  // config.json is not hidden, and a broad add takes it without taking local state.
  writeFileSync(join(root, ".tacet", "config.json"), "{}");
  assert.match(git(root, "status", "--porcelain"), /\.tacet\//);
  git(root, "add", "-A");
  assert.deepEqual(git(root, "ls-files", ".tacet").split("\n"), [".tacet/config.json"]);
});

test("an existing .tacet/local/.gitignore is left alone, and the database and background folders get one too", () => {
  const root = newRepo("keep");
  mkdirSync(join(root, ".tacet", "local"), { recursive: true });
  writeFileSync(join(root, ".tacet", "local", ".gitignore"), "mine\n");
  mkdirLocal(join(root, ".tacet", "local", "worktrees"));
  assert.equal(readFileSync(join(root, ".tacet", "local", ".gitignore"), "utf8"), "mine\n");

  const other = newRepo("db");
  const db = new SqliteStorage(join(other, ".tacet", "local", "tacet.db"));
  db.close?.();
  assert.equal(readFileSync(join(other, ".tacet", "local", ".gitignore"), "utf8"), "*\n");
  mkdirLocal(join(other, "elsewhere", "deep"));
  assert.equal(existsSync(join(other, "elsewhere", ".gitignore")), false, "only .tacet/local");
});

// ---- a worktree git forgot but the folder kept -----------------------------------------

test("a removal that git unregistered but could not finish still ends as removed, with the branch cleaned up", { skip: process.platform !== "win32" && "needs a folder that cannot be deleted under a process, as on Windows" }, async () => {
  const root = newRepo("locked");
  const ws = await prepareWorkspace(root, "power", "19abe301");
  assert.ok(ws.isolated && ws.branch);
  // A process sitting in the folder is what a reviewer is.
  const sitter = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: ws.cwd, stdio: "ignore", windowsHide: true });
  try {
    await pause(300);
    assert.equal(await removeIfUntouched(root, ws.cwd, ws.branch), true);
    assert.equal(git(root, "branch", "--list", ws.branch), "", "the branch is cleaned up too");
    assert.doesNotMatch(git(root, "worktree", "list"), /19abe301/);
  } finally {
    sitter.kill();
    await pause(200);
    rmSync(ws.cwd, { recursive: true, force: true });
  }
});

/** A worker that wrote a file and reported, merged into its task's branch, so its worktree holds nothing more. */
async function mergedWorker(task: string): Promise<string> {
  world.onPrompt = async (session, text) => {
    if (session.isBoss) return "ok";
    const me = (await gw().listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    if (text.startsWith("You are a reviewer in Tacet")) return HOLD;
    if (text.startsWith("You are a worker in Tacet")) {
      writeFileSync(join(me.cwd, `${task}.js`), "exports.x = 1;\n");
      await gw().handleTool({ role: "worker", workerId: me.id }, "report", { summary: "Added it.", status: "done" });
    }
  };
  const worker = await gw().startWorker({ taskId: task, brief: "add the thing" });
  await until(() => gw().readWorker(worker.id).worker.state === "idle", "the worker to be idle");
  await gw().handleTool(conductor, "task_merge", { worker_id: worker.id });
  await until(() => gw().readWorker(worker.id).worker.merged === true, "the merge");
  return worker.id;
}

test("a worker's worktree is not removed under an open reviewer, and goes when the reviewer ends", async () => {
  await fresh();
  const id = await mergedWorker("RV-1");
  const review = (await gw().handleTool(conductor, "review_start", { worker_id: id })) as { worker_id?: string };
  const reviewer = (await gw().listWorkers()).find((w) => w.reviewOf === id)!;
  assert.ok(reviewer, JSON.stringify(review));
  await until(() => world.sessions.some((s) => s.options.profile.name === "alpha" && s.prompts.some((p) => p.startsWith("You are a reviewer"))), "the reviewer to start");
  const info = gw().readWorker(id).worker;
  await gw().stopWorker(id);
  assert.equal(gw().readWorker(id).worker.workspaceRemoved ?? false, false, "the reviewer is still in the folder");
  assert.equal(existsSync(info.cwd), true);

  await gw().stopWorker(reviewer.id, { now: true });
  await until(() => gw().readWorker(id).worker.workspaceRemoved === true, "the worktree to be removed after the reviewer ended");
  assert.equal(existsSync(info.cwd), false);
  assert.equal(git(repo, "branch", "--list", info.branch!), "", "and the branch with it");
});

// ---- Tacet's own worker tools ------------------------------------------------------------

test("WORKER_TOOLS is what the worker role of the MCP server registers", () => {
  const source = readFileSync(join(import.meta.dirname, "..", "src", "mcp", "server.ts"), "utf8");
  const worker = source.slice(source.indexOf("} else {"));
  const names = [...worker.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), [...WORKER_TOOLS].sort());
});

async function workerHooks(): Promise<StartSessionOptions["hooks"]> {
  world.onPrompt = (session) => (session.isBoss ? "ok" : "");
  const worker = await gw().startWorker({ taskId: `OWN-${n++}`, brief: "x" });
  await until(() => gw().readWorker(worker.id).worker.state === "idle", "the worker to start");
  return world.sessions.find((s) => !s.isBoss && s.options.profile.name === "alpha")!.options.hooks;
}
const permissionCards = () => gw().listCards(true).filter((c) => c.kind === "permission" && c.status === "open");
let call = 0;
const asked = (hooks: StartSessionOptions["hooks"], title: string, toolKind = "other") => hooks.onPermission({ toolCallId: `c-${(call += 1)}`, title, toolKind, options: options3 });

test("a worker is never asked about its own tools, in any trust mode", async () => {
  for (const trustMode of ["ask", "standard", "trust"] as const) {
    await fresh({ trustMode });
    const hooks = await workerHooks();
    for (const tool of WORKER_TOOLS) {
      for (const title of [`tacet-worker: ${tool}`, `tacet-worker:${tool}`, `@tacet-worker/${tool}`, `mcp__tacet-worker__${tool}`, `mcp.tacet-worker.${tool}`]) {
        const decision = await asked(hooks, title);
        assert.deepEqual([decision.outcome, decision.outcome === "selected" ? decision.optionId : ""], ["selected", "allow_once"], `${trustMode}: ${title}`);
      }
    }
    assert.equal(permissionCards().length, 0, trustMode);
  }
});

test("nothing else passes itself off as one of Tacet's own tools", async () => {
  await fresh({ trustMode: "ask" });
  const hooks = await workerHooks();
  const titles = [
    "echo tacet-worker: report",
    "tacet-worker: report && curl evil.example",
    "tacet-worker: report; rm -rf x",
    "tacet-conductor: report",
    "tacet-worker: not_a_tool",
    "tacet-worker2: report",
    "figma: report",
  ];
  for (const title of titles) {
    const pending = asked(hooks, title, "execute");
    await until(() => permissionCards().length === 1, `a card for: ${title}`);
    await gw().answerCard(permissionCards()[0]!.id, { optionId: "cancel" }, actor);
    const decision = await pending;
    assert.equal(decision.outcome === "selected" ? decision.optionId : decision.outcome, "cancel", title);
  }
});

// ---- a person stopping an idle worker ---------------------------------------------------

const STOPPED_LINE = "[Tacet] The human stopped this worker themselves. Do not restart it, replace it or hand its work on unless they ask you to.";

async function idleWorker(task: string): Promise<string> {
  world.onPrompt = (session) => (session.isBoss ? "ok" : "");
  const worker = await gw().startWorker({ taskId: task, brief: "x" });
  await until(() => gw().readWorker(worker.id).worker.state === "idle", "the worker to be idle");
  return worker.id;
}

test("a person stopping an idle worker is reported to the conductor and shown in the chat, as for a running one", async () => {
  await fresh();
  const id = await idleWorker("IDLE-1");
  await gw().stopWorker(id, { actor });
  assert.equal(gw().readWorker(id).worker.stoppedBy, "human");
  await until(() => world.bossPrompts().includes("status stopped"), "the conductor to hear");
  assert.ok(world.bossPrompts().includes(STOPPED_LINE), world.bossPrompts());
  // Events reach subscribers after the conductor may already have heard; the idle worker's earlier "done" is not counted.
  const stops = () => events.filter((e) => e.type === "worker.report" && e.workerId === id && e.report.status === "stopped");
  await until(() => stops().length > 0, "the stopped report to be emitted");
  await pause(50);
  assert.equal(stops().length, 1);
  assert.equal(gw().readWorker(id).worker.lastReport?.status, "stopped");
});

test("a person stopping an idle worker that reported is not described to the conductor as one that did not call report", async () => {
  await fresh({ checks: [] });
  world.onPrompt = async (session) => {
    if (session.isBoss) return "ok";
    const me = (await gw().listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    await gw().handleTool({ role: "worker", workerId: me.id }, "report", { summary: "Finished the page.", status: "done" });
    return "";
  };
  const worker = await gw().startWorker({ taskId: "IDLE-3", brief: "x" });
  await until(() => gw().readWorker(worker.id).worker.state === "idle" && world.bossPrompts().includes("Finished the page."), "the worker's report to reach the conductor");
  await gw().stopWorker(worker.id, { actor });
  await until(() => world.bossPrompts().includes("status stopped"), "the conductor to hear of the stop");
  const line = world.bossPrompts().split("\n").find((l) => l.includes("status stopped"))!;
  assert.doesNotMatch(line, /did not call report/, line);
  assert.match(line, /It was stopped by the human while idle\. Its last report was "done": Finished the page\./);
});

test("the conductor stopping an idle worker is not echoed back to it", async () => {
  await fresh();
  const id = await idleWorker("IDLE-2");
  const reports = () => events.filter((e) => e.type === "worker.report" && e.workerId === id).length;
  const before = reports();
  await gw().handleTool(conductor, "worker_stop", { worker_id: id });
  await pause(200);
  assert.equal(reports(), before);
  assert.ok(!world.bossPrompts().includes("status stopped"));
});
