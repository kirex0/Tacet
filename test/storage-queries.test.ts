import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, test } from "node:test";
import { UsageLedger } from "../src/dashboard/usage.js";
import { SqliteStorage } from "../src/providers/sqlite.js";
import { MemoryStorage, type StorageProvider } from "../src/providers/storage.js";

const tempDirs: string[] = [];

function makeTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "tacet-storage-queries-"));
  tempDirs.push(dir);
  return join(dir, "events.sqlite");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

const worker = (id = "w1", agent = "claude") => ({
  id,
  taskId: "t1",
  profile: "p",
  agent,
  cwd: "/tmp/work",
  isolated: true,
});

for (const [label, createStorage] of [
  ["MemoryStorage", () => new MemoryStorage()],
  ["SqliteStorage", () => new SqliteStorage(makeTempDbPath())],
] as const) {
  describe(`${label} queries`, () => {
    test("listRecentEvents returns up to limit most recent matching events in ascending seq order", async () => {
      const storage: StorageProvider = createStorage();
      try {
        await storage.appendEvent({ type: "chat.message", from: "human", text: "m1" });
        await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "text", text: "d1" } });
        await storage.appendEvent({ type: "chat.message", from: "conductor", text: "m2" });
        await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "thought", text: "t1" } });
        await storage.appendEvent({ type: "chat.message", from: "human", text: "m3" });
        await storage.appendEvent({ type: "chat.cleared" });

        const recentAll = await storage.listRecentEvents(3);
        assert.deepEqual(
          recentAll.map((e) => e.seq),
          [4, 5, 6],
        );

        const recentChat = await storage.listRecentEvents(2, { types: ["chat.message"] });
        assert.deepEqual(
          recentChat.map((e) => e.seq),
          [3, 5],
        );

        const recentMulti = await storage.listRecentEvents(3, { types: ["chat.message", "chat.cleared"] });
        assert.deepEqual(
          recentMulti.map((e) => e.seq),
          [3, 5, 6],
        );

        const recentAfter = await storage.listRecentEvents(5, { types: ["chat.message"], afterSeq: 1 });
        assert.deepEqual(
          recentAfter.map((e) => e.seq),
          [3, 5],
        );

        assert.deepEqual(await storage.listRecentEvents(0), []);
        assert.deepEqual(await storage.listRecentEvents(5, { types: [] }), []);
      } finally {
        await storage.close?.();
      }
    });

    test("listEventsPage pages forward by afterSeq and filters by types", async () => {
      const storage: StorageProvider = createStorage();
      try {
        for (let i = 1; i <= 7; i++) {
          if (i % 2 === 1) {
            await storage.appendEvent({ type: "chat.message", from: "human", text: `m${i}` });
          } else {
            await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "text", text: `d${i}` } });
          }
        }

        const page1 = await storage.listEventsPage(0, 2, { types: ["chat.message"] });
        assert.deepEqual(
          page1.map((e) => e.seq),
          [1, 3],
        );

        const page2 = await storage.listEventsPage(page1[page1.length - 1]!.seq, 2, { types: ["chat.message"] });
        assert.deepEqual(
          page2.map((e) => e.seq),
          [5, 7],
        );

        const page3 = await storage.listEventsPage(page2[page2.length - 1]!.seq, 2, { types: ["chat.message"] });
        assert.deepEqual(page3, []);

        assert.deepEqual(await storage.listEventsPage(0, 0), []);
        assert.deepEqual(await storage.listEventsPage(0, 10, { types: [] }), []);
      } finally {
        await storage.close?.();
      }
    });

    test("pruneStreamingDeltas deletes only old worker.update text/thought deltas and preserves chat/usage/reports", async () => {
      const storage: StorageProvider = createStorage();
      try {
        await storage.appendEvent({ type: "worker.started", worker: worker() } as never);
        await storage.appendEvent({ type: "chat.message", from: "human", text: "keep me" });
        await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "text", text: "old text 1" } });
        await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "thought", text: "old thought 2" } });
        await storage.appendEvent({
          type: "worker.update",
          workerId: "w1",
          update: { kind: "usage", usage: { cost: { amount: 1.25, currency: "USD" } } },
        });
        await storage.appendEvent({
          type: "worker.update",
          workerId: "w1",
          update: { kind: "tool", toolCallId: "tc1", title: "read" },
        });
        await storage.appendEvent({ type: "worker.report", workerId: "w1", report: { status: "done", summary: "ok", structured: true, at: "2026-12-01T00:00:00Z" } });
        await storage.appendEvent({ type: "chat.cleared" });
        await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "text", text: "new text 3" } });
        await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "thought", text: "new thought 4" } });

        const deleted = await storage.pruneStreamingDeltas!(2);
        assert.equal(deleted, 2);

        const remaining = await storage.listEvents();
        assert.deepEqual(
          remaining.map((e) => e.seq),
          [1, 2, 5, 6, 7, 8, 9, 10],
        );

        const deletedZeroKeep = await storage.pruneStreamingDeltas!(0);
        assert.equal(deletedZeroKeep, 2);

        const afterFullPrune = await storage.listEvents();
        assert.deepEqual(
          afterFullPrune.map((e) => e.seq),
          [1, 2, 5, 6, 7, 8],
        );
      } finally {
        await storage.close?.();
      }
    });
  });
}

test("SqliteStorage migrates pre-migration events table, backfills type, and creates idx_events_type_seq", async () => {
  const dbPath = makeTempDbPath();
  const rawDb = new DatabaseSync(dbPath);
  rawDb.exec(`
    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE docs (collection TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (collection, id));
  `);
  const insertLegacy = rawDb.prepare("INSERT INTO events (at, body) VALUES (?, ?)");
  insertLegacy.run("2026-12-01T00:00:00.000Z", JSON.stringify({ type: "chat.message", from: "human", text: "hi" }));
  insertLegacy.run("2026-12-01T00:00:01.000Z", JSON.stringify({ type: "worker.started", worker: worker() }));
  insertLegacy.run(
    "2026-12-01T00:00:02.000Z",
    JSON.stringify({ type: "worker.update", workerId: "w1", update: { kind: "usage", usage: { cost: { amount: 2, currency: "USD" } } } }),
  );
  rawDb.close();

  const storage = new SqliteStorage(dbPath);
  try {
    await storage.appendEvent({ type: "chat.cleared" });

    const chatEvents = await storage.listRecentEvents(10, { types: ["chat.message", "chat.cleared"] });
    assert.deepEqual(
      chatEvents.map((e) => [e.seq, e.type]),
      [
        [1, "chat.message"],
        [4, "chat.cleared"],
      ],
    );

    const workerEvents = await storage.listEventsPage(0, 10, { types: ["worker.started", "worker.update"] });
    assert.deepEqual(
      workerEvents.map((e) => [e.seq, e.type]),
      [
        [2, "worker.started"],
        [3, "worker.update"],
      ],
    );
  } finally {
    await storage.close();
  }

  const checkDb = new DatabaseSync(dbPath);
  try {
    const columns = checkDb.prepare("PRAGMA table_info(events)").all() as Array<{ name: string }>;
    assert.ok(columns.some((c) => c.name === "type"));

    const rows = checkDb.prepare("SELECT seq, type FROM events ORDER BY seq").all() as Array<{ seq: number; type: string | null }>;
    assert.deepEqual(
      rows.map((r) => [Number(r.seq), r.type]),
      [
        [1, "chat.message"],
        [2, "worker.started"],
        [3, "worker.update"],
        [4, "chat.cleared"],
      ],
    );

    const index = checkDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_events_type_seq'")
      .get() as { name: string } | undefined;
    assert.equal(index?.name, "idx_events_type_seq");
  } finally {
    checkDb.close();
  }
});

test("UsageLedger.load backfills via listEventsPage(cursor, 500) across multiple pages", async () => {
  const storage = new SqliteStorage(makeTempDbPath());
  try {
    await storage.appendEvent({ type: "worker.started", worker: worker("w1", "claude") } as never);
    // Insert >500 matching events so UsageLedger.load must issue multiple 500-event pages.
    for (let i = 0; i < 520; i++) {
      await storage.appendEvent({ type: "chat.delta", text: `c${i}` });
      await storage.appendEvent({
        type: "worker.update",
        workerId: "w1",
        update: { kind: "text", text: `delta-${i}` },
      });
    }
    await storage.appendEvent({
      type: "worker.update",
      workerId: "w1",
      update: { kind: "usage", usage: { cost: { amount: 1.5, currency: "USD" } } },
    });
    await storage.appendEvent({
      type: "worker.update",
      workerId: "w1",
      update: { kind: "usage", usage: { cost: { amount: 3.25, currency: "USD" } } },
    });

    const pageCalls: Array<{ afterSeq: number; limit: number; types?: string[] }> = [];
    const origListEventsPage = storage.listEventsPage.bind(storage);
    storage.listEventsPage = async (afterSeq, limit, options) => {
      pageCalls.push({ afterSeq, limit, types: options?.types });
      return origListEventsPage(afterSeq, limit, options);
    };
    storage.listEvents = async () => {
      throw new Error("UsageLedger.load must not call listEvents()");
    };

    const ledger = new UsageLedger(storage);
    await ledger.load(() => undefined);

    assert.equal(pageCalls.length, 2);
    assert.equal(pageCalls[0]!.afterSeq, 0);
    assert.equal(pageCalls[0]!.limit, 500);
    assert.deepEqual(pageCalls[0]!.types, ["worker.started", "worker.update"]);
    assert.ok(pageCalls[1]!.afterSeq > 0);
    assert.equal(pageCalls[1]!.limit, 500);
    assert.deepEqual(pageCalls[1]!.types, ["worker.started", "worker.update"]);

    const today = new Date().toISOString().slice(0, 10);
    assert.deepEqual(ledger.day(today), [{ amount: 3.25, currency: "USD" }]);
  } finally {
    await storage.close();
  }
});

test("MemoryStorage keeps seq strictly monotonic after pruneStreamingDeltas", async () => {
  const storage = new MemoryStorage();
  const e1 = await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "text", text: "a" } });
  const e2 = await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "text", text: "b" } });
  const e3 = await storage.appendEvent({ type: "chat.message", from: "human", text: "keep" });
  assert.deepEqual([e1.seq, e2.seq, e3.seq], [1, 2, 3]);

  const deleted = await storage.pruneStreamingDeltas(0);
  assert.equal(deleted, 2);

  const e4 = await storage.appendEvent({ type: "chat.message", from: "conductor", text: "after prune" });
  assert.equal(e4.seq, 4);
  assert.ok(e4.seq > e3.seq);
});
