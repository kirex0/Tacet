/**
 * The conductor's own rules: standing ones in its first turn and on "[tacet]" lines when they change, and a workflow's
 * rules when the human types that workflow.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentCommand, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, Rule, RuleInput } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { commandConductorRules, conductorRulesText, standingConductorRules } from "../src/rules/conductor.js";

// ---- pure functions ---------------------------------------------------------

const rule = (id: string, over: Partial<Rule>): Rule => ({ id, text: `text of ${id}`, when: {}, scope: "all", kind: "instruction", createdAt: "2026-01-01T00:00:00Z", ...over });
const rules: Rule[] = [
  rule("always", { when: { roles: ["conductor"] } }),
  rule("always-empty", { when: { roles: ["conductor"], commands: [] } }),
  rule("sdlc", { when: { roles: ["conductor"], commands: ["ai-sdlc"] } }),
  rule("worker-only", { when: { roles: ["worker"] } }),
  rule("routing", { kind: "routing", agent: "alpha", when: { roles: ["conductor"] } }),
  rule("lesson", { kind: "lesson", when: { roles: ["conductor"] } }),
  rule("both", { when: { roles: ["worker", "conductor"], tags: ["frontend"] } }),
];

test("standing and command rules are told apart", () => {
  assert.deepEqual(standingConductorRules(rules).map((r) => r.id), ["always", "always-empty", "both"], "tags are not looked at, and an empty command list is no command");
  assert.deepEqual(commandConductorRules(rules, "/AI-SDLC").map((r) => r.id), ["sdlc"]);
  assert.deepEqual(commandConductorRules(rules, "ai-sdlc").map((r) => r.id), ["sdlc"], "with or without the slash");
  assert.deepEqual(commandConductorRules(rules, "/review"), []);
  for (const id of ["worker-only", "routing", "lesson"]) {
    assert.ok(!standingConductorRules(rules).some((r) => r.id === id), `${id} is not a standing conductor rule`);
    assert.ok(!commandConductorRules(rules, "ai-sdlc").some((r) => r.id === id), `${id} is not a command conductor rule`);
  }
});

test("a rule's file is given, and a cut one says so", () => {
  const withDoc = rule("ui", { title: "UI style", text: "Follow the UI style.", doc: "docs/ui.md" });
  const text = conductorRulesText([{ rule: withDoc, doc: { content: "x".repeat(20_000), truncated: true, from: "project" } }]);
  assert.match(text, /^Rule 'UI style':\nFollow the UI style\.\nThe file docs\/ui\.md, cut to its first 20000 characters:\nx{20000}$/);

  const whole = conductorRulesText([{ rule: withDoc, doc: { content: "Use the grid.", truncated: false, from: "project" } }]);
  assert.doesNotMatch(whole, /cut/);
  assert.match(whole, /The file docs\/ui\.md:\nUse the grid\./);

  const missing = conductorRulesText([{ rule: withDoc }, { rule: rule("plain", {}) }]);
  assert.equal(missing, "Rule 'UI style':\nFollow the UI style.\nThe file docs/ui.md could not be read.\n\nRule 'plain':\ntext of plain", "a blank line between blocks");
});

// ---- the gateway ------------------------------------------------------------

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions, readonly commands: AgentCommand[], private readonly world?: World) {}
  async prompt(text: string) {
    this.prompts.push(text);
    if (this.world?.outOfUsage && this.options.profile.name === "boss") throw new Error("You've hit your usage limit");
    this.options.hooks.onUpdate({ kind: "text", text: `reply ${this.prompts.length}` });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  commands: AgentCommand[] = [];
  /** The conductor's agent refuses every prompt as out of usage. */
  outOfUsage = false;
  /** While set, the conductor's next session waits for it to settle before it is open; `opening` says one is waiting. */
  hold?: Promise<void>;
  opening = false;
  async start(options: StartSessionOptions) {
    if (this.hold && options.profile.name === "boss") {
      this.opening = true;
      await this.hold;
      this.opening = false;
    }
    const session = new Session(options, this.commands, this);
    this.sessions.push(session);
    return session;
  }
  /** The conductor's own sessions, oldest first. */
  get conductor(): Session[] {
    return this.sessions.filter((s) => s.options.profile.name === "boss");
  }
  get toldConductor(): string[] {
    return this.conductor.flatMap((s) => s.prompts);
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
const REVIEWED: RuleInput = { text: "Always have changes reviewed before merging.", when: { roles: ["conductor"] }, kind: "instruction" };
const ON_REVIEW: RuleInput = { text: "Offer a pull request once the review passes.", title: "Review flow", when: { roles: ["conductor"], commands: ["review"] }, kind: "instruction" };

let dir: string;
let world: World;
let gateway: Gateway | undefined;

async function open(overrides: Partial<GatewayOptions> = {}): Promise<Gateway> {
  await gateway?.shutdown();
  world = new World();
  gateway = new Gateway({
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
  await gateway.listen();
  return gateway;
}
const settle = async () => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = gateway!.isQuiet() ? calm + 1 : 0;
  }
};
const say = async (text: string) => {
  gateway!.chat(text);
  await settle();
};
const last = () => world.toldConductor.at(-1)!;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-conductor-rules-"));
});
after(async () => {
  await gateway?.shutdown();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("the conductor's first turn carries its standing rules", async () => {
  const g = await open();
  await g.addRule(REVIEWED);
  await say("hello");
  const first = world.toldConductor[0]!;
  assert.match(first, /^You are the conductor in Tacet/);
  assert.match(first, /Standing rules from the human for you\. Follow them:\nRule '[^']+':\nAlways have changes reviewed before merging\.\n\nNew messages:\n\[human\] hello/);
  assert.doesNotMatch(first, /A standing rule for you was added/, "no line is sent before the conversation is open");

  await say("and again");
  assert.doesNotMatch(last(), /Standing rules from the human for you/, "only the first turn carries them");
});

test("a first turn with no conductor rules has no rules heading", async () => {
  await open();
  await say("hello");
  assert.doesNotMatch(world.toldConductor[0]!, /Standing rules from the human for you\. Follow them:/);
});

test("a rule added mid-conversation reaches the conductor on a tacet line", async () => {
  const g = await open();
  await say("hello");
  await g.addRule({ ...REVIEWED, title: "Reviews" });
  await settle();
  assert.match(last(), /\[tacet\] A standing rule for you was added: Reviews\n\nRule 'Reviews':\nAlways have changes reviewed before merging\./);
});

test("a changed standing rule sends the changed line, and a removed one the removed line", async () => {
  const g = await open();
  await say("hello");
  const saved = await g.addRule({ ...REVIEWED, title: "Reviews" });
  await settle();
  await g.updateRule(saved.id, { ...REVIEWED, title: "Reviews", text: "Have every change reviewed twice." });
  await settle();
  assert.match(last(), /\[tacet\] A standing rule for you was changed: Reviews\n\nRule 'Reviews':\nHave every change reviewed twice\./);

  // Made a worker rule: it stops being the conductor's, so that counts as removed.
  await g.updateRule(saved.id, { ...REVIEWED, title: "Reviews", when: { roles: ["worker"] } });
  await settle();
  assert.match(last(), /\[tacet\] A standing rule for you was removed: Reviews$/);

  // Made the conductor's again: added.
  await g.updateRule(saved.id, { ...REVIEWED, title: "Reviews" });
  await settle();
  assert.match(last(), /\[tacet\] A standing rule for you was added: Reviews/);

  await g.removeRule(saved.id);
  await settle();
  assert.match(last(), /\[tacet\] A standing rule for you was removed: Reviews$/);
});

test("a worker-only rule, or a command rule, sends the conductor no line and is not in its first turn", async () => {
  const g = await open();
  await g.addRule({ text: "Workers use pnpm.", when: { roles: ["worker"] }, kind: "instruction" });
  await say("hello");
  assert.doesNotMatch(world.toldConductor[0]!, /pnpm|Standing rules from the human for you\. Follow them:/);
  const turns = world.toldConductor.length;
  await g.addRule({ text: "Workers write tests first.", when: { roles: ["worker"] }, kind: "instruction" });
  await g.addRule(ON_REVIEW);
  await settle();
  assert.equal(world.toldConductor.length, turns, "nothing was sent");
  await say("next");
  assert.doesNotMatch(world.toldConductor.join("\n"), /pnpm|tests first|Offer a pull request|A standing rule for you/);
});

test("a rule with a file reaches the conductor with the file's content", async () => {
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "merging.md"), "Squash merges only.\nKeep the history linear.");
  const g = await open();
  await g.addRule({ ...REVIEWED, title: "Merging", doc: "docs/merging.md" });
  await say("hello");
  assert.match(world.toldConductor[0]!, /Rule 'Merging':\nAlways have changes reviewed before merging\.\nThe file docs\/merging\.md:\nSquash merges only\.\nKeep the history linear\./);

  await g.addRule({ text: "Mind the missing file.", title: "Missing", doc: "docs/nothing.md", when: { roles: ["conductor"] }, kind: "instruction" });
  await settle();
  assert.match(last(), /A standing rule for you was added: Missing\n\nRule 'Missing':\nMind the missing file\.\nThe file docs\/nothing\.md could not be read\./);
});

test("typing a workflow brings that workflow's rules, after the workflow note", async () => {
  const g = await open();
  world.commands = [{ name: "review", description: "Review a change" }];
  await g.workflowCommands(); // fills the cache, so the workflow note is given too
  await g.addRule(ON_REVIEW);
  await say("/review the payments change");
  const told = last().slice(last().indexOf("New messages:"));
  assert.match(
    told,
    /\[human\] \/review the payments change\n\[tacet\] this message starts with \/review, one of the human's own alpha workflows\.[^\n]*\n\nThe human's rules for \/review:\nRule 'Review flow':\nOffer a pull request once the review passes\./,
  );
  assert.equal(told.match(/\[tacet\]/g)?.length, 1, "one note, with the rules in it");

  await say("/other thing");
  assert.doesNotMatch(last(), /The human's rules for/);
});

test("the workflow's rules arrive even when the workflow is not yet known", async () => {
  const g = await open();
  await g.addRule(ON_REVIEW);
  await say("/REVIEW the payments change");
  assert.doesNotMatch(last(), /one of the human's own/, "no workflow list was cached");
  assert.match(last(), /\[human\] \/REVIEW the payments change\n\[tacet\] The human's rules for \/review:\nRule 'Review flow':\nOffer a pull request once the review passes\./);
});

test("a worker started after the agent card brings its workflow's rules with the card's answer", async () => {
  // A worker needs a git repository for its worktree.
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  git("init", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git("add", ".");
  git("commit", "-m", "init");
  const g = await open({
    projectRoot: repo,
    profiles: [...profiles, { name: "beta", agent: "beta", command: "x" }],
    defaultWorkerProfile: undefined,
    availableProfiles: ["alpha", "beta"],
  });
  await g.addRule(ON_REVIEW);
  await say("start");
  const pending = (await g.handleTool({ role: "conductor" }, "worker_start", { task: "W-1", brief: "review the payments change", command: "/review" })) as { pending_card?: string };
  assert.ok(pending.pending_card, "the human is asked which agent to use");
  await g.answerCard(pending.pending_card!, { optionId: "use:alpha" });
  await settle();
  assert.match(last(), /The human chose alpha for task W-1; 1 worker\(s\) started\.\n\nThe human's rules for \/review:\nRule 'Review flow':\nOffer a pull request once the review passes\./);
});

// ---- a snapshot read before a rule changed ------------------------------------

const RULE_TEXT = "Always have changes reviewed before merging.";
const times = (text: string, part: string) => text.split(part).length - 1;

test("a rule added while a rolled-over turn waits out a usage limit reaches the conductor once", async () => {
  const g = await open({ conductorRollover: { turns: 1, idleMinutes: 0 }, conductorLimitPauseMs: 60_000 });
  await say("hello");
  // The next message rolls the conductor over; the snapshot is read now, with no rule, and the new session is out of usage.
  world.outOfUsage = true;
  g.chat("again");
  // Paused, the queue is not empty, so the gateway is never quiet: wait for the pause itself.
  const paused = () => (g as unknown as { conductor: { pausedUntil?: number } }).conductor.pausedUntil !== undefined;
  for (let i = 0; i < 200 && !paused(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(paused(), "the conductor waits out the limit");
  assert.equal(world.conductor.length, 2, "rolled over");
  assert.match(last(), /Tacet started a fresh session for you/);
  assert.equal(times(last(), RULE_TEXT), 0);

  // The turn and its snapshot wait on the queue; the rule changes after the snapshot was read.
  await g.addRule({ ...REVIEWED, title: "Reviews" });
  world.outOfUsage = false;
  await say("go on");
  const turn = last();
  assert.match(turn, /Tacet started a fresh session for you/, "the snapshot put back is sent");
  assert.match(turn, /\[human\] go on/);
  assert.equal(times(turn, RULE_TEXT), 1, "the rule is in the turn once, on its tacet line");
  assert.match(turn, /\[tacet\] A standing rule for you was added: Reviews/);
});

test("a rule added while a rolled-over conductor's new session opens reaches it once", async () => {
  const g = await open({ conductorRollover: { turns: 1, idleMinutes: 0 } });
  await say("hello");
  let release!: () => void;
  world.hold = new Promise<void>((resolve) => (release = resolve));
  g.chat("again");
  for (let i = 0; i < 200 && !world.opening; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(world.opening, "the new session is opening, with the snapshot already read");
  await g.addRule({ ...REVIEWED, title: "Reviews" });
  world.hold = undefined;
  release();
  await settle();
  assert.equal(world.conductor.length, 2, "rolled over");
  const turn = last();
  assert.match(turn, /Tacet started a fresh session for you/);
  assert.equal(times(turn, RULE_TEXT), 1, "the rule is in the turn once, on its tacet line");
});

test("a rule added before the rollover is in the snapshot alone, not also on a tacet line", async () => {
  const g = await open({ conductorRollover: { turns: 1, idleMinutes: 0 } });
  await say("hello");
  // The rule's line is queued first; the turn that would carry it rolls the conductor over and reads the snapshot after it.
  await g.addRule({ ...REVIEWED, title: "Reviews" });
  await settle();
  assert.equal(world.conductor.length, 2, "rolled over");
  const turn = last();
  assert.equal(times(turn, RULE_TEXT), 1);
  assert.doesNotMatch(turn, /A standing rule for you was added/);
});
