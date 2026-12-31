/**
 * The conductor's agent runs out of usage: nothing queued is lost, the conversation is resumed, reports wait out the
 * outage, one chat line per outage, and the human writing means "try now". Driven with a stand-in agent.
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

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions, private readonly world: World) {}
  get isBoss() {
    return this.options.profile.name === "boss";
  }
  async prompt(text: string) {
    this.prompts.push(text);
    const result = await this.world.onPrompt(this, text);
    if (typeof result === "string" && result) this.options.hooks.onUpdate({ kind: "text", text: result });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  onPrompt: (session: Session, text: string) => unknown = () => {};
  /** The boss's agent refuses to start at all, as some agents do when out of usage. */
  bossWontStart = false;
  /** A conversation asked for by id cannot be found, as after a restart that lost it. */
  resumeFails = false;
  async start(options: StartSessionOptions) {
    if (this.bossWontStart && options.profile.name === "boss") throw new Error(LIMIT);
    if (this.resumeFails && options.resumeSessionId) throw new Error("no conversation with that id");
    const session = new Session(options, this);
    this.sessions.push(session);
    return session;
  }
  bossSessions() {
    return this.sessions.filter((s) => s.isBoss);
  }
  bossPrompts() {
    return this.bossSessions().flatMap((s) => s.prompts);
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
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const chatReplies = () => events.flatMap((e) => (e.type === "chat.message" && e.from === "conductor" ? [e.text] : []));
const outageLines = () => chatReplies().filter((t) => t.includes("out of usage"));
const LIMIT = "You've hit your usage limit";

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
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-limit-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

/** The boss is out of usage until `ok.value` is set. */
function outage() {
  const ok = { value: false };
  world.onPrompt = (session) => {
    if (session.isBoss && !ok.value) throw new Error(LIMIT);
    return session.isBoss ? "back" : undefined;
  };
  return ok;
}

test("a limit keeps the message, fails no run and says so once", async () => {
  await fresh({ conductorLimitPauseMs: 60_000, schedulesFile: join(repo, ".tacet", `schedules-${Math.random().toString(36).slice(2)}.json`) });
  const ok = outage();
  await (gateway as any).schedules.set({ name: "nightly", prompt: "tidy", every: "1d", createdAt: new Date().toISOString() });
  await gateway.runScheduleNow("nightly");
  gateway.chat("please do the thing");
  await until(() => outageLines().length === 1, "the outage line");
  assert.match(outageLines()[0]!, /^The conductor's agent \(boss\) is out of usage: .*usage limit\. Nothing was lost: 2 waiting messages will be delivered/);
  assert.equal(events.findLast((e) => e.type === "conductor.state")?.state, "failed");
  assert.ok(!chatReplies().some((t) => t.startsWith("The conductor failed")));
  const run = gateway.listScheduleRuns("nightly")[0]!;
  assert.equal(run.error, undefined, "the run was not failed");
  assert.equal(run.status, "running");
  // The human's message is still waiting: it is in the next successful prompt.
  ok.value = true;
  gateway.chat("go on");
  await until(() => chatReplies().includes("back"), "the reply");
  const turn = world.bossPrompts().at(-1)!;
  assert.match(turn, /please do the thing/);
  assert.match(turn, /tidy/);
});

test("a worker report during the pause waits, then arrives with the earlier message", async () => {
  await fresh({ conductorLimitPauseMs: 2000 });
  const ok = outage();
  gateway.chat("first message");
  await until(() => outageLines().length === 1, "the outage line");
  const before = world.bossPrompts().length;
  const worker = await gateway.startWorker({ taskId: "LIM-1", brief: "x" });
  await gateway.handleTool({ role: "worker", workerId: worker.id }, "report", { summary: "finished the work", status: "done" });
  await pause(100);
  assert.equal(world.bossPrompts().length, before, "the conductor was not prompted during the pause");
  assert.equal(outageLines().length, 1);
  ok.value = true;
  await until(() => world.bossPrompts().length > before, "the turn after the pause");
  const turn = world.bossPrompts().at(-1)!;
  assert.match(turn, /first message/);
  assert.match(turn, /finished the work/);
  await until(() => chatReplies().includes("back"), "the reply");
  assert.equal(outageLines().length, 1, "no second line for the outage");
});

test("a human message during the pause tries at once and the conversation is resumed", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  const ok = outage();
  gateway.chat("one");
  await until(() => outageLines().length === 1, "the outage line");
  const first = world.bossSessions()[0]!;
  // Still out of usage: the human gets an answer, not silence.
  gateway.chat("two");
  await until(() => chatReplies().some((t) => t.includes("still out of usage")), "the still-out line");
  assert.equal(outageLines().length, 2, "the first line plus the short answer");
  ok.value = true;
  gateway.chat("three");
  await until(() => chatReplies().includes("back"), "the reply");
  const turn = world.bossPrompts().at(-1)!;
  for (const text of ["one", "two", "three"]) assert.match(turn, new RegExp(text));
  const resumed = world.bossSessions().at(-1)!;
  assert.equal(resumed.options.resumeSessionId, world.bossSessions().at(-2)!.sessionId);
  assert.equal(world.bossSessions()[1]!.options.resumeSessionId, first.sessionId);
});

test("an agent that will not even start while out of usage does not cost the conversation", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  const ok = outage();
  gateway.chat("one");
  await until(() => outageLines().length === 1, "the outage line");
  const first = world.bossSessions()[0]!;
  // The retry fails while resuming, not during the turn.
  world.bossWontStart = true;
  gateway.chat("two");
  await until(() => chatReplies().some((t) => t.includes("still out of usage")), "the still-out line");
  world.bossWontStart = false;
  ok.value = true;
  gateway.chat("three");
  await until(() => chatReplies().includes("back"), "the reply");
  const turn = world.bossPrompts().at(-1)!;
  for (const text of ["one", "two", "three"]) assert.match(turn, new RegExp(text));
  assert.doesNotMatch(turn, /could not be restored/, "a failed start is not a lost conversation");
  assert.equal(world.bossSessions().at(-1)!.options.resumeSessionId, first.sessionId);
});

const raised = () => events.flatMap((e) => (e.type === "card.raised" && e.card.kind === "conductor_limit" ? [e.card] : []));
const alphaSessions = () => world.sessions.filter((s) => s.options.profile.name === "alpha");

test("a limit offers to continue on another agent, once per outage", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  outage();
  gateway.chat("one");
  await until(() => outageLines().length === 1, "the outage line");
  assert.equal(raised().length, 1);
  const card = raised()[0]!;
  assert.equal(card.title, "boss is out of usage");
  assert.deepEqual(card.options.map((o) => o.label), ["Continue on alpha", "Wait for boss"]);
  assert.equal(card.allowText, false);
  assert.match(outageLines()[0]!, /A card asks whether to continue on another agent\.$/);
  // The retry fails again in the same outage: no second card, and the short answer points at the open one.
  gateway.chat("two");
  await until(() => chatReplies().some((t) => t.includes("still out of usage")), "the still-out line");
  assert.equal(raised().length, 1);
  assert.match(chatReplies().findLast((t) => t.includes("still out of usage"))!, /A card asks whether to continue/);
});

test("with no other usable agent there is no card and the line is unchanged", async () => {
  await fresh({ conductorLimitPauseMs: 60_000, availableProfiles: [] });
  outage();
  gateway.chat("one");
  await until(() => outageLines().length === 1, "the outage line");
  assert.equal(raised().length, 0);
  assert.doesNotMatch(outageLines()[0]!, /card/);
});

test("answering switch continues on the other agent in a new conversation", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  world.onPrompt = (session) => {
    if (session.isBoss) throw new Error(LIMIT);
    return "alpha here";
  };
  gateway.chat("please do the thing");
  await until(() => raised().length === 1, "the card");
  await gateway.answerCard(raised()[0]!.id, { optionId: "switch:alpha" });
  await until(() => chatReplies().includes("alpha here"), "alpha's reply");
  const session = alphaSessions()[0]!;
  assert.equal(session.options.resumeSessionId, undefined);
  assert.match(session.prompts[0]!, /ran out of usage/);
  assert.match(session.prompts[0]!, /continue here on alpha/);
  assert.match(session.prompts[0]!, /please do the thing/);
  assert.ok(chatReplies().some((t) => t.startsWith("The conductor continues on alpha (alpha) in a new conversation. boss is used again when Tacet restarts.")));
  assert.equal((gateway as any).modelSettings().conductor.profile, "alpha");
  // Further messages go to the new agent, not to the one that ran out.
  const bossTurns = world.bossPrompts().length;
  gateway.chat("again");
  await until(() => alphaSessions()[0]!.prompts.length === 2, "alpha's second turn");
  assert.equal(world.bossPrompts().length, bossTurns);
});

test("answering wait opens no new session", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  outage();
  gateway.chat("one");
  await until(() => raised().length === 1, "the card");
  const opened = world.sessions.length;
  await gateway.answerCard(raised()[0]!.id, { optionId: "wait" });
  await pause(100);
  assert.equal(world.sessions.length, opened);
  assert.equal(alphaSessions().length, 0);
  assert.equal((gateway as any).modelSettings().conductor.profile, "boss");
});

test("the card expires when the agent comes back by itself", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  const ok = outage();
  gateway.chat("one");
  await until(() => raised().length === 1, "the card");
  ok.value = true;
  gateway.chat("two");
  await until(() => chatReplies().includes("back"), "the reply");
  await until(() => events.some((e) => e.type === "card.resolved" && e.card.id === raised()[0]!.id && e.card.status === "expired"), "the card expiring");
});

test("answering switch when the other agent has since failed changes nothing", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  outage();
  gateway.chat("one");
  await until(() => raised().length === 1, "the card");
  (gateway as any).trouble.set("alpha", { kind: "limit", reason: "x", at: Date.now(), until: Date.now() + 60_000 });
  await gateway.answerCard(raised()[0]!.id, { optionId: "switch:alpha" });
  await until(() => chatReplies().some((t) => t.startsWith("alpha cannot take over right now")), "the refusal line");
  assert.equal(alphaSessions().length, 0);
  assert.equal((gateway as any).modelSettings().conductor.profile, "boss");
});

// ---- a first turn refused for usage is retried as a first turn -----------------

const BRIEF = "You are the conductor in Tacet";
const times = (text: string, part: string) => text.split(part).length - 1;
const backs = () => chatReplies().filter((t) => t === "back").length;
/** The turn that went through: briefed once, at its head. */
const assertBriefed = (turn: string) => {
  assert.ok(turn.startsWith(BRIEF), `the retried turn begins with the brief:\n${turn.slice(0, 200)}`);
  assert.equal(times(turn, BRIEF), 1, "the brief once");
};
const RULE = "Always have changes reviewed before merging.";

test("a refused first turn is retried with the brief and the standing rules", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  await gateway.addRule({ text: RULE, when: { roles: ["conductor"] }, kind: "instruction" });
  const ok = outage();
  gateway.chat("one");
  await until(() => outageLines().length === 1, "the outage line");
  ok.value = true;
  gateway.chat("two");
  await until(() => backs() === 1, "the reply");
  const turn = world.bossPrompts().at(-1)!;
  assertBriefed(turn);
  assert.equal(times(turn, RULE), 1, "the rule once");
  assert.match(turn, /\[human\] one\n\[human\] two/);
});

test("a rolled-over turn refused for usage is retried with the brief and the snapshot", async () => {
  await fresh({ conductorLimitPauseMs: 60_000, conductorRollover: { turns: 1, idleMinutes: 0 } });
  await gateway.addRule({ text: RULE, when: { roles: ["conductor"] }, kind: "instruction" });
  const ok = outage();
  ok.value = true;
  gateway.chat("hello");
  await until(() => backs() === 1, "the first reply");
  ok.value = false;
  gateway.chat("again");
  await until(() => outageLines().length === 1, "the outage line");
  assert.equal(world.bossSessions().length, 2, "rolled over");
  ok.value = true;
  gateway.chat("go on");
  await until(() => backs() === 2, "the reply");
  const turn = world.bossPrompts().at(-1)!;
  assertBriefed(turn);
  assert.equal(times(turn, "Tacet started a fresh session for you"), 1);
  assert.equal(times(turn, RULE), 1, "the rule once, in the snapshot");
});

test("a turn after a lost conversation refused for usage is retried with the brief and the snapshot", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  const ok = outage();
  ok.value = true;
  gateway.chat("hello");
  await until(() => backs() === 1, "the first reply");
  ok.value = false;
  gateway.chat("one");
  await until(() => outageLines().length === 1, "the outage line");
  // The retry cannot resume the conversation, so a new one opens with the snapshot, and is refused too.
  world.resumeFails = true;
  gateway.chat("two");
  await until(() => world.bossPrompts().some((p) => p.includes("could not be restored")), "the new conversation's refused turn");
  await until(() => chatReplies().some((t) => t.includes("still out of usage")), "the still-out line");
  world.resumeFails = false;
  ok.value = true;
  gateway.chat("three");
  await until(() => backs() === 2, "the reply");
  const turn = world.bossPrompts().at(-1)!;
  assertBriefed(turn);
  assert.equal(times(turn, "could not be restored"), 1);
});

test("a turn on the agent switched to, refused for usage, is retried with the brief and the snapshot", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  const alphaOk = { value: false };
  world.onPrompt = (session) => {
    if (session.isBoss || !alphaOk.value) throw new Error(LIMIT);
    return "back";
  };
  gateway.chat("please do the thing");
  await until(() => raised().length === 1, "the card");
  await gateway.answerCard(raised()[0]!.id, { optionId: "switch:alpha" });
  await until(() => alphaSessions()[0]?.prompts.length === 1 && outageLines().length === 2, "alpha's refused turn");
  alphaOk.value = true;
  gateway.chat("go on");
  await until(() => backs() === 1, "the reply");
  const turn = alphaSessions().at(-1)!.prompts.at(-1)!;
  assertBriefed(turn);
  assert.equal(times(turn, "continue here on alpha"), 1);
});

test("a new conversation's turn refused for usage is retried with the brief and the snapshot", async () => {
  await fresh({ conductorLimitPauseMs: 60_000 });
  const ok = outage();
  ok.value = true;
  gateway.chat("hello");
  await until(() => backs() === 1, "the first reply");
  await gateway.clearConversation();
  ok.value = false;
  gateway.chat("after the clear");
  await until(() => outageLines().length === 1, "the outage line");
  ok.value = true;
  gateway.chat("go on");
  await until(() => backs() === 2, "the reply");
  const turn = world.bossPrompts().at(-1)!;
  assertBriefed(turn);
  assert.equal(times(turn, "The human started a new conversation"), 1);
});

test("a refused first turn is still a first turn after a restart, and a conversation that had one is not briefed again", async () => {
  const storage = new MemoryStorage();
  const rulesFile = join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`);
  await fresh({ conductorLimitPauseMs: 60_000, storage, rulesFile });
  outage();
  gateway.chat("one");
  await until(() => outageLines().length === 1, "the outage line");
  // The new gateway's agent is back: the waiting message goes out as soon as it starts.
  await fresh({ conductorLimitPauseMs: 60_000, storage, rulesFile });
  await until(() => world.bossPrompts().length === 1, "the turn after the restart");
  assert.ok(world.bossSessions()[0]!.options.resumeSessionId, "the conversation was resumed");
  assertBriefed(world.bossPrompts()[0]!);
  assert.match(world.bossPrompts()[0]!, /\[human\] one/);
  await until(() => gateway.isQuiet(), "the turn to end");

  await fresh({ conductorLimitPauseMs: 60_000, storage, rulesFile });
  gateway.chat("two");
  await until(() => world.bossPrompts().length === 1, "the turn after the second restart");
  assert.ok(world.bossSessions()[0]!.options.resumeSessionId, "resumed again");
  assert.equal(times(world.bossPrompts()[0]!, BRIEF), 0, "its first turn went through, so no brief");
});
