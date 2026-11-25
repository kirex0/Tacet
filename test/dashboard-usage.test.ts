/** The cost ledger: cost incurred per UTC day, agent and currency, from running session totals. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "../src/providers/storage.js";
import { UsageLedger } from "../src/dashboard/usage.js";

const usd = (amount: number) => ({ amount, currency: "USD" });
const none = () => undefined;

test("the first report counts in full and later ones count the increase", async () => {
  const ledger = new UsageLedger(new MemoryStorage());
  await ledger.load(none);
  assert.equal(ledger.note({ workerId: "w1", agent: "claude", cost: usd(1.5), at: "2026-11-25T10:00:00Z" }), 1.5);
  assert.equal(ledger.note({ workerId: "w1", agent: "claude", cost: usd(2), at: "2026-11-25T11:00:00Z" }), 0.5);
  assert.deepEqual(ledger.day("2026-11-25"), [{ amount: 2, currency: "USD" }]);
});

test("a lower total means the session restarted, and it counts in full", async () => {
  const ledger = new UsageLedger(new MemoryStorage());
  await ledger.load(none);
  ledger.note({ workerId: "w1", agent: "claude", cost: usd(3), at: "2026-11-25T10:00:00Z" });
  assert.equal(ledger.note({ workerId: "w1", agent: "claude", cost: usd(0.5), at: "2026-11-25T11:00:00Z" }), 0.5);
  assert.deepEqual(ledger.day("2026-11-25"), [{ amount: 3.5, currency: "USD" }]);
});

test("currencies are kept apart", async () => {
  const ledger = new UsageLedger(new MemoryStorage());
  await ledger.load(none);
  ledger.note({ workerId: "w1", agent: "claude", cost: { amount: 300, currency: "credits" }, at: "2026-11-25T10:00:00Z" });
  ledger.note({ workerId: "w2", agent: "codex", cost: usd(1), at: "2026-11-25T10:00:00Z" });
  assert.deepEqual(ledger.day("2026-11-25"), [
    { amount: 300, currency: "credits" },
    { amount: 1, currency: "USD" },
  ].sort((a, b) => (a.currency < b.currency ? -1 : 1)));
});

test("cost lands on the UTC day it was reported", async () => {
  const ledger = new UsageLedger(new MemoryStorage());
  await ledger.load(none);
  ledger.note({ workerId: "w1", agent: "claude", cost: usd(1), at: "2026-11-24T23:59:00Z" });
  ledger.note({ workerId: "w1", agent: "claude", cost: usd(1.75), at: "2026-11-25T00:01:00Z" });
  assert.deepEqual(ledger.day("2026-11-24"), [usd(1)]);
  assert.deepEqual(ledger.day("2026-11-25"), [usd(0.75)]);
});

test("with nothing stored, load rebuilds from the event log once", async () => {
  const storage = new MemoryStorage();
  const worker = { id: "w1", taskId: "t1", profile: "p", agent: "claude", cwd: "/x", isolated: true };
  await storage.appendEvent({ type: "worker.started", worker } as never);
  await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "usage", usage: { cost: usd(1) } } } as never);
  await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "usage", usage: { cost: usd(2.5) } } } as never);
  await storage.appendEvent({ type: "worker.update", workerId: "w9", update: { kind: "usage", usage: { cost: usd(4) } } } as never);
  const today = new Date().toISOString().slice(0, 10);

  const ledger = new UsageLedger(storage);
  await ledger.load((id) => (id === "w9" ? "codex" : undefined));
  assert.deepEqual(ledger.day(today), [usd(6.5)]);

  await storage.appendEvent({ type: "worker.update", workerId: "w1", update: { kind: "usage", usage: { cost: usd(10) } } } as never);
  const again = new UsageLedger(storage);
  await again.load(none);
  assert.deepEqual(again.day(today), [usd(6.5)]);
  // The stored running totals carry on, so the next report counts only its increase.
  assert.equal(again.note({ workerId: "w1", agent: "claude", cost: usd(3), at: `${today}T12:00:00Z` }), 0.5);
});

test("a day with no reports is an empty list", async () => {
  const ledger = new UsageLedger(new MemoryStorage());
  await ledger.load(none);
  assert.deepEqual(ledger.day("2026-11-25"), []);
});
