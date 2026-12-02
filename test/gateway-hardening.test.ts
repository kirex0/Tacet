import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { SqliteStorage } from "../src/providers/sqlite.js";
import { MemoryStorage } from "../src/providers/storage.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    encoding: "utf8",
  }).trim();

const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", message);
};

class MockAdapter implements AgentAdapter {
  starts: Array<{ profile: string; cwd: string; prompts: string[] }> = [];
  async start(options: StartSessionOptions): Promise<AgentSession> {
    const record = { profile: options.profile.name, cwd: options.cwd, prompts: [] as string[] };
    this.starts.push(record);
    return {
      sessionId: `s-${this.starts.length}`,
      capabilities: { resume: true, needsLogin: false },
      availableModels: [],
      exited: new Promise(() => {}),
      async prompt(text) {
        record.prompts.push(text);
        return { stopReason: "end_turn" };
      },
      async cancel() {},
      async close() {},
    };
  }
}

const PROFILES: AgentProfile[] = [
  { name: "boss", agent: "mock", command: "mock" },
  { name: "worker", agent: "mock", command: "mock" },
];

let root: string;
let counter = 0;

function makeRepo(): string {
  const repo = join(root, `repo-${++counter}`);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n.env\n");
  writeFileSync(join(repo, "app.ts"), "export const x = 1;\n");
  commit(repo, "init");
  return repo;
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "tacet-gw-hardening-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function waitFor<T>(fn: () => Promise<T | undefined> | T | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out after ${timeoutMs}ms`);
}

test("Gateway subscribe replays >500 events in bounded pages and saidSinceClear/conductorSnapshot use bounded queries", async () => {
  const dir = join(root, `storage-${++counter}`);
  mkdirSync(dir, { recursive: true });
  const storage = new SqliteStorage(join(dir, "tacet.db"));

  // Seed 620 events: 615 worker.update deltas + chat messages + chat.cleared
  for (let i = 0; i < 615; i += 1) {
    await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "text", text: `delta-${i}` } });
  }
  await storage.appendEvent({ type: "chat.message", from: "human", text: "old message" });
  await storage.appendEvent({ type: "chat.cleared" });
  await storage.appendEvent({ type: "chat.message", from: "human", text: "after clear 1" });
  await storage.appendEvent({ type: "chat.message", from: "conductor", text: "after clear 2" });

  let listEventsCalls = 0;
  const origListEvents = storage.listEvents.bind(storage);
  storage.listEvents = async (afterSeq?: number) => {
    listEventsCalls += 1;
    return origListEvents(afterSeq);
  };

  const gw = new Gateway({
    auth: new LocalTokenAuth(),
    storage,
    runner: new LocalProcessRunner(),
    adapter: new MockAdapter(),
    profiles: PROFILES,
    projectRoot: dir,
    availableProfiles: ["boss", "worker"],
    conductorProfile: "boss",
    defaultWorkerProfile: "worker",
    pruneStreamingDeltas: 5,
  });

  await gw.listen();
  try {
    // pruneStreamingDeltas ran in listen() after dashboard.load(), leaving only 5 text deltas + 4 chat events = 9 events
    const remaining = await origListEvents();
    assert.equal(remaining.length, 9);

    // clearConversation() uses saidSinceClear() -> listRecentEvents(1), NOT listEvents()
    const cleared = await gw.clearConversation();
    assert.equal(cleared.cleared, true);
    assert.equal(listEventsCalls, 0);

    // A second clearConversation() sees chat.cleared as most recent -> cleared: false
    const clearedAgain = await gw.clearConversation();
    assert.equal(clearedAgain.cleared, false);
    assert.equal(listEventsCalls, 0);

    // Add 550 events and test subscribe(listener, 0) paged replay (>500 page size)
    for (let i = 0; i < 550; i += 1) {
      await storage.appendEvent({ type: "worker.log", workerId: "w1", line: `log-${i}` });
    }
    const replayed: GatewayEvent[] = [];
    const unsub = await gw.subscribe((e) => replayed.push(e), 0);
    unsub();
    assert.equal(replayed.length, 560);
    assert.equal(listEventsCalls, 0);

    // conductorSnapshot() uses listRecentEvents(recent + 16, ...), NOT listEvents()
    await storage.appendEvent({ type: "chat.message", from: "human", text: "hello snapshot" });
    const snapshot = await (gw as unknown as { conductorSnapshot: (recent: number, queued: unknown[]) => Promise<string> }).conductorSnapshot(4, []);
    assert.match(snapshot, /hello snapshot/);
    assert.equal(listEventsCalls, 0);
  } finally {
    await gw.shutdown();
  }
});

test("Gateway startWorker runs worktree.copy + worktree.setup with setup approval card and cleans up on reject", async () => {
  const repo = makeRepo();
  writeFileSync(join(repo, ".env"), "SECRET=123\n");
  const approvalsFile = join(root, `approvals-${++counter}.json`);
  const storage = new MemoryStorage();

  const gw = new Gateway({
    auth: new LocalTokenAuth(),
    storage,
    runner: new LocalProcessRunner(),
    adapter: new MockAdapter(),
    profiles: PROFILES,
    projectRoot: repo,
    availableProfiles: ["boss", "worker"],
    defaultWorkerProfile: "worker",
    worktree: {
      copy: [".env"],
      setup: 'node -e "require(\'fs\').writeFileSync(\'.setup-ran\', \'ok\')"',
    },
    setupApprovalsFile: approvalsFile,
  });

  await gw.listen();
  try {
    // 1. startWorker returns immediately without blocking on the setup approval card; rejecting fails the worker and cleans up its worktree
    const rejectedWorker = await gw.startWorker({ taskId: "task-reject", brief: "test reject" });
    const setupCard = await waitFor(() => gw.listCards(true).find((c) => c.kind === "setup" && c.workerId === rejectedWorker.id));
    await gw.answerCard(setupCard.id, { optionId: "reject" });
    const failed = await waitFor(async () => {
      const w = (await gw.listWorkers()).find((item) => item.id === rejectedWorker.id);
      return w?.state === "failed" ? w : undefined;
    });
    assert.match(failed.error ?? "", /not approved/);
    assert.equal(existsSync(rejectedWorker.cwd), false);

    // 2. Allowing the setup approval card runs copy + setup and caches approval
    const started = await gw.startWorker({ taskId: "task-allow", brief: "test allow" });
    const allowCard = await waitFor(() => gw.listCards(true).find((c) => c.kind === "setup" && c.workerId === started.id));
    await gw.answerCard(allowCard.id, { optionId: "allow" });
    await waitFor(async () => {
      const w = (await gw.listWorkers()).find((item) => item.id === started.id);
      return w?.state === "idle" ? w : undefined;
    });

    assert.equal(started.isolated, true);
    assert.equal(readFileSync(join(started.cwd, ".env"), "utf8"), "SECRET=123\n");
    assert.equal(readFileSync(join(started.cwd, ".setup-ran"), "utf8"), "ok");
    // Copied .env must not show up in worker files
    assert.equal(gw.listWorkerFiles(started.id).files.length, 0);

    // 3. Starting another worker reuses cached approval without raising a card
    const second = await gw.startWorker({ taskId: "task-allow", brief: "second worker" });
    await waitFor(async () => {
      const w = (await gw.listWorkers()).find((item) => item.id === second.id);
      return w?.state === "idle" ? w : undefined;
    });
    assert.equal(gw.listCards(true).filter((c) => c.kind === "setup").length, 0);
    assert.equal(readFileSync(join(second.cwd, ".setup-ran"), "utf8"), "ok");

    // 4. Handing off a worker reuses its worktree without re-bootstrapping or deleting it
    writeFileSync(join(second.cwd, "wip.ts"), "export const wip = true;\n");
    await gw.stopWorker(second.id, { now: true });
    // Clear cached approval to prove handoff never re-runs setup or deletes the worktree
    rmSync(approvalsFile, { force: true });
    const handed = await gw.handoffWorker(second.id, { profile: "worker" });
    await waitFor(async () => {
      const w = (await gw.listWorkers()).find((item) => item.id === handed.id);
      return w?.state === "idle" ? w : undefined;
    });
    assert.equal(handed.cwd, second.cwd);
    assert.equal(gw.listCards(true).filter((c) => c.kind === "setup").length, 0);
    assert.equal(readFileSync(join(handed.cwd, "wip.ts"), "utf8"), "export const wip = true;\n");

    // 5. Merging into a new integration worktree bootstraps <slug>-integration (re-approving since we cleared approvals above)
    writeFileSync(join(started.cwd, "feature.ts"), "export const y = 2;\n");
    const mergePromise = (
      gw as unknown as {
        handleTool: (caller: { role: "conductor" }, tool: string, args: Record<string, unknown>) => Promise<{ merged: boolean }>;
      }
    ).handleTool({ role: "conductor" }, "task_merge", { worker_id: started.id });
    const integrationCard = await waitFor(() => gw.listCards(true).find((c) => c.kind === "setup"));
    await gw.answerCard(integrationCard.id, { optionId: "allow" });
    const mergeRes = await mergePromise;
    assert.equal(mergeRes.merged, true);
    const integrationCwd = join(repo, ".tacet", "local", "worktrees", "task-allow-integration");
    assert.equal(existsSync(join(integrationCwd, ".env")), true);
    assert.equal(existsSync(join(integrationCwd, ".setup-ran")), true);
  } finally {
    await gw.shutdown();
  }
});
