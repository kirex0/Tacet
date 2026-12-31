/**
 * The dashboard routes: tasks, what needs you, artifacts and metrics.
 * A real gateway on a real port, with stand-in agents whose sessions the test controls.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, ArtifactEntry, AttentionItem, DashboardMetrics, GatewayEvent, OutcomeRow, TaskSummary } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

let failNext = false;
class Session implements AgentSession {
  readonly sessionId = "s1";
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly fails = failNext;
  constructor(readonly options: StartSessionOptions) {}
  prompt() {
    // The session that starts while `failNext` is set fails in its first turn.
    if (this.fails) return Promise.reject(new Error("boom"));
    return new Promise<{ stopReason: string }>(() => {});
  }
  async cancel() {}
  async close() {}
}
const sessions: Session[] = [];
const adapter: AgentAdapter = { start: async (options) => (sessions.push(new Session(options)), sessions.at(-1)!) };
const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const TASK = "PAY/12 retry ü";
let root: string;
let gateway: Gateway;
let auth: LocalTokenAuth;
let good: { id: string; cwd: string };
let bad: { id: string };
const events: GatewayEvent[] = [];

const send = (method: string, path: string) =>
  fetch(`${gateway.url}/v1${path}`, { method, headers: { authorization: `Bearer ${auth.token}` } });
const result = async <T>(method: string, path: string): Promise<T> => ((await (await send(method, path)).json()) as { result: T }).result;

before(async () => {
  root = mkdtempSync(join(tmpdir(), "tacet-dashboard-api-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  writeFileSync(join(repo, "app.ts"), "export const app = 1;\n");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");

  auth = new LocalTokenAuth();
  gateway = new Gateway({
    auth,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(repo, ".tacet", "rules.json"),
    watch: { repeatLimit: 0, silentMinutes: 0, maxTurnMinutes: 0, intervalMs: 1000, overlapEveryMs: 0 },
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event), 0);
  const started = await gateway.startWorker({ taskId: TASK, brief: "x" });
  good = { id: started.id, cwd: started.cwd };
  failNext = true;
  bad = { id: (await gateway.startWorker({ taskId: "BAD-1", brief: "x" })).id };
  failNext = false;
  for (let i = 0; i < 100; i++) {
    const all = await gateway.listWorkers();
    if (all.find((w) => w.id === bad.id)?.state === "failed" && all.find((w) => w.id === good.id)?.state !== "starting") break;
    await pause(20);
  }
});

after(async () => {
  await gateway.shutdown();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("GET /v1/tasks lists a running worker's task as active", async () => {
  const tasks = await result<TaskSummary[]>("GET", "/tasks");
  const task = tasks.find((t) => t.task === TASK);
  assert.ok(task);
  assert.equal(task.outcome, "active");
});

test("a task id with a slash, a space and an umlaut can be archived through its encoded path", async () => {
  const response = await send("POST", `/tasks/${encodeURIComponent(TASK)}/archive`);
  assert.equal(response.status, 200);
  assert.equal((await result<TaskSummary[]>("GET", "/tasks")).some((t) => t.task === TASK), false);
  assert.equal((await result<TaskSummary[]>("GET", "/tasks?archived=1")).some((t) => t.task === TASK), true);
  const event = events.find((e) => e.type === "task.archived");
  assert.ok(event && event.type === "task.archived");
  assert.equal(event.task, TASK);
  assert.ok(event.actor?.userId);
  assert.equal((await send("POST", `/tasks/${encodeURIComponent(TASK)}/unarchive`)).status, 200);
});

test("archiving an unknown task is 404", async () => {
  const response = await send("POST", "/tasks/nope/archive");
  assert.equal(response.status, 404);
  assert.match(((await response.json()) as { error: string }).error, /no task "nope"/);
});

test("a bad query value is 400 and names the parameter", async () => {
  const cases: Array<[string, string]> = [["/tasks?quietDays=0", "quietDays"], ["/tasks?since=yesterday-ish", "since"], ["/artifacts?limit=-3", "limit"], ["/artifacts?before=zzz", "before"]];
  for (const [path, name] of cases) {
    const response = await send("GET", path);
    assert.equal(response.status, 400, path);
    assert.match(((await response.json()) as { error: string }).error, new RegExp(`"${name}"`));
  }
});

test("a date in another format is read as that moment, not compared as text", async () => {
  const hourAgo = new Date(Date.now() - 3_600_000);
  const since = encodeURIComponent(hourAgo.toUTCString());
  assert.ok((await result<TaskSummary[]>("GET", `/tasks?since=${since}`)).some((t) => t.task === "BAD-1"));
  const tomorrow = encodeURIComponent(new Date(Date.now() + 86_400_000).toUTCString());
  assert.deepEqual(await result<TaskSummary[]>("GET", `/tasks?since=${tomorrow}`), []);
});

test("a failed worker needs you; dismissing it removes it and emits attention.dismissed", async () => {
  const items = await result<AttentionItem[]>("GET", "/attention");
  const item = items.find((i) => i.id.includes(bad.id));
  assert.ok(item, JSON.stringify(items));
  const response = await send("POST", `/attention/${encodeURIComponent(item.id)}/dismiss`);
  assert.equal(response.status, 200);
  assert.deepEqual(((await response.json()) as { result: unknown }).result, { dismissed: true });
  assert.equal((await result<AttentionItem[]>("GET", "/attention")).some((i) => i.id === item.id), false);
  assert.ok(events.some((e) => e.type === "attention.dismissed" && e.id === item.id));
});

test("dismissing a card id is 400 and an unknown id is 404", async () => {
  assert.equal((await send("POST", "/attention/card:abc/dismiss")).status, 400);
  assert.equal((await send("POST", "/attention/nothing-here/dismiss")).status, 404);
});

test("GET /v1/artifacts returns a file a worker declared", async () => {
  writeFileSync(join(good.cwd, "notes.md"), "# Notes\n");
  await gateway.handleTool({ role: "worker", workerId: good.id }, "artifact", { title: "Notes", path: "notes.md" });
  const artifacts = await result<ArtifactEntry[]>("GET", "/artifacts");
  const entry = artifacts.find((a) => a.file.path === "notes.md");
  assert.ok(entry);
  assert.equal(entry.workerId, good.id);
  assert.equal(entry.taskId, TASK);
});

test("GET /v1/metrics reports a usage update's cost under costToday", async () => {
  const session = sessions.find((s) => s.options.cwd === good.cwd)!;
  session.options.hooks.onUpdate({ kind: "usage", usage: { cost: { amount: 1.25, currency: "USD" } } });
  const metrics = await result<DashboardMetrics>("GET", "/metrics");
  assert.deepEqual(metrics.costToday, [{ amount: 1.25, currency: "USD" }]);
});

test("GET /v1/dashboard/outcomes returns rows", async () => {
  const rows = await result<OutcomeRow[]>("GET", "/dashboard/outcomes");
  assert.ok(Array.isArray(rows));
  assert.equal((await send("GET", "/dashboard/nothing")).status, 404);
});
