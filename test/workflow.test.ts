/**
 * Running an agent's own workflows: starting a worker on a command, passing the workflow's
 * questions to the human, and treating a workflow that stops as waiting, not finished.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { readFormQuestion } from "../src/adapters/acp.js";
import type { AgentAdapter, AgentAnswer, AgentCommand, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

class FakeSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly commands: AgentCommand[];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  closed = false;
  constructor(readonly options: StartSessionOptions, private readonly adapter: FakeAdapter) {
    this.commands = adapter.commands;
  }
  async prompt(text: string) {
    this.prompts.push(text);
    const said = (await this.adapter.onPrompt?.(this, text)) ?? `reply ${this.prompts.length}`;
    this.options.hooks.onUpdate({ kind: "text", text: said });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {
    this.closed = true;
  }
}

class FakeAdapter implements AgentAdapter {
  sessions: FakeSession[] = [];
  commands: AgentCommand[] = [];
  onPrompt?: (session: FakeSession, text: string) => string | void | Promise<string | void>;
  async start(options: StartSessionOptions) {
    const session = new FakeSession(options, this);
    this.sessions.push(session);
    return session;
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "flow", agent: "flow", command: "x", entry: "/sdlc" },
  { name: "boss", agent: "boss", command: "x" },
];

let dir: string;
let adapter: FakeAdapter;
let gateway: Gateway;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const settle = async () => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
/** The worker's session. Starting on a command can first open a throwaway one to see which agent offers it. */
const worked = () => adapter.sessions.find((s) => s.options.mcpServers)!;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  adapter = new FakeAdapter();
  events = [];
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles,
    projectRoot: dir,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha", "flow"],
    rulesFile: join(dir, `rules-${Math.random().toString(36).slice(2)}.json`),
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-wf-"));
});
beforeEach(() => fresh());
after(async () => {
  await gateway.shutdown();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("a worker started on a command gets the command first, alone on its line, with Tacet's note and rules after it", async () => {
  await gateway.addRule({ text: "Write tests first", scope: "all", kind: "instruction" });
  const started = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "add rate limiting", command: "/ai-sdlc" })) as { workflow: string; worker_id: string };
  await settle();

  assert.equal(started.workflow, "/ai-sdlc");
  const prompt = worked().prompts[0]!;
  assert.equal(prompt.split("\n")[0], "/ai-sdlc add rate limiting");
  assert.match(prompt, /\[Tacet\] You were started on this workflow for task T-1/);
  assert.match(prompt, /Standing rules from the human[\s\S]*- Write tests first/);
  assert.doesNotMatch(prompt, /^You are a worker in Tacet/, "the ordinary worker brief is not used");
  assert.equal(gateway.readWorker(started.worker_id).worker.command, "/ai-sdlc");
});

test("a profile's entry command is used when the conductor names none, and bad commands are refused", async () => {
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "the feature", profile: "flow" });
  await settle();
  assert.equal(worked().prompts[0]!.split("\n")[0], "/sdlc the feature");

  for (const command of ["review", "/two\nlines", "/ leading-space", "//x"]) {
    await assert.rejects(gateway.handleTool(conductor, "worker_start", { task: "T-2", brief: "x", command }), /must be a single line starting with "\/"/);
  }
});

test("a workflow that stops without reporting is waiting on the human, not done: their reply is its next turn, as written", async () => {
  await fresh({ conductorProfile: "boss" });
  adapter.onPrompt = (session, text) => (session.options.profile.name === "boss" ? "ok" : text.startsWith("/brainstorm") ? "What problem are you solving, and for whom?" : "Thanks. And what is out of scope?");
  const started = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "search", command: "/brainstorm" })) as { worker_id: string };
  await settle();

  const card = gateway.listCards().find((c) => c.kind === "workflow")!;
  assert.equal(card.title, "/brainstorm on T-1 is waiting for you");
  assert.equal(card.body, "What problem are you solving, and for whom?");
  assert.deepEqual(card.options.map((o) => o.label), ["Mark as finished"]);
  assert.equal(card.allowText, true);
  assert.equal(gateway.readWorker(started.worker_id).worker.waitingOn, card.id);
  // Nothing was reported, and the conductor was not woken to answer a question that is the human's.
  assert.equal(events.filter((e) => e.type === "worker.report").length, 0);
  assert.equal(adapter.sessions.filter((s) => s.options.profile.name === "boss").length, 0);

  await gateway.answerCard(card.id, { text: "Support agents. They can't find old tickets." });
  await settle();
  const worker = adapter.sessions.find((s) => s.options.profile.name === "alpha" && s.options.mcpServers)!;
  assert.equal(worker.prompts[1], "Support agents. They can't find old tickets.", "sent exactly as the human wrote it");

  // The workflow asked again, so there is a new card.
  const second = gateway.listCards().find((c) => c.kind === "workflow")!;
  assert.notEqual(second.id, card.id);
  assert.equal(second.body, "Thanks. And what is out of scope?");
});

test("marking a waiting workflow as finished reports it done, with what it last said", async () => {
  await fresh({ conductorProfile: "boss" });
  adapter.onPrompt = (session) => (session.options.profile.name === "boss" ? "ok" : "The design is written to docs/designs/SEARCH.md.");
  const started = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "search", command: "/draft" })) as { worker_id: string };
  await settle();
  await gateway.answerCard(gateway.listCards().find((c) => c.kind === "workflow")!.id, { optionId: "finished" });
  await settle();

  const { worker } = gateway.readWorker(started.worker_id);
  assert.deepEqual([worker.lastReport?.status, worker.lastReport?.summary, worker.waitingOn], ["done", "The design is written to docs/designs/SEARCH.md.", undefined]);
  const boss = adapter.sessions.find((s) => s.options.profile.name === "boss")!;
  assert.match(boss.prompts.join("\n"), /\[worker .* status done.*\] The design is written/);
  assert.equal(gateway.listCards().length, 0);
});

test("a workflow worker that calls report is finished the normal way, with no card", async () => {
  adapter.onPrompt = async (session) => {
    const [worker] = await gateway.listWorkers();
    await gateway.handleTool({ role: "worker", workerId: worker!.id }, "report", { summary: "all phases complete", status: "done" });
  };
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "x", command: "/sdlc" });
  await settle();
  assert.equal(gateway.listCards().length, 0);
  assert.equal((await gateway.listWorkers())[0]!.lastReport?.structured, true);
});

test("an ordinary worker that stops without reporting still falls back to a report, as before", async () => {
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "plain task" });
  await settle();
  assert.equal(gateway.listCards().length, 0);
  assert.deepEqual([(await gateway.listWorkers())[0]!.lastReport?.status, (await gateway.listWorkers())[0]!.lastReport?.structured], ["done", false]);
});

test("an agent's own question prompt becomes cards, one per question, and the answers go back in its format", async () => {
  let answer: AgentAnswer | undefined;
  adapter.onPrompt = async (session) => {
    answer = await session.options.hooks.onQuestion({
      message: "Please answer the following questions.",
      fields: [
        { key: "question_0", title: "Preset", description: "Which review preset?", multiple: false, customKey: "question_0_custom", options: [{ value: "Interactive", label: "Interactive", description: "Pause after each stage" }, { value: "Consolidated", label: "Consolidated" }] },
        { key: "question_1", description: "Which lenses?", multiple: true, customKey: "question_1_custom", options: [{ value: "Cost", label: "Cost" }, { value: "UX", label: "UX" }] },
        { key: "question_2", description: "Anything else?", multiple: false, options: [] },
      ],
    });
  };
  const started = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "x", command: "/review" })) as { worker_id: string };
  await pause(60);

  const first = gateway.listCards()[0]!;
  assert.equal(gateway.listCards().length, 1, "one question at a time");
  assert.deepEqual([first.kind, first.title, first.allowText], ["question", `Worker ${started.worker_id} on T-1 asks`, true]);
  assert.match(first.body, /^Which review preset\?\n\nInteractive: Pause after each stage$/);
  assert.deepEqual(first.options.map((o) => o.label), ["Interactive", "Consolidated"]);
  assert.equal(gateway.readWorker(started.worker_id).worker.waitingOn, first.id);
  assert.equal(answer, undefined, "the agent's turn is still waiting");

  await gateway.answerCard(first.id, { optionId: "o2" });
  await pause(30);
  await gateway.answerCard(gateway.listCards()[0]!.id, { text: "Security" });
  await pause(30);
  await gateway.answerCard(gateway.listCards()[0]!.id, { text: "Keep it short" });
  await settle();

  assert.deepEqual(answer, {
    action: "accept",
    content: { question_0: "Consolidated", question_1_custom: "Security", question_2: "Keep it short" },
  });
  // The questions are closed. The turn then ended without a report, so the workflow itself is now waiting.
  assert.deepEqual(gateway.listCards().map((c) => c.kind), ["workflow"]);
  assert.equal(gateway.readWorker(started.worker_id).worker.waitingOn, gateway.listCards()[0]!.id);
  assert.deepEqual(events.filter((e) => e.type === "question.answered").map((e) => e.type === "question.answered" && e.answer), ["Consolidated", "Security", "Keep it short"]);
});

test("stopping a worker while its question is open cancels the question for the agent", async () => {
  let answer: AgentAnswer | undefined;
  adapter.onPrompt = async (session) => {
    answer = await session.options.hooks.onQuestion({ message: "Proceed?", fields: [{ key: "q", multiple: false, options: [{ value: "Yes", label: "Yes" }] }] });
  };
  const started = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "x", command: "/review" })) as { worker_id: string };
  await pause(60);
  assert.equal(gateway.listCards()[0]!.body, "Proceed?");
  await gateway.stopWorker(started.worker_id);
  await pause(30);
  assert.deepEqual(answer, { action: "cancel" });
  assert.equal(gateway.listCards().length, 0);
});

test("a Claude Code question form is read into questions, with each free-text box attached to its question", () => {
  const question = readFormQuestion("Please answer the following questions.", {
    type: "object",
    properties: {
      question_0: { type: "string", title: "Preset", description: "Which preset?", oneOf: [{ const: "Interactive", title: "Interactive", description: "Pause after each stage" }, { const: "Consolidated", title: "Consolidated" }] },
      question_0_custom: { type: "string", title: "Other" },
      question_1: { type: "array", description: "Which lenses?", items: { anyOf: [{ const: "Cost", title: "Cost" }] } },
      question_1_custom: { type: "string", title: "Other" },
      notes: { type: "string", title: "Notes" },
    },
  });
  assert.deepEqual(question.fields.map((f) => [f.key, f.multiple, f.customKey, f.options.map((o) => o.value)]), [
    ["question_0", false, "question_0_custom", ["Interactive", "Consolidated"]],
    ["question_1", true, "question_1_custom", ["Cost"]],
    ["notes", false, undefined, []],
  ]);
  assert.equal(question.fields[0]!.options[0]!.description, "Pause after each stage");
  assert.deepEqual(readFormQuestion("m", undefined).fields, []);
});

test("workflow_list shows the commands an agent offers, without sending it a prompt, and caches the answer", async () => {
  adapter.commands = [{ name: "ai-sdlc", description: "Runs a feature through a full lifecycle" }, { name: "egm:egm-review" }];
  const listed = (await gateway.handleTool(conductor, "workflow_list", {})) as { profile: string; workflows: Array<{ command: string; description: string | null }> };
  assert.equal(listed.profile, "alpha");
  assert.deepEqual(listed.workflows, [
    { command: "/ai-sdlc", description: "Runs a feature through a full lifecycle" },
    { command: "/egm:egm-review", description: null },
  ]);
  assert.deepEqual([adapter.sessions.length, adapter.sessions[0]!.prompts.length, adapter.sessions[0]!.closed], [1, 0, true]);

  await gateway.handleTool(conductor, "workflow_list", { profile: "alpha" });
  assert.equal(adapter.sessions.length, 1, "the second call used the cache");
  await assert.rejects(gateway.handleTool({ role: "worker", workerId: "x" }, "workflow_list", {}), /no worker|workers cannot call/);
});

test("worker_start on a command returns the conductor's rules for it, also when the profile's entry supplied it", async () => {
  await gateway.addRule({ text: "Offer a pull request once the review passes.", when: { roles: ["conductor"], commands: ["review"] }, kind: "instruction" });
  await gateway.addRule({ text: "Tell the human which stage the lifecycle reached.", when: { roles: ["conductor"], commands: ["/SDLC"] }, kind: "instruction" });
  await gateway.addRule({ text: "A worker rule for review.", when: { roles: ["worker"], commands: ["review"] }, kind: "instruction" });

  const named = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "the payments change", command: "/review", profile: "alpha" })) as Record<string, unknown>;
  assert.match(named.rules_for_this_workflow as string, /offer a pull request/i);
  assert.doesNotMatch(named.rules_for_this_workflow as string, /A worker rule|lifecycle/);

  const entry = (await gateway.handleTool(conductor, "worker_start", { task: "T-2", brief: "the feature", profile: "flow" })) as Record<string, unknown>;
  assert.equal(entry.workflow, "/sdlc");
  assert.match(entry.rules_for_this_workflow as string, /Tell the human which stage the lifecycle reached\./);

  const none = (await gateway.handleTool(conductor, "worker_start", { task: "T-3", brief: "x", command: "/deploy", profile: "alpha" })) as Record<string, unknown>;
  const plain = (await gateway.handleTool(conductor, "worker_start", { task: "T-4", brief: "x", profile: "alpha" })) as Record<string, unknown>;
  assert.ok(!("rules_for_this_workflow" in none) && !("rules_for_this_workflow" in plain), "left out when the command has none, or there is no command");
  await settle();
  assert.doesNotMatch(worked().prompts[0]!, /Offer a pull request/, "the worker is not given the conductor's rule");
});
