/**
 * The mock agent's opt-in directives, driven through a real gateway with real mock processes:
 * [mock:start-worker <task>] makes a conductor call worker_start, and [mock:write-notes] makes
 * an agent really write notes.md once its permission is allowed.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { AcpAdapter } from "../src/adapters/acp.js";
import { defaultProfiles } from "../src/config.js";
import type { GatewayEvent, WorkerInfo } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import type { TrustMode } from "../src/policy/trust.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

const NOTES = "# Notes\n\nWritten by the mock agent.\n";
const profiles = defaultProfiles.map((p) => (p.name === "mock" ? { ...p, env: { MOCK_DELAY_MS: "20" } } : p));
const cleanup: Array<() => Promise<void> | void> = [];

after(async () => {
  for (const step of cleanup.reverse()) await step();
});

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "tacet-mock-directives-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# test repo\n");
  git("add", ".");
  git("-c", "user.name=tacet-test", "-c", "user.email=test@example.invalid", "commit", "-m", "init");
  cleanup.push(() => rmSync(repo, { recursive: true, force: true, maxRetries: 5 }));
  return repo;
}

async function startGateway(trustMode?: TrustMode) {
  const repo = makeRepo();
  const gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: new AcpAdapter(),
    profiles,
    projectRoot: repo,
    conductorProfile: "mock",
    defaultWorkerProfile: "mock",
    maxWorkers: 3,
    trustMode,
  });
  await gateway.listen();
  const events: GatewayEvent[] = [];
  await gateway.subscribe((event) => events.push(event));
  cleanup.push(() => gateway.shutdown());
  return { gateway, events, repo };
}

async function until<T>(what: string, check: () => T | undefined | false, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const quiet = async (gateway: Gateway) => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};

const startedWorker = (events: GatewayEvent[]) =>
  events.find((e): e is Extract<GatewayEvent, { type: "worker.started" }> => e.type === "worker.started")?.worker;
const turnEnded = (events: GatewayEvent[], id: string) =>
  events.some((e) => e.type === "worker.turn_ended" && e.worker.id === id);

test("a chat line with both directives starts a worker that writes notes.md once allowed", async () => {
  const { gateway, events, repo } = await startGateway();
  gateway.chat("[mock:start-worker LAB-1] Write the notes. [mock:write-notes]");

  const worker: WorkerInfo = await until("a worker", () => startedWorker(events));
  assert.equal(worker.taskId, "LAB-1");
  assert.match(worker.brief ?? "", /Write the notes\. \[mock:write-notes\]/);
  await until("the worker's turn to end", () => turnEnded(events, worker.id));

  // In the default trust mode the gateway answers the worker's request itself, with "allow"; no card is raised.
  const permission = events.find((e) => e.type === "worker.permission" && e.workerId === worker.id);
  assert.ok(permission && permission.type === "worker.permission");
  assert.deepEqual(permission.decision.outcome === "selected" && permission.decision.optionId, "allow");
  assert.equal(gateway.listCards(false).filter((c) => c.kind === "permission").length, 0);

  assert.equal(readFileSync(join(worker.cwd, "notes.md"), "utf8"), NOTES);
  assert.ok(!existsSync(join(repo, "notes.md")), "the conductor wrote nothing in the project");
  await quiet(gateway);
  const conductorSaid = events.filter((e) => e.type === "chat.message" && e.from === "conductor").map((e) => (e as { text: string }).text);
  assert.ok(conductorSaid.some((text) => text.includes(worker.id)), "the conductor said the tool's result");
});

test("in ask mode the worker's request is a permission card, and answering it allow writes the file", async () => {
  const { gateway, events } = await startGateway("ask");
  gateway.chat("[mock:start-worker LAB-1] Write the notes. [mock:write-notes]");

  const worker = await until("a worker", () => startedWorker(events));
  const card = await until("a permission card", () => gateway.listCards().find((c) => c.kind === "permission" && c.workerId === worker.id));
  assert.deepEqual(card.options.map((o) => o.id), ["allow", "always", "reject"]);
  assert.ok(!existsSync(join(worker.cwd, "notes.md")), "nothing is written before the answer");
  await gateway.answerCard(card.id, { optionId: "allow" });

  await until("the worker's turn to end", () => turnEnded(events, worker.id));
  assert.equal(readFileSync(join(worker.cwd, "notes.md"), "utf8"), NOTES);
  await quiet(gateway);
});

test("without [mock:write-notes] the worker runs and writes nothing", async () => {
  const { gateway, events } = await startGateway();
  gateway.chat("[mock:start-worker LAB-2] Just look around.");

  const worker = await until("a worker", () => startedWorker(events));
  assert.equal(worker.taskId, "LAB-2");
  await until("the worker's turn to end", () => turnEnded(events, worker.id));
  assert.ok(events.some((e) => e.type === "worker.permission" && e.workerId === worker.id), "it still asked as before");
  assert.ok(!existsSync(join(worker.cwd, "notes.md")));
  await quiet(gateway);
});

test("a prompt with no directive starts no worker", async () => {
  const { gateway, events, repo } = await startGateway();
  gateway.chat("Hello, what is going on?");
  await until("the conductor's reply", () => events.some((e) => e.type === "chat.message" && e.from === "conductor"));
  await quiet(gateway);
  assert.equal((await gateway.listWorkers()).length, 0);
  assert.ok(!events.some((e) => e.type === "worker.started"));
  assert.ok(!existsSync(join(repo, "notes.md")));
});

test("[mock:start-worker] in a session without a tacet-conductor server ends the turn with an error", async () => {
  const cwd = makeRepo();
  let text = "";
  const session = await new AcpAdapter().start({
    profile: profiles.find((p) => p.name === "mock")!,
    cwd,
    runner: new LocalProcessRunner(),
    mcpServers: [],
    hooks: {
      onUpdate: (update) => {
        if (update.kind === "text") text += update.text;
      },
      onLog: () => {},
      onPermission: async () => ({ outcome: "cancelled", reason: "not expected" }),
      onQuestion: async () => ({ action: "cancel" }),
    },
  });
  cleanup.push(() => session.close());
  const result = await Promise.race([
    session.prompt("[mock:start-worker LAB-9] Do it."),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the turn hung")), 10_000)),
  ]);
  assert.equal(result.stopReason, "end_turn");
  assert.match(text, /tacet-conductor/);
  assert.match(text, /error/i);
  assert.ok(!existsSync(join(cwd, "notes.md")));
});
