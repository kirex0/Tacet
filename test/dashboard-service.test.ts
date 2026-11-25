/** The dashboard service over a fake source. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, GatewayEventBody, WorkerFile, WorkerInfo } from "../src/core/types.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { LandingChecker } from "../src/dashboard/landed.js";
import { DashboardService, type DashboardSource } from "../src/dashboard/service.js";

const worker = (id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id, taskId: `t-${id}`, profile: "p", agent: "claude", cwd: "/x", isolated: false, state: "running",
  turns: 0, startedAt: new Date().toISOString(), tags: [], ...extra,
});
const file = (id: string, updatedAt: string, artifact = true): WorkerFile => ({
  id, path: `${id}.md`, outside: false, change: "created", kind: "document", sources: ["declared"],
  ...(artifact ? { artifact: { title: id } } : {}), size: 1, binary: false, added: null, removed: null, updatedAt, available: true,
});

function setup(workers: WorkerInfo[] = [], storage = new MemoryStorage()) {
  const events: GatewayEventBody[] = [];
  const state = { workers, cards: [] as Card[], files: new Map<string, WorkerFile[]>() };
  const source: DashboardSource = {
    projectRoot: "/x", storage,
    workers: () => state.workers,
    openCards: () => state.cards,
    pullRequests: () => [],
    ledger: () => [],
    scheduleRuns: () => [],
    mcpServers: () => [],
    turns: () => ({ today: 3, maxPerDay: 10 }),
    files: (id) => ({ files: state.files.get(id) ?? [], truncated: false }),
    emit: (e) => { events.push(e); },
  };
  const service = new DashboardService(source, new LandingChecker("/x", async () => ({ code: 128, stdout: "" })));
  return { service, events, state, storage };
}

const failed = (id: string) => worker(id, { state: "failed", endedAt: new Date().toISOString() });
const actor = { userId: "u1", name: "Ann" };

test("archiving hides a task from the default list, keeps it under archived, and emits task.archived with the actor", async () => {
  const { service, events } = setup([worker("a")]);
  await service.load();
  assert.equal(await service.setArchived("t-a", true, actor), true);
  assert.deepEqual((await service.tasks()).map((t) => t.task), []);
  assert.deepEqual((await service.tasks({ archived: true })).map((t) => t.task), ["t-a"]);
  assert.deepEqual(events, [{ type: "task.archived", task: "t-a", archived: true, actor }]);
});

test("archiving an unknown task returns false and emits nothing", async () => {
  const { service, events } = setup([worker("a")]);
  await service.load();
  assert.equal(await service.setArchived("nope", true), false);
  assert.deepEqual(events, []);
});

test("dismissing an item hides it and emits attention.dismissed; a card id is refused as card; an unknown id as unknown", async () => {
  const { service, events } = setup([failed("a")]);
  await service.load();
  const items = await service.attention();
  const item = items.find((i) => i.kind === "failed");
  assert.ok(item);
  assert.equal(await service.dismiss(item.id, actor), "dismissed");
  assert.deepEqual(events, [{ type: "attention.dismissed", id: item.id, actor }]);
  assert.equal((await service.attention()).some((i) => i.id === item.id), false);
  assert.equal(await service.dismiss("card:c1"), "card");
  assert.equal(await service.dismiss("failed:zzz:never"), "unknown");
  assert.equal(events.length, 1);
});

test("artifacts are the declared files of every worker, newest first, capped at 200", async () => {
  const { service, state } = setup([worker("a"), worker("b")]);
  state.files.set("a", [file("old", "2026-11-01T00:00:00Z"), file("plain", "2026-11-20T00:00:00Z", false)]);
  state.files.set("b", [file("new", "2026-11-10T00:00:00Z")]);
  assert.deepEqual(service.artifacts().map((a) => a.file.id), ["new", "old"]);
  assert.deepEqual(service.artifacts({ before: "2026-11-10T00:00:00Z" }).map((a) => a.file.id), ["old"]);
  assert.deepEqual(service.artifacts().map((a) => a.workerId), ["b", "a"]);
  state.files.set("a", Array.from({ length: 300 }, (_, i) => file(`f${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString())));
  assert.equal(service.artifacts({ limit: 500 }).length, 200);
  assert.equal(service.artifacts().length, 50);
});

test("metrics count open, waiting and stuck workers and report cost as an empty list when none was reported", async () => {
  const { service } = setup([
    worker("a"),
    worker("b", { waitingOn: "c1" }),
    worker("c", { stuck: { since: "2026-11-25T00:00:00Z", detail: "x" } as WorkerInfo["stuck"] }),
    failed("d"),
  ]);
  await service.load();
  const m = await service.metrics();
  assert.equal(m.workersOpen, 3);
  assert.equal(m.workersWaiting, 1);
  assert.equal(m.workersStuck, 1);
  assert.equal(m.turnsToday, 3);
  assert.equal(m.maxTurnsPerDay, 10);
  assert.deepEqual(m.costToday, []);
});

test("noteUsage with a cost shows in costToday", async () => {
  const w = worker("a");
  const { service } = setup([w]);
  await service.load();
  const at = new Date().toISOString();
  service.noteUsage(w, { contextUsed: 5 }, at);
  service.noteUsage(w, { cost: { amount: 2, currency: "USD" } }, at);
  assert.deepEqual((await service.metrics()).costToday, [{ amount: 2, currency: "USD" }]);
});

test("dismissals and archives survive a new service on the same storage", async () => {
  const storage = new MemoryStorage();
  const first = setup([failed("a")], storage);
  await first.service.load();
  const item = (await first.service.attention()).find((i) => i.kind === "failed")!;
  await first.service.dismiss(item.id);
  await first.service.setArchived("t-a", true);
  const second = setup([failed("a")], storage);
  await second.service.load();
  assert.equal((await second.service.attention()).some((i) => i.id === item.id), false);
  assert.deepEqual((await second.service.tasks()).map((t) => t.task), []);
});
