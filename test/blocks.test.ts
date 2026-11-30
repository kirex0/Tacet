/**
 * Chat block checks: validation of each block type, ordering under the conductor's reply,
 * the per-turn limit, git-backed change summaries, replay after a restart, and the terminal rendering.
 * A fake adapter stands in for real agents so each turn can be driven step by step.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, ChatBlock, GatewayEvent, WorkerInfo } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { SqliteStorage } from "../src/providers/sqlite.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { blockLines } from "../src/tui/blocks.js";

class FakeSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  constructor(readonly options: StartSessionOptions, private readonly adapter: FakeAdapter) {}
  async prompt(text: string) {
    const isConductor = this.options.profile.name === "boss";
    const stopReason = (isConductor ? await this.adapter.onConductorTurn?.(text) : undefined) ?? "end_turn";
    this.options.hooks.onUpdate({ kind: "text", text: "reply" });
    return { stopReason };
  }
  async cancel() {}
  async close() {}
}

class FakeAdapter implements AgentAdapter {
  /** What the conductor does during its turn. May return a stop reason; throwing fails the turn. */
  onConductorTurn?: (text: string) => Promise<string | void>;
  async start(options: StartSessionOptions) {
    return new FakeSession(options, this);
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];

let repo: string;
let adapter: FakeAdapter;
let gateway: Gateway;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", message);
};
const settle = async (target: Gateway = gateway) => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = target.isQuiet() ? calm + 1 : 0;
  }
};
const options = (overrides: Partial<GatewayOptions> = {}): GatewayOptions => ({
  auth: new LocalTokenAuth(),
  storage: new MemoryStorage(),
  runner: new LocalProcessRunner(),
  adapter,
  profiles,
  projectRoot: repo,
  defaultWorkerProfile: "alpha",
  availableProfiles: ["alpha"],
  rulesFile: join(repo, ".tacet", "local", "rules.json"),
  ...overrides,
});

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  adapter = new FakeAdapter();
  events = [];
  gateway = new Gateway(options(overrides));
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

const block = (type: string, data: unknown) => gateway.handleTool(conductor, "chat_block", { type, data }) as Promise<{ shown: true; block_id: string }>;
const blocks = (list: GatewayEvent[] = events): ChatBlock[] => list.flatMap((event) => (event.type === "chat.block" ? [event.block] : []));
const startWorker = async (task: string, extra: { cwd?: string } = {}): Promise<WorkerInfo> => {
  const worker = await gateway.startWorker({ taskId: task, brief: "work", ...extra });
  await settle();
  return worker;
};

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-blocks-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/local/\n");
  commit(repo, "init");
});
beforeEach(() => fresh());
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("a valid call of each written type emits a chat.block that matches the input after trimming and defaults", async () => {
  await startWorker("T-1");

  const shown = await block("workers", { task: " T-1 " });
  assert.equal(shown.shown, true);
  await block("workers", { task: "T-1", title: "  Who is on it  " });
  await block("plan", { items: [{ text: " Read the code ", status: "done" }, { text: "Write it", status: "doing" }, { text: "Test it", status: "todo" }] });
  await block("plan", { title: " Rollout ", items: [{ text: "Ship", status: "todo" }] });
  await block("link", { title: " PROJ-12: cart totals ", url: " https://example.atlassian.net/browse/PROJ-12 ", source: " Jira ", state: " In progress " });
  await block("link", { title: "A page", url: "http://example.com/a", source: "  " });
  await block("table", { title: " Options ", columns: [" Approach ", "Cost"], rows: [[" Rewrite ", "high"], ["Patch", ""]] });
  await block("table", { columns: ["A", "B"], rows: [["1", "2"]] });
  await settle();

  const got = blocks();
  assert.equal(got[0]!.id, shown.block_id);
  assert.equal(new Set(got.map((b) => b.id)).size, got.length, "every block has its own id");
  assert.deepEqual(
    got.map(({ id: _id, ...rest }) => rest),
    [
      { type: "workers", task: "T-1", title: "Workers on T-1" },
      { type: "workers", task: "T-1", title: "Who is on it" },
      { type: "plan", title: "Plan", items: [{ text: "Read the code", status: "done" }, { text: "Write it", status: "doing" }, { text: "Test it", status: "todo" }] },
      { type: "plan", title: "Rollout", items: [{ text: "Ship", status: "todo" }] },
      { type: "link", title: "PROJ-12: cart totals", url: "https://example.atlassian.net/browse/PROJ-12", source: "Jira", state: "In progress" },
      { type: "link", title: "A page", url: "http://example.com/a" },
      { type: "table", title: "Options", columns: ["Approach", "Cost"], rows: [["Rewrite", "high"], ["Patch", ""]] },
      { type: "table", columns: ["A", "B"], rows: [["1", "2"]] },
    ],
  );
});

test("every rule is enforced with an error that names the field", async () => {
  await startWorker("T-1");
  const long = (n: number) => "x".repeat(n);
  const items = (n: number) => Array.from({ length: n }, () => ({ text: "step", status: "todo" }));
  const cases: Array<[string, unknown, RegExp]> = [
    ["chart", {}, /"type" must be one of/],
    ["plan", "not an object", /"data" must be an object/],

    ["workers", {}, /"task" is required/],
    ["workers", { task: "NOPE-1" }, /"task" must be the task of at least one worker/],
    ["workers", { task: "T-1", title: long(81) }, /"title" must be at most 80 characters/],

    ["changes", {}, /one of "worker_id" or "task" is required/],
    ["changes", { worker_id: "w", task: "T-1" }, /either "worker_id" or "task", not both/],
    ["changes", { worker_id: "nobody" }, /no worker with id "nobody"/],

    ["plan", { title: long(81), items: items(1) }, /"title" must be at most 80 characters/],
    ["plan", {}, /"items" is required/],
    ["plan", { items: [] }, /"items" must have 1 to 12 entries/],
    ["plan", { items: items(13) }, /"items" must have 1 to 12 entries/],
    ["plan", { items: [{ status: "todo" }] }, /"items\[0\]\.text" is required/],
    ["plan", { items: [...items(1), { text: long(121), status: "todo" }] }, /"items\[1\]\.text" must be at most 120 characters/],
    ["plan", { items: [{ text: "step" }] }, /"items\[0\]\.status" is required and must be one of/],
    ["plan", { items: [{ text: "step", status: "blocked" }] }, /"items\[0\]\.status" is required and must be one of/],

    ["link", { url: "https://example.com" }, /"title" is required/],
    ["link", { title: long(121), url: "https://example.com" }, /"title" must be at most 120 characters/],
    ["link", { title: "t" }, /"url" is required/],
    ["link", { title: "t", url: "not a url" }, /"url" must be an http: or https: URL/],
    ["link", { title: "t", url: "javascript:alert(1)" }, /"url" must be an http: or https: URL/],
    ["link", { title: "t", url: "data:text/html,<b>x</b>" }, /"url" must be an http: or https: URL/],
    ["link", { title: "t", url: "https://example.com", source: long(31) }, /"source" must be at most 30 characters/],
    ["link", { title: "t", url: "https://example.com", state: long(31) }, /"state" must be at most 30 characters/],

    ["table", { title: long(81), columns: ["a", "b"], rows: [["1", "2"]] }, /"title" must be at most 80 characters/],
    ["table", { rows: [["1", "2"]] }, /"columns" is required/],
    ["table", { columns: ["a"], rows: [["1"]] }, /"columns" must have 2 to 6 entries/],
    ["table", { columns: ["a", "b", "c", "d", "e", "f", "g"], rows: [["1", "2", "3", "4", "5", "6", "7"]] }, /"columns" must have 2 to 6 entries/],
    ["table", { columns: ["a", long(31)], rows: [["1", "2"]] }, /"columns\[1\]" must be at most 30 characters/],
    ["table", { columns: ["a", "b"] }, /"rows" is required/],
    ["table", { columns: ["a", "b"], rows: [] }, /"rows" must have 1 to 20 rows/],
    ["table", { columns: ["a", "b"], rows: Array.from({ length: 21 }, () => ["1", "2"]) }, /"rows" must have 1 to 20 rows/],
    ["table", { columns: ["a", "b"], rows: [["1", "2"], ["1"]] }, /"rows\[1\]" must have exactly 2 cells/],
    ["table", { columns: ["a", "b"], rows: [["1", long(121)]] }, /"rows\[0\]\[1\]" must be at most 120 characters/],
    ["table", { columns: ["a", "b"], rows: [["1", 2]] }, /"rows\[0\]\[1\]" must be a string/],
  ];
  for (const [type, data, expected] of cases) {
    await assert.rejects(block(type, data), expected, `${type} ${JSON.stringify(data).slice(0, 80)}`);
  }
  // A string is measured after trimming, so padding does not push it over its limit.
  await block("plan", { title: `  ${long(80)}  `, items: items(12) });
  await settle();
  assert.equal(blocks().length, 1, "no rejected call produced a block");
});

test("a mockup block is stored with its worker, a trimmed title and a device that defaults to desktop", async () => {
  const worker = await startWorker("T-1");
  await block("mockup", { worker_id: worker.id, title: "  Settings page  " });
  await block("mockup", { worker_id: worker.id, title: "Home", device: "phone" });
  await settle();
  assert.deepEqual(
    blocks().map(({ id: _id, ...rest }) => rest),
    [
      { type: "mockup", workerId: worker.id, title: "Settings page", device: "desktop" },
      { type: "mockup", workerId: worker.id, title: "Home", device: "phone" },
    ],
  );
});

test("every mockup rule is enforced with an error that names the field", async () => {
  const worker = await startWorker("T-1");
  const cases: Array<[unknown, RegExp]> = [
    [{ title: "t" }, /"worker_id" is required/],
    [{ worker_id: "nobody", title: "t" }, /"worker_id": no worker with id "nobody"/],
    [{ worker_id: worker.id }, /"title" is required/],
    [{ worker_id: worker.id, title: "x".repeat(81) }, /"title" must be at most 80 characters/],
    [{ worker_id: worker.id, title: "t", device: "watch" }, /"device" must be one of "desktop", "tablet", "phone"/],
    [{ worker_id: worker.id, title: "t", device: 3 }, /"device" must be one of/],
  ];
  for (const [data, expected] of cases) await assert.rejects(block("mockup", data), expected, JSON.stringify(data));
  await settle();
  assert.equal(blocks().length, 0, "no rejected call produced a block");
});

test("a worker token cannot create a block", async () => {
  const worker = await startWorker("T-1");
  await assert.rejects(
    gateway.handleTool({ role: "worker", workerId: worker.id }, "chat_block", { type: "plan", data: { items: [{ text: "x", status: "todo" }] } }),
    /workers cannot call "chat_block"/,
  );
  await settle();
  assert.deepEqual(blocks(), []);
});

test("blocks made during a turn are emitted after that turn's reply, in call order", async () => {
  await fresh({ conductorProfile: "boss" });
  let seenDuringTurn = -1;
  adapter.onConductorTurn = async () => {
    await block("plan", { title: "first", items: [{ text: "a", status: "done" }] });
    await block("link", { title: "second", url: "https://example.com" });
    await block("table", { title: "third", columns: ["a", "b"], rows: [["1", "2"]] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    seenDuringTurn = blocks().length;
  };
  gateway.chat("status?");
  await settle();

  assert.equal(seenDuringTurn, 0, "nothing is shown while the turn is still running");
  const order = events.filter((e) => e.type === "chat.message" || e.type === "chat.block").map((e) => (e.type === "chat.block" ? `block:${e.block.title}` : `message:${(e as { from: string }).from}`));
  assert.deepEqual(order, ["message:human", "message:conductor", "block:first", "block:second", "block:third"]);

  // The next turn starts with a clean slate.
  adapter.onConductorTurn = async () => {
    await block("plan", { title: "fourth", items: [{ text: "a", status: "todo" }] });
  };
  gateway.chat("and now?");
  await settle();
  assert.deepEqual(blocks().map((b) => b.title), ["first", "second", "third", "fourth"]);
});

test("a fifth block in one turn is rejected; the first four are still emitted, and the next turn may add more", async () => {
  await fresh({ conductorProfile: "boss" });
  const plan = (title: string) => block("plan", { title, items: [{ text: "a", status: "todo" }] });
  let fifth: unknown;
  adapter.onConductorTurn = async () => {
    // A rejected call does not use up one of the four places.
    await plan("x".repeat(81)).catch(() => {});
    for (const title of ["1", "2", "3", "4"]) await plan(title);
    fifth = await plan("5").catch((error: Error) => error);
  };
  gateway.chat("go");
  await settle();
  assert.match((fifth as Error).message, /at most 4 blocks can be shown per turn/);
  assert.deepEqual(blocks().map((b) => b.title), ["1", "2", "3", "4"]);

  adapter.onConductorTurn = async () => void (await plan("6"));
  gateway.chat("again");
  await settle();
  assert.deepEqual(blocks().map((b) => b.title), ["1", "2", "3", "4", "6"]);
});

test("blocks from a turn that fails or is interrupted are not emitted", async () => {
  await fresh({ conductorProfile: "boss" });
  const plan = (title: string) => block("plan", { title, items: [{ text: "a", status: "todo" }] });

  adapter.onConductorTurn = async () => {
    await plan("lost to a failure");
    throw new Error("agent crashed");
  };
  gateway.chat("go");
  await settle();
  assert.ok(events.some((e) => e.type === "conductor.state" && e.state === "failed"));
  assert.deepEqual(blocks(), []);

  adapter.onConductorTurn = async () => {
    await plan("lost to an interrupt");
    return "cancelled";
  };
  gateway.chat("go again");
  await settle();
  assert.deepEqual(blocks(), []);

  adapter.onConductorTurn = async () => void (await plan("kept"));
  gateway.chat("once more");
  await settle();
  assert.deepEqual(blocks().map((b) => b.title), ["kept"]);
});

test("changes for a worker lists modified, added, uncommitted and binary files with their counts", async () => {
  const worker = await startWorker("CH-1");
  assert.ok(worker.branch && worker.isolated);
  writeFileSync(join(worker.cwd, "app.txt"), "one\nTWO\nthree\nfour\n");
  writeFileSync(join(worker.cwd, "added.txt"), "a\nb\nc\n");
  commit(worker.cwd, "work");
  writeFileSync(join(worker.cwd, "uncommitted.txt"), "x\ny\n");
  writeFileSync(join(worker.cwd, "image.bin"), Buffer.from([0, 1, 2, 0, 255, 0]));
  // The main checkout moving on must not change what the worker is shown to have done.
  writeFileSync(join(repo, "later.txt"), "later\n");
  commit(repo, "unrelated work on main");

  const statusBefore = git(worker.cwd, "status", "--porcelain");
  await block("changes", { worker_id: worker.id });
  await settle();
  assert.equal(git(worker.cwd, "status", "--porcelain"), statusBefore, "the worker's own index is left alone");

  const [shown] = blocks();
  assert.ok(shown && shown.type === "changes");
  assert.equal(shown.branch, worker.branch);
  assert.equal(shown.title, `Changes by alpha worker ${worker.id} (${worker.label})`);
  assert.equal(shown.truncated, false);
  assert.deepEqual(shown.files, [
    { path: "added.txt", added: 3, removed: 0 },
    { path: "app.txt", added: 2, removed: 1 },
    { path: "image.bin", added: null, removed: null },
    { path: "uncommitted.txt", added: 2, removed: 0 },
  ]);
});

test("changes stores at most 50 files and says when there were more", async () => {
  const worker = await startWorker("CH-2");
  for (let n = 0; n < 53; n += 1) writeFileSync(join(worker.cwd, `file-${String(n).padStart(2, "0")}.txt`), "x\n");
  await block("changes", { worker_id: worker.id });
  await settle();
  const [shown] = blocks();
  assert.ok(shown && shown.type === "changes");
  assert.equal(shown.files.length, 50);
  assert.equal(shown.truncated, true);
});

test("changes for a task shows its integration branch against the project, and is refused before there is one", async () => {
  const worker = await startWorker("CH-3");
  await assert.rejects(block("changes", { task: "CH-3" }), /"task": task CH-3 has no integration branch yet/);

  writeFileSync(join(worker.cwd, "merged.txt"), "a\nb\n");
  await gateway.handleTool(conductor, "task_merge", { worker_id: worker.id });
  await block("changes", { task: "CH-3" });
  await settle();
  const [shown] = blocks();
  assert.ok(shown && shown.type === "changes");
  assert.equal(shown.branch, "tacet/ch-3");
  assert.equal(shown.title, "Changes on CH-3");
  assert.deepEqual(shown.files, [{ path: "merged.txt", added: 2, removed: 0 }]);
});

test("changes is refused, with the reason, for a worker with no branch or whose worktree was removed", async () => {
  const shared = await startWorker("CH-4", { cwd: repo });
  await assert.rejects(block("changes", { worker_id: shared.id }), new RegExp(`"worker_id": worker ${shared.id} has no branch of its own`));

  const untouched = await startWorker("CH-5");
  await gateway.stopWorker(untouched.id);
  await settle();
  await assert.rejects(block("changes", { worker_id: untouched.id }), new RegExp(`"worker_id": the worktree of worker ${untouched.id} was removed`));
  await settle();
  assert.deepEqual(blocks(), []);
});

test("blocks are replayed in order to a subscriber that connects after a restart on SQLite storage", async () => {
  const file = join(repo, ".tacet", "local", "blocks.db");
  await fresh({ conductorProfile: "boss", storage: new SqliteStorage(file) });
  adapter.onConductorTurn = async () => {
    await block("plan", { title: "first", items: [{ text: "a", status: "done" }] });
    await block("link", { title: "second", url: "https://example.com", state: "Open" });
  };
  gateway.chat("status?");
  await settle();
  const before = events.filter((e) => e.type === "chat.message" || e.type === "chat.block");
  assert.equal(before.length, 4);

  await fresh({ conductorProfile: "boss", storage: new SqliteStorage(file) });
  const replayed: GatewayEvent[] = [];
  await gateway.subscribe((event) => replayed.push(event), 0);
  assert.deepEqual(
    replayed.filter((e) => e.type === "chat.message" || e.type === "chat.block"),
    before,
  );
  assert.deepEqual(blocks(replayed).map((b) => b.title), ["first", "second"]);
});

test("the terminal renders every block as plain lines that fit the pane", () => {
  const worker = (id: string, state: WorkerInfo["state"], extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
    id,
    taskId: "T-1",
    profile: "alpha",
    agent: "alpha",
    cwd: "/x",
    isolated: true,
    state,
    turns: 1,
    startedAt: "",
    tags: [],
    ...extra,
  });
  const workersBlock: ChatBlock = { id: "b1", type: "workers", task: "T-1", title: "Workers on T-1" };
  const others = [worker("w3", "running", { taskId: "T-2" })];
  assert.deepEqual(blockLines(workersBlock, [worker("w1", "running"), worker("w2", "idle", { waitingOn: "q-1" }), ...others], 60), [
    "Workers on T-1",
    "  running   alpha w1",
    "  waiting   alpha w2",
  ]);
  // The same block, later: rows follow the worker state it is given.
  assert.deepEqual(blockLines(workersBlock, [worker("w1", "stopped")], 60), ["Workers on T-1", "  stopped   alpha w1"]);
  assert.deepEqual(blockLines(workersBlock, others, 60), ["Workers on T-1", "  no workers on this task"]);
  // A label leads the row, the agent and id follow; a reviewer without one is named after the worker it reviews.
  assert.deepEqual(
    blockLines(workersBlock, [worker("w1", "running", { label: "Notes API" }), worker("w2", "running", { reviewOf: "w1" }), worker("w4", "running", { brief: "Please fix the login bug. Then test." })], 60),
    ["Workers on T-1", "  running   Notes API · alpha w1", "  running   Review of Notes API · alpha w2", "  running   fix the login bug · alpha w4"],
  );
  // Narrow: still wrapped to the width.
  for (const line of blockLines(workersBlock, [worker("w1", "running", { label: "A label of a good many words" })], 24)) assert.ok(line.length <= 24, `"${line}" fits in 24`);

  assert.deepEqual(
    blockLines(
      { id: "b2", type: "changes", title: "Changes on T-1", branch: "tacet/t-1", truncated: true, files: [{ path: "src/api/cart.ts", added: 84, removed: 3 }, { path: "logo.png", added: null, removed: null }] },
      [],
      60,
    ),
    ["Changes on T-1 (tacet/t-1)", "  +84 -3  src/api/cart.ts", "  binary  logo.png", "  and more files not shown"],
  );

  assert.deepEqual(
    blockLines({ id: "b3", type: "plan", title: "Plan", items: [{ text: "Read", status: "done" }, { text: "Write a much longer step here", status: "doing" }, { text: "Test", status: "todo" }] }, [], 20),
    ["Plan", "  [x] Read", "  [~] Write a much", "      longer step", "      here", "  [ ] Test"],
  );

  assert.deepEqual(
    blockLines({ id: "b3", type: "plan", title: "Plan", items: [{ text: "Read", status: "done" }, { text: "Write", status: "doing" }, { text: "Test", status: "todo" }] }, [], 20, { planDone: "✓", planDoing: "◐", planTodo: "○" }),
    ["Plan", "  ✓ Read", "  ◐ Write", "  ○ Test"],
  );
  assert.deepEqual(blockLines({ id: "b4", type: "link", title: "PROJ-12", url: "https://example.com/browse/PROJ-12", source: "Jira", state: "Open" }, [], 60), [
    "PROJ-12 (Jira · Open)",
    "https://example.com/browse/PROJ-12",
  ]);

  const table: ChatBlock = { id: "b5", type: "table", title: "Options", columns: ["Approach", "Cost"], rows: [["Rewrite the whole module", "high"], ["Patch", "low"]] };
  assert.deepEqual(blockLines(table, [], 60), [
    "Options",
    "  Approach                  Cost",
    "  ------------------------  ----",
    "  Rewrite the whole module  high",
    "  Patch                     low",
  ]);
  const narrow = blockLines(table, [], 22);
  assert.deepEqual(narrow, ["Options", "  Approach        Cost", "  --------------  ----", "  Rewrite the w…  high", "  Patch           low"]);
  for (const width of [20, 22, 34, 80]) {
    for (const line of blockLines(table, [], width)) assert.ok(line.length <= width, `"${line}" fits in ${width}`);
  }

  const artifact: ChatBlock = { id: "b7", type: "artifact", workerId: "w1", fileId: "f1", title: "Settings page", path: "settings.html", kind: "document" };
  assert.deepEqual(blockLines(artifact, [], 60), ["Artifact: Settings page", "  settings.html (open it in the web GUI)"]);
  for (const line of blockLines(artifact, [], 22)) assert.ok(line.length <= 22, `"${line}" fits in 22`);
  const mockup: ChatBlock = { id: "b8", type: "mockup", workerId: "w1", title: "Settings page", device: "phone" };
  assert.deepEqual(blockLines(mockup, [], 60), ["Mockup: Settings page (phone)", "  open it in the web GUI"]);
  const narrowMockup = blockLines(mockup, [], 22);
  assert.ok(narrowMockup.length >= 2 && narrowMockup[0]!.startsWith("Mockup: Settings"));
  for (const line of narrowMockup) assert.ok(line.length <= 22, `"${line}" fits in 22`);
  assert.deepEqual(blockLines({ id: "b6", type: "chart" } as unknown as ChatBlock, [], 60), [], "an unknown type renders nothing");
});
