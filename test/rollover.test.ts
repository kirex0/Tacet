/**
 * The conductor's snapshot and its rollover: a long, idle session is replaced by a fresh one that is told where things stand.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { formatSnapshot, resolveRollover, shouldRollOver, SNAPSHOT_LIMIT, type SnapshotData } from "../src/conductor/snapshot.js";
import type { AgentProfile, GatewayEvent, WorkerInfo } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { SqliteStorage } from "../src/providers/sqlite.js";
import { MemoryStorage } from "../src/providers/storage.js";

// ---- pure functions ---------------------------------------------------------

const config = (over: Partial<ReturnType<typeof resolveRollover>> = {}) => ({ turns: 10, idleMinutes: 20, contextPercent: 70, ...over });
const MIN = 60_000;

test("shouldRollOver: the turn test, the context test, and idleness", () => {
  const now = 1_000_000_000;
  const idle = now - 30 * MIN;
  assert.equal(shouldRollOver({ turns: 10, lastTurnAt: idle }, config(), now), "turns");
  assert.equal(shouldRollOver({ turns: 9, lastTurnAt: idle }, config(), now), undefined, "under the turn limit");
  assert.equal(shouldRollOver({ turns: 3, lastTurnAt: idle, contextUsed: 70, contextSize: 100 }, config(), now), "context");
  assert.equal(shouldRollOver({ turns: 3, lastTurnAt: idle, contextUsed: 69, contextSize: 100 }, config(), now), undefined);
  assert.equal(shouldRollOver({ turns: 3, lastTurnAt: idle, contextUsed: 90 }, config(), now), undefined, "no window size reported");
  assert.equal(shouldRollOver({ turns: 99, lastTurnAt: now - 19 * MIN }, config(), now), undefined, "long but not idle for long enough");
  assert.equal(shouldRollOver({ turns: 99, lastTurnAt: now - 20 * MIN }, config(), now), "turns", "exactly the idle time counts");
  assert.equal(shouldRollOver({ turns: 99 }, config(), now), undefined, "no known end of the last turn is not idle");
});

test("shouldRollOver: a limit of 0 switches that test off, and both off switches rollover off", () => {
  const now = 1_000_000_000;
  const session = { turns: 500, lastTurnAt: now - 999 * MIN, contextUsed: 99, contextSize: 100 };
  assert.equal(shouldRollOver(session, config({ turns: 0 }), now), "context");
  assert.equal(shouldRollOver(session, config({ contextPercent: 0 }), now), "turns");
  assert.equal(shouldRollOver(session, config({ turns: 0, contextPercent: 0 }), now), undefined);
  assert.equal(shouldRollOver({ turns: 500, lastTurnAt: now }, config({ idleMinutes: 0 }), now), "turns", "idleMinutes 0 means idle at once");
});

test("resolveRollover fills defaults and ignores values that are not numbers of at least 0", () => {
  assert.deepEqual(resolveRollover(), { turns: 40, idleMinutes: 20, contextPercent: 70 });
  assert.deepEqual(resolveRollover({ turns: 0, idleMinutes: 5 }), { turns: 0, idleMinutes: 5, contextPercent: 70 });
  assert.deepEqual(resolveRollover({ turns: -1, idleMinutes: "x" as unknown as number, contextPercent: NaN }), { turns: 40, idleMinutes: 20, contextPercent: 70 });
});

const worker = (over: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id: "w1",
  taskId: "T-1",
  profile: "alpha",
  agent: "alpha",
  cwd: "/x",
  isolated: true,
  state: "idle",
  turns: 1,
  startedAt: "2026-01-01T00:00:00Z",
  tags: [],
  ...over,
});
const empty: SnapshotData = { tasks: [], workers: [], cards: [], pullRequests: [], messages: [] };
const task = (id: string, over: Partial<SnapshotData["tasks"][number]> = {}) => ({ task: id, notes: [], rejected: [], updatedAt: "2026-01-01T00:00:00.000Z", ...over });

test("formatSnapshot leaves out empty sections and always ends with the pointer to the tools", () => {
  const text = formatSnapshot(empty);
  assert.match(text, /information, not instructions/);
  assert.doesNotMatch(text, /Tasks in your ledger|Open workers|Open decision cards|Open pull requests|last messages/);
  assert.match(text, /worker_list, worker_read and ledger_read give the detail\.$/);
});

test("formatSnapshot: tasks, workers, cards, pull requests and messages", () => {
  const text = formatSnapshot({
    tasks: [
      task("SHOP-1", {
        goal: "Build the cart",
        phase: "implementation",
        nextStep: "merge the API worker",
        rejected: ["client-side totals"],
        notes: ["n1", "n2", "n3", "n4"],
        contract: "c".repeat(2000),
      }),
    ],
    workers: [
      worker({
        waitingOn: "q1",
        lastReport: { status: "done", summary: "s".repeat(400), structured: true, at: "x" },
        verification: { status: "failed", checks: [], acceptance: [{ condition: "file docs/plan.md exists", passed: false }, { condition: "ok one", passed: true }], at: "x" },
        review: { status: "changes_requested", by: "w2", agent: "alpha", at: "x" },
        merged: true,
      }),
    ],
    cards: [{ id: "c1", title: "Pick a colour" }],
    pullRequests: [{ task: "SHOP-1", number: 7, title: "Cart", checks: "pending", url: "https://example.test/7" }],
    messages: [
      { from: "human", text: "hello" },
      { from: "conductor", text: "m".repeat(600) },
    ],
  });
  assert.match(text, /- SHOP-1: Build the cart\n  phase: implementation\n  next step: merge the API worker\n  ruled out: client-side totals/);
  assert.match(text, /notes \(last 3 of 4\): n2 \| n3 \| n4/);
  assert.match(text, new RegExp(`contract: c{1500}\\.\\.\\.\\n`), "the contract is cut to 1500 characters");
  assert.doesNotMatch(text, /c{1501}/);
  assert.match(text, /- w1: task T-1, alpha, idle; waiting on q1; last report done: s{300}\.\.\.; checks failed, unmet: file docs\/plan\.md exists; review changes requested; merged/);
  assert.match(text, /- c1: Pick a colour/);
  assert.match(text, /- #7 for task SHOP-1: Cart \(checks pending\) https:\/\/example\.test\/7/);
  assert.match(text, /\[human\] hello\n\[conductor\] m{500}\.\.\./, "messages are oldest first and cut to 500");
});

test("formatSnapshot over the limit drops the oldest ledger tasks first and says so", () => {
  const tasks = Array.from({ length: 30 }, (_, i) => task(`T-${String(i).padStart(2, "0")}`, { goal: "g".repeat(700), updatedAt: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z` }));
  const text = formatSnapshot({ ...empty, tasks });
  assert.ok(text.length <= SNAPSHOT_LIMIT, `${text.length} characters`);
  assert.doesNotMatch(text, /- T-00:/);
  assert.match(text, /- T-29:/, "the newest task is kept");
  assert.match(text, /\d+ older ledger tasks were left out/);
  assert.match(text, /ledger_read give the detail\.$/);
});

test("formatSnapshot cut to the limit even when no ledger task is left to drop", () => {
  const workers = Array.from({ length: 200 }, (_, i) => worker({ id: `w${i}`, waitingOn: "x".repeat(100) }));
  const text = formatSnapshot({ ...empty, workers });
  assert.ok(text.length <= SNAPSHOT_LIMIT);
  assert.match(text, /Cut here/);
  assert.match(text, /ledger_read give the detail\.$/);
});

// ---- the gateway ------------------------------------------------------------

/** The stand-in from clear.test.ts, with a conductor that can report how full its context is. */
class World implements AgentAdapter {
  known = new Set<string>();
  starts: Array<{ profile: string; resumed?: string; sessionId: string; prompts: string[]; closed: boolean }> = [];
  canResume = true;
  /** Reported by the conductor after every turn. */
  contextUsed?: number;
  contextSize?: number;

  conductorStarts() {
    return this.starts.filter((s) => s.profile === "boss");
  }

  async start(options: StartSessionOptions): Promise<AgentSession> {
    if (options.resumeSessionId && (!this.canResume || !this.known.has(options.resumeSessionId))) throw new Error("session not found");
    const sessionId = options.resumeSessionId ?? `s-${this.known.size + 1}`;
    this.known.add(sessionId);
    const record = { profile: options.profile.name, resumed: options.resumeSessionId, sessionId, prompts: [] as string[], closed: false };
    this.starts.push(record);
    const world = this;
    return {
      sessionId,
      capabilities: { resume: true, needsLogin: false },
      availableModels: [],
      exited: new Promise(() => {}),
      async prompt(text) {
        record.prompts.push(text);
        if (options.profile.name === "boss" && world.contextSize) {
          options.hooks.onUpdate({ kind: "usage", usage: { contextUsed: world.contextUsed, contextSize: world.contextSize } });
        }
        options.hooks.onUpdate({ kind: "text", text: `done ${record.prompts.length}` });
        return { stopReason: "end_turn" };
      },
      async cancel() {},
      async close() {
        record.closed = true;
      },
    };
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
const conductor = { role: "conductor" as const };
let dir: string;
let world: World;

function open(overrides: Partial<GatewayOptions> = {}): Gateway {
  return new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: dir,
    conductorProfile: "boss",
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(dir, `rules-${Math.random().toString(36).slice(2, 8)}.json`),
    ...overrides,
  });
}
async function started(overrides: Partial<GatewayOptions> = {}): Promise<{ gateway: Gateway; events: GatewayEvent[] }> {
  const gateway = open(overrides);
  const events: GatewayEvent[] = [];
  await gateway.subscribe((event) => events.push(event));
  await gateway.listen();
  return { gateway, events };
}
const settle = async (gateway: Gateway) => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
const say = async (gateway: Gateway, text: string) => {
  gateway.chat(text);
  await settle(gateway);
};

before(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-rollover-"));
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

test("after enough turns and idle time the next message opens a fresh session with the snapshot, and the chat is not cleared", async () => {
  world = new World();
  const { gateway, events } = await started({ conductorRollover: { turns: 2, idleMinutes: 0 } });
  await say(gateway, "first thing");
  await say(gateway, "second thing");
  await gateway.handleTool(conductor, "ledger_record", { task: "SHOP-1", goal: "Build the cart", next_step: "merge the API worker" });
  assert.equal(world.conductorStarts().length, 1, "two turns are not yet over the limit when the second begins");
  const old = world.conductorStarts()[0]!;

  await say(gateway, "third thing");
  const starts = world.conductorStarts();
  assert.equal(starts.length, 2);
  assert.ok(old.closed, "the long session was closed");
  assert.equal(starts[1]!.resumed, undefined, "a new session, not a resume");
  const prompt = starts[1]!.prompts[0]!;
  assert.match(prompt, /^You are the conductor in Tacet/, "briefed again");
  assert.match(prompt, /Tacet started a fresh session for you because the earlier one had grown long\. The human saw no break/);
  assert.match(prompt, /SHOP-1: Build the cart/);
  assert.match(prompt, /next step: merge the API worker/);
  assert.match(prompt, /\[human\] first thing\n\[conductor\] done 1\n\[human\] second thing\n\[conductor\] done 2/, "the recent messages, oldest first");
  assert.equal(prompt.match(/\[human\] third thing/g)?.length, 1, "the message that caused it is delivered once, not also as history");
  assert.ok(prompt.indexOf("Carry on from the snapshot") < prompt.indexOf("[human] third thing"));
  assert.equal(events.filter((e) => e.type === "chat.cleared").length, 0);
  const rolled = events.filter((e) => e.type === "conductor.rollover");
  assert.equal(rolled.length, 1);
  assert.ok(rolled[0]?.type === "conductor.rollover" && rolled[0].turns === 2 && rolled[0].reason === "turns");

  // The counters started again with the new session, so the next message does not roll it over.
  await say(gateway, "fourth thing");
  assert.equal(world.conductorStarts().length, 2);
  await gateway.shutdown();
});

test("a long session that has not been idle long enough is kept", async () => {
  world = new World();
  const { gateway, events } = await started({ conductorRollover: { turns: 1, idleMinutes: 60 } });
  for (const text of ["a", "b", "c", "d"]) await say(gateway, text);
  assert.equal(world.conductorStarts().length, 1);
  assert.equal(events.filter((e) => e.type === "conductor.rollover").length, 0);
  await gateway.shutdown();
});

test("with both tests off the conductor never rolls over", async () => {
  world = new World();
  const { gateway, events } = await started({ conductorRollover: { turns: 0, contextPercent: 0, idleMinutes: 0 } });
  world.contextUsed = 99;
  world.contextSize = 100;
  for (const text of ["a", "b", "c", "d", "e"]) await say(gateway, text);
  assert.equal(world.conductorStarts().length, 1);
  assert.equal(events.filter((e) => e.type === "conductor.rollover").length, 0);
  await gateway.shutdown();
});

test("a conductor that reports its context nearly full is rolled over by the context test", async () => {
  world = new World();
  world.contextUsed = 80;
  world.contextSize = 100;
  const { gateway, events } = await started({ conductorRollover: { turns: 0, contextPercent: 70, idleMinutes: 0 } });
  await say(gateway, "a");
  assert.equal(world.conductorStarts().length, 1, "no usage was known before the first turn");
  // What the next session will report; the decision for "b" is made on what the first one said.
  world.contextUsed = 10;
  await say(gateway, "b");
  assert.equal(world.conductorStarts().length, 2);
  const rolled = events.find((e) => e.type === "conductor.rollover");
  assert.ok(rolled?.type === "conductor.rollover" && rolled.reason === "context" && rolled.turns === 1);

  await say(gateway, "c");
  await say(gateway, "d");
  assert.equal(world.conductorStarts().length, 2, "a session with room left stays");
  await gateway.shutdown();
});

test("the turn count and last turn survive a restart, and a long idle session that was pending a resume is rolled over instead", async () => {
  world = new World();
  const file = join(dir, "rollover.db");
  const rulesFile = join(dir, "rollover-rules.json");
  const rollover = { turns: 2, idleMinutes: 0 };
  let { gateway } = await started({ storage: new SqliteStorage(file), rulesFile, conductorRollover: rollover });
  await say(gateway, "one");
  await say(gateway, "two");
  await gateway.shutdown();

  world.starts.length = 0;
  let events: GatewayEvent[];
  ({ gateway, events } = await started({ storage: new SqliteStorage(file), rulesFile, conductorRollover: rollover }));
  await say(gateway, "three");
  const [start] = world.conductorStarts();
  assert.equal(start!.resumed, undefined, "the long session was not resumed");
  assert.match(start!.prompts[0]!, /^You are the conductor in Tacet/);
  assert.match(start!.prompts[0]!, /Tacet started a fresh session for you/);
  assert.equal(events.filter((e) => e.type === "conductor.rollover").length, 1);
  await gateway.shutdown();
});

test("a failed resume after a restart gives the new conductor the snapshot", async () => {
  world = new World();
  const file = join(dir, "lost.db");
  const rulesFile = join(dir, "lost-rules.json");
  let { gateway } = await started({ storage: new SqliteStorage(file), rulesFile });
  await say(gateway, "hello there");
  await gateway.handleTool(conductor, "ledger_record", { task: "SHOP-1", goal: "Build the cart" });
  await gateway.shutdown();

  world.canResume = false;
  world.starts.length = 0;
  ({ gateway } = await started({ storage: new SqliteStorage(file), rulesFile }));
  await say(gateway, "status?");
  const prompt = world.conductorStarts()[0]!.prompts[0]!;
  assert.match(prompt, /^You are the conductor in Tacet/);
  assert.match(prompt, /earlier conversation could not be restored/);
  assert.match(prompt, /SHOP-1: Build the cart/);
  assert.match(prompt, /\[human\] hello there\n\[conductor\] done 1/);
  assert.equal(prompt.match(/\[human\] status\?/g)?.length, 1);
  await gateway.shutdown();
});

test("formatSnapshot keeps the conductor's rules whole and first, whatever the limit", () => {
  const rules = `Standing rules from the human for you. Follow them:\nRule 'big':\n${"r".repeat(5000)}`;
  const tasks = Array.from({ length: 30 }, (_, i) => task(`T-${String(i).padStart(2, "0")}`, { goal: "g".repeat(700), updatedAt: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z` }));
  const text = formatSnapshot({ ...empty, tasks, rules });
  assert.ok(text.includes(rules), "the rules are not cut");
  assert.ok(text.startsWith(`Where things stand`) && text.indexOf(rules) < text.indexOf("Tasks in your ledger"));
  assert.ok(text.length <= SNAPSHOT_LIMIT + rules.length + 2, `${text.length} characters: the rest still fits the limit`);
  assert.match(text, /older ledger tasks were left out/);

  const workers = Array.from({ length: 200 }, (_, i) => worker({ id: `w${i}`, waitingOn: "x".repeat(100) }));
  const cut = formatSnapshot({ ...empty, workers, rules }, 3000);
  assert.ok(cut.includes(rules), "kept even when everything else is cut, and when the rules alone are over the limit");
  assert.match(cut, /Cut here/);
  assert.match(cut, /ledger_read give the detail\.$/);
  assert.doesNotMatch(formatSnapshot(empty), /Standing rules/);
});

test("a snapshot keeps the conductor's rules when it is over its limit", async () => {
  world = new World();
  const { gateway } = await started({ conductorRollover: { turns: 2, idleMinutes: 0 } });
  await gateway.addRule({ text: "Always have changes reviewed before merging.", when: { roles: ["conductor"] }, kind: "instruction" });
  await say(gateway, "first thing");
  await say(gateway, "second thing");
  for (let i = 0; i < 40; i++) {
    await gateway.handleTool(conductor, "ledger_record", { task: `T-${i}`, goal: "g".repeat(200), note: "n".repeat(400) });
  }
  await say(gateway, "third thing");
  const starts = world.conductorStarts();
  assert.equal(starts.length, 2);
  const prompt = starts[1]!.prompts[0]!;
  const snapshot = prompt.slice(prompt.indexOf("Where things stand"));
  assert.match(snapshot, /older ledger tasks were left out/, "the snapshot was over its limit");
  assert.match(snapshot, /Standing rules from the human for you\. Follow them:\nRule '[^']+':\nAlways have changes reviewed before merging\./);
  assert.ok(snapshot.indexOf("Always have changes reviewed") < snapshot.indexOf("Tasks in your ledger"));
  assert.equal(prompt.split("Always have changes reviewed before merging.").length - 1, 1, "the rules are in the whole prompt once, in the snapshot");
  assert.equal(prompt.split("Standing rules from the human for you. Follow them:").length - 1, 1);
  await gateway.shutdown();
});

test("a snapshot carries the rules of an open worker's workflow, once per command", async () => {
  world = new World();
  const { gateway } = await started({ conductorRollover: { turns: 2, idleMinutes: 0 } });
  await gateway.addRule({ text: "Offer a pull request once the review passes.", title: "Review flow", when: { roles: ["conductor"], commands: ["review"] }, kind: "instruction" });
  await gateway.addRule({ text: "Ship on Fridays only.", when: { roles: ["conductor"], commands: ["ship"] }, kind: "instruction" });
  await say(gateway, "first thing");
  await say(gateway, "second thing");
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "the payments change", command: "/review", profile: "alpha" });
  await gateway.handleTool(conductor, "worker_start", { task: "T-2", brief: "the cart change", command: "/Review", profile: "alpha" });
  await settle(gateway);
  await say(gateway, "third thing");
  const prompt = world.conductorStarts()[1]!.prompts[0]!;
  const snapshot = prompt.slice(prompt.indexOf("Where things stand"));
  assert.match(snapshot, /The human's rules for \/review:\nRule 'Review flow':\nOffer a pull request once the review passes\./);
  assert.equal(snapshot.match(/The human's rules for/g)?.length, 1, "one group for the one command, none for a command no worker runs");
  assert.doesNotMatch(snapshot, /Ship on Fridays/);
  assert.ok(snapshot.indexOf("Offer a pull request") < snapshot.indexOf("Open workers"));
  await gateway.shutdown();
});
