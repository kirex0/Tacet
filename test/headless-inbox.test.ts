/**
 * The headless conductor's inbox: typed items that survive a restart, a delivery cursor that only moves when the
 * host proves it received something, worker_wait, and what happens to worker questions when nobody is listening.
 */
import assert from "node:assert/strict";
import { after, before, afterEach, test } from "node:test";
import { composeTurn } from "../src/conductor/briefs.js";
import type { Gateway } from "../src/gateway.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { callTool, conductor, HeldAdapter, makeRepo, removeRepo, sleep, startGateway, until } from "./fixtures/headless.js";

let repo: string;
const open: Gateway[] = [];
const track = async (...args: Parameters<typeof startGateway>) => {
  const rig = await startGateway(...args);
  open.push(rig.gateway);
  return rig;
};

before(() => {
  repo = makeRepo();
});
afterEach(async () => {
  for (const gateway of open.splice(0)) await gateway.shutdown();
});
after(() => removeRepo(repo));

const tool = (gateway: Gateway, name: string, args: Record<string, unknown> = {}) => gateway.handleTool(conductor, name, args) as Promise<any>;
const start = async (gateway: Gateway, task: string) => ((await tool(gateway, "worker_start", { task, brief: `do ${task}` })) as { worker_id: string }).worker_id;

test("worker reports and questions become typed inbox items, and are stored", async () => {
  const { gateway, storage } = await track(repo);
  const id = await start(gateway, "T-1");
  await until(async () => (await tool(gateway, "inbox_read", { after_seq: 0 })).events.length > 0, "a report");

  const { events } = await tool(gateway, "inbox_read", { after_seq: 0 });
  assert.equal(events[0].kind, "worker_report");
  assert.equal(events[0].workerId, id);
  assert.equal(events[0].taskId, "T-1");
  assert.equal(events[0].seq, 1);
  assert.match(events[0].text, /finished/);

  await gateway.shutdown();
  const stored = await storage.list<{ seq: number; kind: string }>("inbox");
  assert.deepEqual(stored.map((i) => [i.seq, i.kind]), [[1, "worker_report"]]);
});

test("the inbox and its numbering are restored when the gateway starts again", async () => {
  const storage = new MemoryStorage();
  const first = await startGateway(repo, { storage });
  await start(first.gateway, "T-1");
  await until(() => first.gateway.isQuiet(), "the worker to finish");
  await sleep(30);
  await first.gateway.shutdown();

  const second = await track(repo, { storage });
  assert.equal((await tool(second.gateway, "inbox_read", { after_seq: 0 })).events.length, 1);
  await start(second.gateway, "T-2");
  await until(async () => (await tool(second.gateway, "inbox_read", { after_seq: 0 })).events.length === 2, "a second report");
  assert.deepEqual((await tool(second.gateway, "inbox_read", { after_seq: 0 })).events.map((e: { seq: number }) => e.seq), [1, 2]);
});

test("the inbox keeps only the newest 500 items", async () => {
  const { gateway, storage } = await track(repo);
  const inbox = (gateway as unknown as { headless: { inbox: { append(item: { kind: "system"; text: string }): unknown; flush(): Promise<unknown> } } }).headless.inbox;
  for (let i = 0; i < 505; i += 1) inbox.append({ kind: "system", text: `n${i}` });
  await inbox.flush();
  const kept = await storage.list<{ seq: number }>("inbox");
  assert.equal(kept.length, 500);
  assert.equal(Math.min(...kept.map((i) => i.seq)), 6);
  assert.equal((await tool(gateway, "inbox_read", { after_seq: 0, limit: 200 })).events[0].seq, 6);
});

test("native rendering of a system message is the same with or without its kind", () => {
  const plain = composeTurn([{ from: "system", text: "hello" }], false);
  const typed = composeTurn([{ from: "system", kind: "overlap", workerId: "w1", taskId: "T", text: "hello" }], false);
  assert.equal(typed, plain);
  assert.equal(plain, "New messages:\n[tacet] hello");
});

test("an overlap is an inbox item with the worker's id and task", async () => {
  const { gateway } = await track(repo);
  const internal = gateway as unknown as { toConductor(item: object): void };
  internal.toConductor({ from: "system", kind: "overlap", workerId: "w9", taskId: "T-9", text: "w9 and w8 share app.txt" });
  const { events } = await tool(gateway, "inbox_read", { after_seq: 0 });
  assert.deepEqual([events[0].kind, events[0].workerId, events[0].taskId], ["overlap", "w9", "T-9"]);
});

test("a gateway cannot be both headless and have a conductor", async () => {
  await assert.rejects(startGateway(repo, { conductorProfile: "alpha" }), /headless gateway has no conductor/);
});

test("a gateway without a conductor that is not headless is unchanged", async () => {
  const { gateway } = await track(repo, { headless: false });
  assert.equal((await gateway.snapshot()).mode, "native");
  await assert.rejects(tool(gateway, "worker_wait"), /only available on a headless gateway/);
  await assert.rejects(tool(gateway, "tacet_status"), /only available on a headless gateway/);
  const id = await start(gateway, "T-1");
  await until(() => gateway.isQuiet(), "the worker to finish");
  assert.equal((await gateway.listWorkers()).length, 1);
  assert.ok(id);
  const headless = await track(repo);
  assert.equal((await headless.gateway.snapshot()).mode, "headless");
});

// ---- the cursor ----------------------------------------------------------------

test("an item counts as delivered only when a later call presents its position", async () => {
  const storage = new MemoryStorage();
  const { gateway } = await track(repo, { storage });
  const first = gateway.registerConductor();
  assert.equal(first.cursor, 0);

  await start(gateway, "T-1");
  const got = await tool(gateway, "worker_wait", { timeout_seconds: 5 });
  assert.equal(got.events.length, 1);
  assert.equal(got.cursor, 0, "returning an item does not mark it delivered");

  // The host's reload lost the answer: the next session starts from the same cursor and gets the item again.
  const again = gateway.registerConductor();
  assert.equal(again.cursor, 0);
  assert.equal((await tool(gateway, "inbox_read")).events.length, 1);
  assert.equal((await tool(gateway, "inbox_read")).events.length, 1, "reading from the cursor does not advance it");

  // It arrived this time: asking for what comes after it proves that.
  const seq = got.events[0].seq;
  await start(gateway, "T-2");
  await until(async () => (await tool(gateway, "inbox_read", { after_seq: 0 })).events.length === 2, "a second report");
  const next = await tool(gateway, "worker_wait", { after_seq: seq, timeout_seconds: 5 });
  assert.equal(next.cursor, seq);
  assert.deepEqual(next.events.map((e: { seq: number }) => e.seq), [2]);
  assert.equal(gateway.registerConductor().cursor, seq);

  // The cursor was stored: a restarted gateway hands the same one out, and starts from it.
  await gateway.shutdown();
  const restarted = await track(repo, { storage });
  assert.equal(restarted.gateway.registerConductor().cursor, seq);
  assert.deepEqual((await tool(restarted.gateway, "inbox_read")).events.map((e: { seq: number }) => e.seq), [2]);
  // History is still there for a caller that asks for it.
  assert.equal((await tool(restarted.gateway, "inbox_read", { after_seq: 0, limit: 1 })).events.length, 1);
});

test("an acknowledgement never goes backwards or past the newest item", async () => {
  const { gateway } = await track(repo);
  const inbox = (gateway as unknown as { headless: { inbox: { append(item: { kind: "system"; text: string }): unknown } } }).headless.inbox;
  inbox.append({ kind: "system", text: "a" });
  inbox.append({ kind: "system", text: "b" });
  assert.equal((await tool(gateway, "inbox_read", { after_seq: 99 })).cursor, 2);
  assert.equal((await tool(gateway, "inbox_read", { after_seq: 1 })).cursor, 2);
});

// ---- worker_wait -----------------------------------------------------------------

test("worker_wait checks its arguments and names the field", async () => {
  const { gateway } = await track(repo);
  await assert.rejects(tool(gateway, "worker_wait", { timeout_seconds: 0 }), /"timeout_seconds" must be a whole number from 1 to 180/);
  await assert.rejects(tool(gateway, "worker_wait", { timeout_seconds: 181 }), /"timeout_seconds"/);
  await assert.rejects(tool(gateway, "worker_wait", { after_seq: -1 }), /"after_seq"/);
  await assert.rejects(tool(gateway, "worker_wait", { worker_ids: "w1" }), /"worker_ids" must be a list/);
  await assert.rejects(tool(gateway, "worker_wait", { worker_ids: ["nope"] }), /"worker_ids" names "nope"/);
  await assert.rejects(tool(gateway, "inbox_read", { limit: 0 }), /"limit"/);
});

test("worker_wait times out normally, and says who is attached", async () => {
  const { gateway, adapter } = await track(repo);
  adapter.hold();
  gateway.registerConductor();
  gateway.registerConductor();
  const id = await start(gateway, "T-1");
  const began = Date.now();
  const result = await tool(gateway, "worker_wait", { timeout_seconds: 1 });
  assert.ok(Date.now() - began >= 900);
  assert.equal(result.timed_out, true);
  assert.deepEqual(result.events, []);
  assert.equal(result.active_conductors, 2);
  assert.match(result.note, /2 MCP hosts/);
  assert.equal(result.gui_url, gateway.url);
  assert.doesNotMatch(JSON.stringify(result), /\/auth\//);
  assert.equal(result.workers[0].worker_id, id);
  adapter.letGo();
});

test("simultaneous finishes arrive in one response, and a filter wakes only for its workers", async () => {
  const { gateway, adapter } = await track(repo);
  adapter.hold();
  const a = await start(gateway, "T-1");
  const b = await start(gateway, "T-2");

  const onlyA = tool(gateway, "worker_wait", { worker_ids: [a], timeout_seconds: 5 });
  const both = tool(gateway, "worker_wait", { timeout_seconds: 5 });
  adapter.letGo();
  const together = await both;
  assert.equal(together.timed_out, false);
  assert.deepEqual(together.events.map((e: { workerId: string }) => e.workerId).sort(), [a, b].sort());
  const filtered = await onlyA;
  assert.deepEqual(filtered.events.map((e: { workerId: string }) => e.workerId), [a]);
});

test("worker_wait returns at once when unread items exist", async () => {
  const { gateway } = await track(repo);
  await start(gateway, "T-1");
  await until(async () => (await tool(gateway, "inbox_read", { after_seq: 0 })).events.length > 0, "a report");
  const began = Date.now();
  const result = await tool(gateway, "worker_wait", { timeout_seconds: 30 });
  assert.ok(Date.now() - began < 1000);
  assert.equal(result.events.length, 1);
});

test("worker_wait does not sit idle on workers that have nothing more to say", async () => {
  const { gateway } = await track(repo);
  const id = await start(gateway, "T-1");
  await until(async () => (await tool(gateway, "inbox_read", { after_seq: 0 })).events.length > 0, "a report");
  await until(() => gateway.isQuiet(), "the worker to go idle");
  const seq = (await tool(gateway, "inbox_read", { after_seq: 0 })).latest_seq;

  const began = Date.now();
  const idle = await tool(gateway, "worker_wait", { worker_ids: [id], after_seq: seq, timeout_seconds: 30 });
  assert.ok(Date.now() - began < 1000);
  assert.equal(idle.timed_out, false);
  assert.deepEqual(idle.events, []);
  assert.match(idle.note, /nothing more will arrive/);

  await tool(gateway, "worker_stop", { worker_id: id });
  const stopped = await tool(gateway, "worker_wait", { worker_ids: [id], after_seq: (await tool(gateway, "inbox_read")).latest_seq, timeout_seconds: 30 });
  assert.equal(stopped.timed_out, false);
});

test("a wait ends when its caller goes away", async () => {
  const { gateway, adapter } = await track(repo);
  adapter.hold();
  await start(gateway, "T-1");
  const gone = new AbortController();
  const waiting = gateway.handleTool(conductor, "worker_wait", { timeout_seconds: 60 }, gone.signal) as Promise<any>;
  await sleep(50);
  const began = Date.now();
  gone.abort();
  const result = await waiting;
  assert.ok(Date.now() - began < 500);
  assert.equal(result.timed_out, true);
  adapter.letGo();
});

// ---- questions when nobody is listening ---------------------------------------------

const ask = (gateway: Gateway, workerId: string, category = "other") =>
  gateway.handleTool({ role: "worker", workerId }, "ask", { question: "Which port?", category, options: ["80", "8080"] }) as Promise<{ question_id: string }>;
const cardsOf = (gateway: Gateway) => gateway.listCards().filter((c) => c.kind === "question");

test("with no bridge attached a question becomes a card at once", async () => {
  const { gateway, adapter } = await track(repo);
  adapter.hold();
  const id = await start(gateway, "T-1");
  await ask(gateway, id);
  assert.equal(cardsOf(gateway).length, 1);
  const { events } = await tool(gateway, "inbox_read", { after_seq: 0 });
  assert.deepEqual(events.map((e: { kind: string }) => e.kind), ["card_opened"]);
  assert.equal(events[0].data.cardKind, "question");
  adapter.letGo();
});

test("a question in an always-human category is a card even with a bridge attached", async () => {
  const { gateway, adapter } = await track(repo);
  adapter.hold();
  gateway.registerConductor();
  const id = await start(gateway, "T-1");
  await ask(gateway, id, "scope");
  assert.equal(cardsOf(gateway).length, 1);
  adapter.letGo();
});

test("with a bridge attached a question goes to the inbox, and becomes a card if unanswered", async () => {
  const { gateway, adapter } = await track(repo, { headlessQuestionFallbackSeconds: 1 });
  adapter.hold();
  gateway.registerConductor();
  const id = await start(gateway, "T-1");
  const { question_id } = await ask(gateway, id);
  assert.equal(cardsOf(gateway).length, 0);
  const asked = (await tool(gateway, "inbox_read", { after_seq: 0 })).events[0];
  assert.equal(asked.kind, "worker_question");
  assert.equal(asked.questionId, question_id);
  assert.deepEqual(asked.data.options, ["80", "8080"]);

  await until(() => cardsOf(gateway).length === 1, "the fallback card", 3000);
  const kinds = (await tool(gateway, "inbox_read", { after_seq: 0 })).events.map((e: { kind: string }) => e.kind);
  assert.deepEqual(kinds, ["worker_question", "card_opened"]);
  adapter.letGo();
});

test("answering or escalating a routed question stops its fallback timer", async () => {
  const { gateway, adapter } = await track(repo, { headlessQuestionFallbackSeconds: 1.5 });
  adapter.hold();
  gateway.registerConductor();
  const id = await start(gateway, "T-1");
  const answered = await ask(gateway, id);
  await tool(gateway, "question_answer", { question_id: answered.question_id, answer: "8080" });
  const id2 = await start(gateway, "T-2");
  const escalated = await ask(gateway, id2);
  const { card } = await tool(gateway, "question_escalate", { question_id: escalated.question_id });
  await sleep(2000);
  assert.deepEqual(cardsOf(gateway).map((c) => c.id), [card], "only the escalated question has a card");
  adapter.letGo();
});

test("when the last bridge releases, its open questions go to the human", async () => {
  const { gateway, adapter } = await track(repo, { headlessQuestionFallbackSeconds: 60 });
  adapter.hold();
  const a = gateway.registerConductor();
  const b = gateway.registerConductor();
  const id = await start(gateway, "T-1");
  await ask(gateway, id);
  const lease = (token: string) => (gateway as unknown as { headless: { release(t: string): boolean } }).headless.release(token);
  lease(a.token);
  assert.equal(cardsOf(gateway).length, 0, "another bridge is still attached");
  lease(b.token);
  assert.equal(cardsOf(gateway).length, 1);
  adapter.letGo();
});

test("a bridge that stops heartbeating expires, and its questions and token go with it", async () => {
  const { gateway, adapter } = await track(repo, { headlessLeaseTtlMs: 1500, headlessQuestionFallbackSeconds: 60 });
  adapter.hold();
  const lease = gateway.registerConductor();
  // The bridge heartbeats while the worker starts and asks, however long a slow machine takes over that; then it goes quiet.
  const headless = (gateway as unknown as { headless: { heartbeat(t: string, l: string): string } }).headless;
  const beating = setInterval(() => headless.heartbeat(lease.token, lease.leaseId), 200);
  try {
    const id = await start(gateway, "T-1");
    await ask(gateway, id);
    assert.equal((await callTool(gateway, lease.token, "tacet_status")).ok, true);
    assert.equal(cardsOf(gateway).length, 0);
  } finally {
    clearInterval(beating);
  }

  await until(() => cardsOf(gateway).length === 1, "the lease to expire", 10_000);
  const after = await callTool(gateway, lease.token, "tacet_status");
  assert.deepEqual([after.ok, after.error], [false, "unknown token"]);
  adapter.letGo();
});

test("heartbeats keep a lease alive", async () => {
  const { gateway } = await track(repo, { headlessLeaseTtlMs: 1500 });
  const lease = gateway.registerConductor();
  const headless = (gateway as unknown as { headless: { heartbeat(t: string, l: string): string } }).headless;
  for (let i = 0; i < 5; i += 1) {
    await sleep(250);
    assert.equal(headless.heartbeat(lease.token, lease.leaseId), "ok");
  }
  assert.equal((await tool(gateway, "tacet_status")).active_conductors, 1);
});

test("tacet_status gives the bare address, the cards and what is unread", async () => {
  const { gateway, adapter } = await track(repo);
  adapter.hold();
  gateway.registerConductor();
  const id = await start(gateway, "T-1");
  await ask(gateway, id, "scope");
  const status = await tool(gateway, "tacet_status");
  assert.equal(status.mode, "headless");
  assert.equal(status.gui_url, gateway.url);
  assert.equal(status.active_conductors, 1);
  assert.equal(status.open_cards.length, 1);
  assert.equal(status.unread, 1);
  assert.equal(status.workers[0].worker_id, id);
  assert.doesNotMatch(JSON.stringify(status), /\/auth\//);
  adapter.letGo();
});

test("a card the host cannot answer is announced as card_opened", async () => {
  const { gateway } = await track(repo);
  const { pending_card } = await tool(gateway, "rule_set", { text: "x", scope: "all", kind: "instruction" });
  const event = (await tool(gateway, "inbox_read", { after_seq: 0 })).events.find((e: { kind: string }) => e.kind === "card_opened");
  assert.equal(event.cardId, pending_card);
  assert.equal(event.data.cardKind, "rule");
});

test("a held tool call reaches the gateway through HTTP with the conductor token", async () => {
  const { gateway } = await track(repo);
  const lease = gateway.registerConductor();
  const status = await callTool(gateway, lease.token, "worker_wait", { timeout_seconds: 1 });
  assert.equal(status.ok, true);
  assert.equal(status.result.timed_out, true);
});
