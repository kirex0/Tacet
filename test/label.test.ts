/** Workers are told apart by a short label: the conductor's, or one worked out from what they were started for. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { composeTurn } from "../src/conductor/briefs.js";
import { deriveLabel, normalizeLabel } from "../src/core/label.js";
import type { AgentProfile, WorkerInfo } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { SqliteStorage } from "../src/providers/sqlite.js";
import { MemoryStorage } from "../src/providers/storage.js";

test("a label is trimmed, collapsed, cut at a word boundary at 40 characters, and absent when empty", () => {
  assert.equal(normalizeLabel("  Notes \n  page  "), "Notes page");
  assert.equal(normalizeLabel("   "), undefined);
  assert.equal(normalizeLabel(undefined), undefined);
  const cut = normalizeLabel("Build the notes page with a search box and tags")!;
  assert.equal(cut, "Build the notes page with a search box");
  assert.ok(cut.length <= 40);
  assert.equal(normalizeLabel("a".repeat(40)), "a".repeat(40));
  assert.equal(normalizeLabel("a".repeat(60)), "a".repeat(40), "one long word is cut where it stands");
  assert.equal(normalizeLabel(`${"a".repeat(39)} b c`), "a".repeat(39), "a word that crosses the limit is dropped whole");
  assert.equal(normalizeLabel(`${"a".repeat(30)} bbbbbbbbb c`), `${"a".repeat(30)} bbbbbbbbb`, "a word ending exactly at 40 stays");
});

test("a reviewer is labelled from the worker it reviews, by label or else by id", () => {
  assert.equal(deriveLabel({ brief: "ignored", reviewOf: { id: "ab12", label: "Notes API" } }), "Review of Notes API");
  assert.equal(deriveLabel({ reviewOf: { id: "ab12" } }), "Review of ab12");
  assert.ok(deriveLabel({ reviewOf: { id: "ab12", label: "x ".repeat(30) } })!.length <= 40);
});

test("a worker on a workflow command is labelled by the command's name", () => {
  assert.equal(deriveLabel({ command: "/review", brief: "look at the diff" }), "review");
  assert.equal(deriveLabel({ command: "spec-mode" }), "spec-mode");
});

test("any other worker is labelled by the first words of its brief", () => {
  assert.equal(deriveLabel({ brief: "Add a discount function" }), "Add a discount function");
  assert.equal(deriveLabel({ brief: "Please add a discount function." }), "add a discount function");
  assert.equal(deriveLabel({ brief: "You are to write the API for notes" }), "write the API for notes");
  assert.equal(deriveLabel({ brief: "Your task is to build the page" }), "build the page");
  assert.equal(deriveLabel({ brief: "Task: Build the page" }), "Build the page");
  assert.equal(deriveLabel({ brief: "Please, your task is to fix the login" }), "fix the login");
  assert.equal(deriveLabel({ brief: "Pleased to meet you" }), "Pleased to meet you", "only a whole word is filler");
  assert.equal(deriveLabel({ brief: "Build the notes page. Then add tests and wire it up." }), "Build the notes page", "the first sentence");
  assert.equal(deriveLabel({ brief: "Fix the bug:\nthe title is empty" }), "Fix the bug");
  assert.equal(deriveLabel({ brief: "Build the notes page with a search box and tags" }), "Build the notes page with a search box");
  assert.equal(deriveLabel({ brief: "Check version 1.2 of the API" }), "Check version 1.2 of the API", "a dot inside a number ends nothing");
  assert.equal(deriveLabel({ brief: "Add tests -" }), "Add tests");
  assert.equal(deriveLabel({ brief: "Wire up the form, then more words follow in this brief" }), "Wire up the form, then more words follow");
});

test("an empty or missing brief gives no label", () => {
  assert.equal(deriveLabel({}), undefined);
  assert.equal(deriveLabel({ brief: "" }), undefined);
  assert.equal(deriveLabel({ brief: "   \n " }), undefined);
  assert.equal(deriveLabel({ brief: "Please" }), undefined);
  assert.equal(deriveLabel({ brief: "..." }), undefined);
});

test("the conductor's report and question headers carry the label, and omit it when there is none", () => {
  const w = (extra: Partial<WorkerInfo>): WorkerInfo => ({ id: "ab12", taskId: "T", profile: "p", agent: "kiro", cwd: "/", isolated: false, state: "idle", turns: 1, tags: [], startedAt: "t", ...extra });
  const report = { status: "done" as const, summary: "ok", structured: true, at: "t" };
  assert.match(composeTurn([{ from: "worker", worker: w({ label: "Notes API" }), report }], false), /\[worker ab12 "Notes API", task T, kiro, status done\]/);
  assert.match(composeTurn([{ from: "worker", worker: w({}), report }], false), /\[worker ab12, task T, kiro, status done\]/);
  assert.match(composeTurn([{ from: "question", worker: w({ label: "Notes API" }), questionId: "q1", text: "?", category: "other", options: [] }], false), /from worker ab12 "Notes API", task T/);
});

// ---- through the gateway ------------------------------------------------------

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: true, needsLogin: false };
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

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "beta", agent: "beta", command: "x" },
];
let repo: string;
let world: World;
let gateway: Gateway;
const conductor = { role: "conductor" as const };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async (g: Gateway = gateway) => {
  for (let calm = 0; calm < 3; ) {
    await pause(20);
    calm = g.isQuiet() ? calm + 1 : 0;
  }
};
type Started = { worker_id: string; label: string | null };
const start = (args: Record<string, unknown>) => gateway.handleTool(conductor, "worker_start", args) as Promise<Started>;
const infoOf = async (id: string) => (await gateway.listWorkers()).find((w) => w.id === id)!;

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
    availableProfiles: ["alpha", "beta"],
    rulesFile: join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`),
    ...overrides,
  });
  await gateway.listen();
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-label-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
after(async () => {
  await gateway?.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("worker_start stores the conductor's label, tidied, and derives one from the brief when it gives none", async () => {
  await fresh();
  const given = await start({ task: "L-1", brief: "Build the API", label: "  Notes   API " });
  assert.equal(given.label, "Notes API");
  assert.equal((await infoOf(given.worker_id)).label, "Notes API");
  const derived = await start({ task: "L-1", brief: "Please build the notes page. It has a form." });
  assert.equal(derived.label, "build the notes page");
  const blank = await start({ task: "L-1", brief: "Build more", label: "   " });
  assert.equal(blank.label, "Build more", "a blank label counts as none");
  const none = await start({ task: "L-1", brief: "Please" });
  assert.equal(none.label, null);
  assert.equal("label" in (await infoOf(none.worker_id)), false);
  const listed = (await gateway.handleTool(conductor, "worker_list", {})) as { workers: Array<{ worker_id: string; label: string | null }> };
  assert.equal(listed.workers.find((w) => w.worker_id === given.worker_id)!.label, "Notes API");
  assert.equal(listed.workers.find((w) => w.worker_id === none.worker_id)!.label, null);
  await settle();
});

test("a reviewer is labelled from the worker it reviews", async () => {
  await fresh();
  world.onPrompt = async (session, text) => {
    const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    if (text.startsWith("You are a worker in Tacet")) {
      writeFileSync(join(me.cwd, "x.js"), "1\n");
      await gateway.handleTool({ role: "worker", workerId: me.id }, "report", { summary: "Done.", status: "done" });
    }
  };
  const worker = await start({ task: "L-3", brief: "Build the API", label: "Notes API" });
  for (let i = 0; i < 200 && (await infoOf(worker.worker_id)).state !== "idle"; i++) await pause(25);
  await settle();
  const review = (await gateway.handleTool(conductor, "review_start", { worker_id: worker.worker_id })) as { reviewer_id: string; label: string | null };
  assert.equal(review.label, "Review of Notes API");
  assert.equal((await infoOf(review.reviewer_id)).label, "Review of Notes API");
  await settle();
});

test("a worker that takes over another's work keeps its label", async () => {
  await fresh();
  const first = await start({ task: "L-4", brief: "Build the API", label: "Notes API" });
  await settle();
  await gateway.stopWorker(first.worker_id);
  const next = (await gateway.handleTool(conductor, "worker_handoff", { worker_id: first.worker_id, profile: "beta" })) as { worker_id: string; label: string | null };
  assert.equal(next.label, "Notes API");
  assert.equal((await infoOf(next.worker_id)).label, "Notes API");
  assert.equal((await infoOf(next.worker_id)).continues, first.worker_id);
  await settle();
  // A worker with no label of its own is handed over with the one its brief gives.
  const plain = await start({ task: "L-5", brief: "Add the search box" });
  await settle();
  await gateway.stopWorker(plain.worker_id);
  const again = (await gateway.handleTool(conductor, "worker_handoff", { worker_id: plain.worker_id, profile: "beta" })) as { label: string | null };
  assert.equal(again.label, "Add the search box");
  await settle();
});

test("a label survives a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tacet-label-db-"));
  const open = () =>
    new Gateway({
      auth: new LocalTokenAuth(),
      storage: new SqliteStorage(join(dir, "g.db")),
      runner: new LocalProcessRunner(),
      adapter: new World(),
      profiles,
      projectRoot: dir,
      defaultWorkerProfile: "alpha",
      availableProfiles: ["alpha"],
      rulesFile: join(dir, "rules.json"),
    });
  let g = open();
  try {
    await g.listen();
    const a = await g.startWorker({ taskId: "L-6", brief: "Build the API", label: "Notes API" });
    const b = await g.startWorker({ taskId: "L-6", brief: "Please write the page tests." });
    const c = await g.startWorker({ taskId: "L-6", brief: "Please" });
    await settle(g);
    await g.shutdown();
    g = open();
    await g.listen();
    const after = await g.listWorkers();
    assert.deepEqual(
      [a, b, c].map((w) => after.find((x) => x.id === w.id)!.label),
      ["Notes API", "write the page tests", undefined],
    );
  } finally {
    await g.shutdown();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
