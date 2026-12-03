/**
 * Clearing the conductor's conversation: a fresh session on the next turn, with workers, cards,
 * queued reports and the event log untouched, and the cleared state kept across a restart.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { SqliteStorage } from "../src/providers/sqlite.js";
import { MemoryStorage } from "../src/providers/storage.js";

/** The stand-in from m4: it records every session start and whether it was a resume. Here a held turn can also be cancelled. */
class World implements AgentAdapter {
  known = new Set<string>();
  starts: Array<{ profile: string; resumed?: string; sessionId: string; prompts: string[]; closed: boolean }> = [];
  canResume = true;
  /** Holds the conductor's prompts until released or cancelled, so a test can act mid-turn. */
  holdConductor = false;
  private pending: Array<(stopReason: string) => void> = [];
  onPrompt?: (profile: string, text: string, sessionId: string) => void | Promise<void>;

  release() {
    this.holdConductor = false;
    for (const go of this.pending.splice(0)) go("end_turn");
  }

  conductorStarts() {
    return this.starts.filter((s) => s.profile === "boss");
  }

  async start(options: StartSessionOptions): Promise<AgentSession> {
    if (options.resumeSessionId && (!this.canResume || !this.known.has(options.resumeSessionId))) {
      throw new Error("session not found");
    }
    const sessionId = options.resumeSessionId ?? `s-${this.known.size + 1}`;
    this.known.add(sessionId);
    const record = { profile: options.profile.name, resumed: options.resumeSessionId, sessionId, prompts: [] as string[], closed: false };
    this.starts.push(record);
    const world = this;
    let cancel: ((stopReason: string) => void) | undefined;
    return {
      sessionId,
      capabilities: { resume: true, needsLogin: false },
      availableModels: [],
      exited: new Promise(() => {}),
      async prompt(text) {
        record.prompts.push(text);
        await world.onPrompt?.(options.profile.name, text, sessionId);
        let stopReason = "end_turn";
        if (world.holdConductor && options.profile.name === "boss") {
          options.hooks.onUpdate({ kind: "text", text: "partial" });
          stopReason = await new Promise<string>((resolve) => {
            cancel = resolve;
            world.pending.push(resolve);
          });
          cancel = undefined;
          if (stopReason === "cancelled") return { stopReason };
        }
        options.hooks.onUpdate({ kind: "text", text: `done ${record.prompts.length}` });
        return { stopReason };
      },
      async cancel() {
        cancel?.("cancelled");
      },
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
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const chatTypes = (events: GatewayEvent[]) =>
  events.filter((e) => e.type === "chat.message" || e.type === "chat.block" || e.type === "chat.cleared").map((e) => (e.type === "chat.message" ? `${e.type}:${e.from}` : e.type));

before(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-clear-"));
});
// Asynchronous removal retries transient Windows sharing violations during fixture cleanup.
after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

test("after a clear the next chat starts a new session, briefed and told where things stand", async () => {
  world = new World();
  const { gateway } = await started();
  const worker = await gateway.startWorker({ taskId: "KEEP-1", brief: "work" });
  await settle(gateway);
  await gateway.handleTool(conductor, "card_raise", { title: "Pick a colour", options: ["Red", "Blue"] });
  gateway.chat("hello");
  await settle(gateway);
  const old = world.conductorStarts()[0]!;

  assert.deepEqual(await gateway.clearConversation(), { cleared: true });
  assert.ok(old.closed, "the old conductor session was closed");
  gateway.chat("what now?");
  await settle(gateway);

  const starts = world.conductorStarts();
  assert.equal(starts.length, 2);
  assert.equal(starts[1]!.resumed, undefined, "a new session, not a resume");
  assert.notEqual(starts[1]!.sessionId, old.sessionId);
  const prompt = starts[1]!.prompts[0]!;
  assert.match(prompt, /^You are the conductor in Tacet/);
  assert.match(prompt, /The human started a new conversation\. You have no memory of the earlier one/);
  assert.match(prompt, /Open workers:\n- \S+: task KEEP-1/);
  assert.match(prompt, /Open decision cards:\n- \S+: Pick a colour/);
  assert.match(prompt, /ledger_read give the detail\./);
  assert.doesNotMatch(prompt, /last messages of the conversation/, "the old messages are not replayed after a clear");
  assert.ok(prompt.indexOf("started a new conversation") < prompt.indexOf("[human] what now?"), "the note comes before the new messages");
  assert.doesNotMatch(prompt, /hello/);
  assert.equal(gateway.readWorker(worker.id).worker.state, "idle");
  await gateway.shutdown();
});

test("an idle worker keeps its session through a clear and still takes messages", async () => {
  world = new World();
  const { gateway } = await started();
  const worker = await gateway.startWorker({ taskId: "IDLE-1", brief: "work" });
  gateway.chat("hello");
  await settle(gateway);
  const before = gateway.readWorker(worker.id).worker;
  assert.equal(before.state, "idle");

  await gateway.clearConversation();
  const afterClear = gateway.readWorker(worker.id).worker;
  assert.equal(afterClear.state, "idle");
  assert.equal(afterClear.sessionId, before.sessionId);
  const workerStart = world.starts.find((s) => s.profile === "alpha")!;
  assert.equal(workerStart.closed, false);

  await gateway.sendToWorker(worker.id, "one more thing");
  await settle(gateway);
  assert.match(workerStart.prompts.at(-1)!, /one more thing/);
  assert.equal(world.starts.filter((s) => s.profile === "alpha").length, 1, "the same worker session took the message");
  await gateway.shutdown();
});

test("a worker report after the clear starts the new session and is delivered in its first prompt", async () => {
  world = new World();
  const { gateway } = await started();
  const worker = await gateway.startWorker({ taskId: "REP-1", brief: "work" });
  gateway.chat("hello");
  await settle(gateway);
  await gateway.clearConversation();
  const before = world.conductorStarts().length;

  await gateway.handleTool({ role: "worker", workerId: worker.id }, "report", { summary: "finished the thing", status: "done" });
  await settle(gateway);
  const starts = world.conductorStarts();
  assert.equal(starts.length, before + 1);
  const prompt = starts.at(-1)!.prompts[0]!;
  assert.match(prompt, /^You are the conductor in Tacet/);
  assert.match(prompt, /started a new conversation/);
  assert.match(prompt, /\[worker .*task REP-1.*\] finished the thing/);
  await gateway.shutdown();
});

test("an open decision card survives a clear and still does its job when answered", async () => {
  world = new World();
  const { gateway } = await started();
  gateway.chat("hello");
  const asked = (await gateway.handleTool(conductor, "card_raise", { title: "Ship it?", options: ["Yes", "No"] })) as { card: string };
  await settle(gateway);
  assert.deepEqual(await gateway.clearConversation(), { cleared: true });
  assert.deepEqual(gateway.listCards().map((c) => c.id), [asked.card]);

  await gateway.answerCard(asked.card, { optionId: "o1" });
  await settle(gateway);
  assert.equal(gateway.listCards().length, 0);
  const prompt = world.conductorStarts().at(-1)!.prompts[0]!;
  assert.match(prompt, /The human answered your card "Ship it\?": Yes/);
  assert.match(prompt, /started a new conversation/);
  await gateway.shutdown();
});

test("clearing mid-turn cancels the turn, keeps its partial reply, drops its blocks, then emits chat.cleared once", async () => {
  world = new World();
  world.onPrompt = async (profile) => {
    if (profile === "boss" && world.holdConductor) {
      await gateway.handleTool(conductor, "chat_block", { type: "plan", data: { items: [{ text: "step", status: "todo" }] } });
    }
  };
  const { gateway, events } = await started();
  world.holdConductor = true;
  gateway.chat("do a long thing");
  await pause(60);
  assert.equal(gateway.conductorState, "thinking");

  assert.deepEqual(await gateway.clearConversation(), { cleared: true });
  await settle(gateway);
  assert.deepEqual(chatTypes(events), ["chat.message:human", "chat.message:conductor", "chat.cleared"]);
  const reply = events.find((e) => e.type === "chat.message" && e.from === "conductor");
  assert.ok(reply?.type === "chat.message" && reply.text === "partial", "the partial reply was emitted as a normal message");
  assert.equal(world.conductorStarts()[0]!.closed, true);

  // The next turn is a new conversation; a second clear emits one more chat.cleared, not two.
  world.holdConductor = false;
  world.onPrompt = undefined;
  gateway.chat("again");
  await settle(gateway);
  assert.deepEqual(await gateway.clearConversation(), { cleared: true });
  await settle(gateway);
  assert.equal(events.filter((e) => e.type === "chat.cleared").length, 2);
  await gateway.shutdown();
});

test("a human message queued during a turn that is cleared becomes the first message of the new conversation", async () => {
  world = new World();
  const { gateway } = await started();
  world.holdConductor = true;
  gateway.chat("first");
  await pause(60);
  gateway.chat("queued while busy");
  // The held turn is ended by the clear's cancel; the new conversation's turn runs straight through.
  world.holdConductor = false;
  await gateway.clearConversation();
  await settle(gateway);
  const starts = world.conductorStarts();
  assert.equal(starts.length, 2);
  assert.match(starts[1]!.prompts[0]!, /started a new conversation[\s\S]*\[human\] queued while busy/);
  await gateway.shutdown();
});

test("clearing with nothing said and no session does nothing, and so does a second clear in a row", async () => {
  world = new World();
  const { gateway, events } = await started();
  assert.deepEqual(await gateway.clearConversation(), { cleared: false });
  await settle(gateway);
  assert.equal(events.length, 0);

  gateway.chat("hello");
  await settle(gateway);
  assert.deepEqual(await gateway.clearConversation(), { cleared: true });
  await settle(gateway);
  const count = events.length;
  assert.deepEqual(await gateway.clearConversation(), { cleared: false });
  await settle(gateway);
  assert.equal(events.length, count, "the second clear emitted nothing");
  await gateway.shutdown();
});

test("with SQLite storage a cleared conversation stays cleared after a restart", async () => {
  world = new World();
  const file = join(dir, "clear.db");
  const rulesFile = join(dir, "clear-rules.json");
  let { gateway } = await started({ storage: new SqliteStorage(file), rulesFile });
  gateway.chat("hello");
  await settle(gateway);
  const oldId = world.conductorStarts()[0]!.sessionId;
  await gateway.clearConversation();
  await gateway.shutdown();

  world.starts.length = 0;
  ({ gateway } = await started({ storage: new SqliteStorage(file), rulesFile }));
  gateway.chat("still there?");
  await settle(gateway);
  const [start] = world.conductorStarts();
  assert.equal(start!.resumed, undefined, "no attempt to resume the old session");
  assert.notEqual(start!.sessionId, oldId);
  assert.match(start!.prompts[0]!, /^You are the conductor in Tacet/);
  assert.match(start!.prompts[0]!, /started a new conversation/);
  await gateway.shutdown();
});

test("POST /v1/chat/clear needs a session and returns whether anything was cleared", async () => {
  world = new World();
  const auth = new LocalTokenAuth();
  const { gateway } = await started({ auth });
  gateway.chat("hello");
  await settle(gateway);
  const post = (headers: Record<string, string>) => fetch(`${gateway.url}/v1/chat/clear`, { method: "POST", headers });
  assert.equal((await post({})).status, 401);
  const response = await post({ authorization: `Bearer ${auth.token}` });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, result: { cleared: true } });
  await gateway.shutdown();
});

test("a gateway without a conductor cannot clear", async () => {
  world = new World();
  const { gateway } = await started({ conductorProfile: undefined });
  await assert.rejects(gateway.clearConversation(), /without a conductor/);
  await gateway.shutdown();
});

test("neither the conductor nor a worker has a tool to clear the conversation", async () => {
  world = new World();
  const { gateway } = await started();
  const worker = await gateway.startWorker({ taskId: "T-1", brief: "work" });
  await settle(gateway);
  for (const tool of ["clear", "chat_clear", "conversation_clear"]) {
    await assert.rejects(gateway.handleTool(conductor, tool, {}), /unknown tool/);
    await assert.rejects(gateway.handleTool({ role: "worker", workerId: worker.id }, tool, {}), /workers cannot call/);
  }
  await gateway.shutdown();
});
