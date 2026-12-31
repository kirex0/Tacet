/**
 * Two workers changing the same file is noticed while they work, not at merge.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

/** Worker turns run until released. The conductor's turns end at once and are recorded. */
class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  private finish?: (reason: string) => void;
  constructor(readonly options: StartSessionOptions) {}
  async prompt(text: string) {
    this.prompts.push(text);
    if (this.options.profile.name === "boss") return { stopReason: "end_turn" };
    const reason = await new Promise<string>((resolve) => (this.finish = resolve));
    return { stopReason: reason };
  }
  release() {
    this.options.hooks.onUpdate({ kind: "text", text: "Done." });
    this.finish?.("end_turn");
  }
  async cancel() {
    this.finish?.("cancelled");
  }
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  async start(options: StartSessionOptions) {
    const session = new Session(options);
    this.sessions.push(session);
    return session;
  }
  boss() {
    return this.sessions.find((s) => s.options.profile.name === "boss");
  }
  of(cwd: string) {
    return this.sessions.find((s) => s.options.cwd === cwd)!;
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
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 240 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const told = () => (world.boss()?.prompts ?? []).join("\n");
const overlapsOf = (id: string) => gateway.readWorker(id).worker.overlaps;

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
    rulesFile: join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`),
    watch: { repeatLimit: 0, silentMinutes: 0, maxTurnMinutes: 0, intervalMs: 20, overlapEveryMs: 40 },
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

async function start(taskId: string): Promise<{ id: string; cwd: string; session: Session }> {
  const worker = await gateway.startWorker({ taskId, brief: "do the thing" });
  await until(() => world.sessions.some((s) => s.options.cwd === worker.cwd && s.prompts.length === 1), "the first turn to begin");
  return { id: worker.id, cwd: worker.cwd, session: world.of(worker.cwd) };
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-overlap-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "api.ts"), "export const api = 1;\n");
  writeFileSync(join(repo, "ui.ts"), "export const ui = 1;\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("two running workers that change the same file are reported to the conductor while they work, once", async () => {
  await fresh();
  const a = await start("APP-1");
  const b = await start("APP-1");
  writeFileSync(join(a.cwd, "api.ts"), "export const api = 2;\n");
  writeFileSync(join(a.cwd, "a-only.ts"), "export {};\n");
  writeFileSync(join(b.cwd, "ui.ts"), "export const ui = 2;\n");
  await pause(300);
  assert.equal(told(), "", "different files are not an overlap");

  writeFileSync(join(b.cwd, "api.ts"), "export const api = 3;\n");
  await until(() => /have both changed/.test(told()), "the conductor to be told");
  const [first, second] = [a.id, b.id].sort();
  assert.match(told(), new RegExp(`\\[tacet\\] Workers (${a.id}( \\(.+?\\))? and ${b.id}( \\(.+?\\))?|${b.id}( \\(.+?\\))? and ${a.id}( \\(.+?\\))?) on task APP-1 have both changed the same file: api\\.ts\\. Merging both will conflict`));
  assert.deepEqual(overlapsOf(a.id), [{ with: b.id, files: ["api.ts"] }]);
  assert.deepEqual(overlapsOf(b.id), [{ with: a.id, files: ["api.ts"] }]);
  assert.ok(first && second);

  await pause(300);
  assert.equal(told().split("have both changed").length - 1, 1, "the same overlap is not reported on every pass");

  // A second shared file is news; the first is not repeated.
  writeFileSync(join(a.cwd, "ui.ts"), "export const ui = 3;\n");
  await until(() => told().split("have both changed").length - 1 === 2, "the second overlap");
  assert.match(told(), /have both changed the same file: ui\.ts\./);
  assert.deepEqual(overlapsOf(a.id)![0]!.files.sort(), ["api.ts", "ui.ts"]);
});

test("an overlap that only appears when a turn ends is still caught", async () => {
  await fresh({ watch: { repeatLimit: 0, silentMinutes: 0, maxTurnMinutes: 0, intervalMs: 20, overlapEveryMs: 0 } });
  const a = await start("APP-2");
  const b = await start("APP-2");
  writeFileSync(join(a.cwd, "api.ts"), "export const api = 2;\n");
  writeFileSync(join(b.cwd, "api.ts"), "export const api = 3;\n");
  await pause(200);
  assert.doesNotMatch(told(), /have both changed/, "with the periodic comparison off, nothing is read mid-turn");
  a.session.release();
  b.session.release();
  await until(() => /have both changed the same file: api\.ts/.test(told()), "the conductor to be told");
});

test("merged work is not counted, and merging clears the overlap for the other worker", async () => {
  await fresh();
  const a = await start("APP-3");
  const b = await start("APP-3");
  writeFileSync(join(a.cwd, "api.ts"), "export const api = 2;\n");
  writeFileSync(join(b.cwd, "api.ts"), "export const api = 3;\n");
  await until(() => overlapsOf(b.id) !== undefined, "the overlap");

  a.session.release();
  await until(() => gateway.readWorker(a.id).worker.state === "idle", "worker a to finish");
  await gateway.handleTool(conductor, "task_merge", { worker_id: a.id });
  assert.equal(gateway.readWorker(a.id).worker.merged, true);
  assert.equal(overlapsOf(a.id), undefined);
  assert.equal(overlapsOf(b.id), undefined);

  // A later worker starts from the integration branch, so touching a's merged file is not an overlap with a.
  const c = await start("APP-3");
  writeFileSync(join(c.cwd, "a-new.ts"), "export {};\n");
  await pause(250);
  assert.equal(overlapsOf(c.id), undefined);
});

test("a comparison still being read when its worker is merged does not bring the overlap back", async () => {
  await fresh({ watch: { repeatLimit: 0, silentMinutes: 0, maxTurnMinutes: 0, intervalMs: 20, overlapEveryMs: 0 } });
  const a = await start("APP-3b");
  const b = await start("APP-3b");
  writeFileSync(join(a.cwd, "api.ts"), "export const api = 2;\n");
  writeFileSync(join(b.cwd, "api.ts"), "export const api = 3;\n");
  type Live = { info: { merged?: boolean } };
  const inner = gateway as unknown as { live: Map<string, Live>; compareChanges(worker: Live): Promise<void>; dropOverlaps(worker: Live): void };
  const worker = inner.live.get(a.id)!;
  await inner.compareChanges(inner.live.get(b.id)!);
  // The reading has begun and is waiting on git when the merge lands.
  const reading = inner.compareChanges(worker);
  worker.info.merged = true;
  inner.dropOverlaps(worker);
  await reading;
  assert.equal(overlapsOf(a.id), undefined);
  assert.equal(overlapsOf(b.id), undefined);
  assert.doesNotMatch(told(), /have both changed/);
});

test("workers on different tasks in the same file are reported as a conflict between the tasks", async () => {
  await fresh();
  const a = await start("APP-4");
  const b = await start("WEB-9");
  writeFileSync(join(a.cwd, "api.ts"), "export const api = 2;\n");
  writeFileSync(join(b.cwd, "api.ts"), "export const api = 3;\n");
  await until(() => /have both changed/.test(told()), "the conductor to be told");
  assert.match(told(), /\(task (APP-4|WEB-9)\) and worker \w+( \(.+?\))? \(task (APP-4|WEB-9)\) have both changed the same file: api\.ts\. The two tasks will conflict/);
});

test("a stopped worker whose work is kept still counts; one with nothing left does not", async () => {
  await fresh();
  const a = await start("APP-5");
  writeFileSync(join(a.cwd, "api.ts"), "export const api = 2;\n");
  await gateway.stopWorker(a.id, { now: true });
  const b = await start("APP-5");
  writeFileSync(join(b.cwd, "api.ts"), "export const api = 3;\n");
  await until(() => /have both changed the same file: api\.ts/.test(told()), "the conductor to be told");

  const empty = await start("APP-6");
  await gateway.stopWorker(empty.id, { now: true });
  assert.equal(gateway.readWorker(empty.id).worker.workspaceRemoved, true);
  assert.equal(overlapsOf(empty.id), undefined);
});
