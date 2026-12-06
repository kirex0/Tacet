/**
 * M2 checks: rules, routing, cards, worker questions, trust modes, tickets and mixed-agent merges.
 * A fake adapter stands in for real agents so each flow can be driven step by step.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { composeTurn } from "../src/conductor/briefs.js";
import type { AgentProfile, GatewayEvent, PermissionRequest } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { evaluatePermission } from "../src/policy/trust.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { describeTickets, detectTickets } from "../src/tickets.js";

class FakeSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = ["big-model", "small-model"];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions, private readonly adapter: FakeAdapter) {}
  async prompt(text: string) {
    this.prompts.push(text);
    await this.adapter.onPrompt?.(this, text);
    this.options.hooks.onUpdate({ kind: "text", text: `reply ${this.prompts.length}` });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class FakeAdapter implements AgentAdapter {
  sessions: FakeSession[] = [];
  onPrompt?: (session: FakeSession, text: string) => void | Promise<void>;
  async start(options: StartSessionOptions) {
    const session = new FakeSession(options, this);
    this.sessions.push(session);
    return session;
  }
  workers() {
    // A probe session, opened only to read the model list, has no tools attached.
    return this.sessions.filter((s) => s.options.profile.name !== "boss" && s.options.mcpServers);
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x", tags: ["backend"] },
  { name: "beta", agent: "beta", command: "x", tags: ["frontend"] },
  { name: "boss", agent: "boss", command: "x" },
];

let repo: string;
let adapter: FakeAdapter;
let gateway: Gateway;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const settle = async () => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
const cardOf = (kind: string) => gateway.listCards().find((c) => c.kind === kind);

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  rmSync(join(repo, ".tacet", "rules.json"), { force: true });
  adapter = new FakeAdapter();
  events = [];
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha", "beta"],
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-m2-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/local/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
beforeEach(() => fresh());
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("a rule is inactive until the human accepts its card, then reaches only matching workers", async () => {
  const proposed = (await gateway.handleTool(conductor, "rule_set", {
    text: "Only use Angular Material for UI",
    scope: "tag:angular",
    kind: "instruction",
  })) as { pending_card: string };
  assert.deepEqual(gateway.listRules(), []);

  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "before the rule", tags: ["angular"] });
  await gateway.answerCard(proposed.pending_card, { optionId: "accept" });
  assert.equal(gateway.listRules().length, 1);
  assert.match(readFileSync(join(repo, ".tacet", "rules.json"), "utf8"), /Angular Material/);

  await gateway.handleTool(conductor, "worker_start", { task: "T-2", brief: "matching", tags: ["Angular", "frontend"] });
  await gateway.handleTool(conductor, "worker_start", { task: "T-3", brief: "not matching", tags: ["backend"] });
  await settle();

  const [beforeRule, matching, other] = adapter.workers().map((s) => s.prompts[0]!);
  assert.doesNotMatch(beforeRule!, /Angular Material/);
  assert.match(matching!, /Standing rules from the human[\s\S]*- Only use Angular Material for UI/);
  assert.doesNotMatch(other!, /Angular Material/);
});

test("a rejected rule is never saved, and invalid scopes are refused", async () => {
  const proposed = (await gateway.handleTool(conductor, "rule_set", { text: "x", scope: "all", kind: "instruction" })) as { pending_card: string };
  await gateway.answerCard(proposed.pending_card, { optionId: "reject" });
  assert.deepEqual(gateway.listRules(), []);
  await assert.rejects(gateway.handleTool(conductor, "rule_set", { text: "x", scope: "everything", kind: "instruction" }), /invalid scope/);
  await assert.rejects(gateway.handleTool(conductor, "rule_set", { text: "x", scope: "all", kind: "routing" }), /needs an agent, a model/);
  await assert.rejects(gateway.answerCard(proposed.pending_card, { optionId: "accept" }), /already answered/);
});

test("a proposed rule over a limit is refused to the conductor, and no card is raised", async () => {
  const before = gateway.listCards().length;
  await assert.rejects(gateway.handleTool(conductor, "rule_set", { text: "x".repeat(4001), kind: "instruction" }), /text is over 4,000 characters/);
  await assert.rejects(gateway.handleTool(conductor, "rule_set", { text: "x".repeat(401), kind: "lesson" }), /text is over 400 characters/);
  await assert.rejects(gateway.handleTool(conductor, "rule_set", { text: "x", title: "t".repeat(81), kind: "instruction" }), /title is over 80 characters/);
  assert.equal(gateway.listCards().length, before);
  assert.deepEqual(gateway.listRules(), []);
});

test("routing rules choose the agent and model by phase; an explicit profile still wins", async () => {
  await gateway.addRule({ text: "beta analyses", scope: "phase:analysis", kind: "routing", agent: "beta", model: "big-model" });
  await gateway.addRule({ text: "small model for implementation", scope: "phase:implementation", kind: "routing", model: "small-model" });

  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "analyse", phase: "analysis" });
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "build", phase: "implementation" });
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "analyse with alpha", phase: "analysis", profile: "alpha" });
  await settle();

  const started = adapter.workers().map((s) => [s.options.profile.name, s.options.model]);
  assert.deepEqual(started, [["beta", "big-model"], ["alpha", "small-model"], ["alpha", undefined]]);
});

test("with several agents and no default, the human is asked once per task and can make it a rule", async () => {
  await fresh({ defaultWorkerProfile: undefined });
  const first = (await gateway.handleTool(conductor, "worker_start", { task: "T-9", brief: "ui work", tags: ["frontend"] })) as { pending_card: string };
  const second = (await gateway.handleTool(conductor, "worker_start", { task: "T-9", brief: "more ui work", tags: ["frontend"] })) as { pending_card: string };
  assert.equal(first.pending_card, second.pending_card);
  assert.equal(adapter.sessions.length, 0);
  assert.deepEqual(cardOf("agent_choice")!.options.map((o) => o.id), ["use:alpha", "always:alpha", "use:beta", "always:beta"]);

  await gateway.answerCard(first.pending_card, { optionId: "always:beta" });
  await settle();
  assert.deepEqual(adapter.workers().map((s) => s.options.profile.name), ["beta", "beta"]);
  assert.deepEqual(gateway.listRules().map((r) => [r.scope, r.kind, r.agent]), [["tag:frontend", "routing", "beta"]]);

  // A later task with the same tag is routed by the rule, with no card.
  const later = (await gateway.handleTool(conductor, "worker_start", { task: "T-10", brief: "ui again", tags: ["frontend"] })) as { agent: string };
  assert.equal(later.agent, "beta");
  assert.equal(cardOf("agent_choice"), undefined);
});

test("an acceptance-criteria question goes straight to the human as a card, and the answer becomes the worker's next turn", async () => {
  await fresh({ conductorProfile: "boss" });
  adapter.onPrompt = async (session, text) => {
    if (session.options.profile.name === "boss" || !text.includes("Task T-1")) return;
    const [worker] = await gateway.listWorkers();
    await gateway.handleTool({ role: "worker", workerId: worker!.id }, "ask", {
      question: "Should empty carts show a banner?",
      category: "acceptance_criteria",
      options: ["Yes", "No"],
      recommendation: "Yes, it matches the mockup",
    });
  };
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "build the cart" });
  await settle();

  const card = cardOf("question")!;
  assert.equal(card.body, "Should empty carts show a banner?");
  assert.deepEqual(card.options.map((o) => o.label), ["Yes", "No"]);
  assert.equal(card.recommendation, "Yes, it matches the mockup");
  const [worker] = await gateway.listWorkers();
  assert.ok(worker!.waitingOn);
  // The turn that asked produced no report, and the conductor was not woken to answer it.
  assert.equal(events.filter((e) => e.type === "worker.report").length, 0);
  assert.equal(adapter.sessions.filter((s) => s.options.profile.name === "boss").length, 0);

  await gateway.answerCard(card.id, { text: "Yes, and link to the sale page" });
  await settle();
  const workerSession = adapter.workers()[0]!;
  assert.match(workerSession.prompts[1]!, /Answer to your question "Should empty carts show a banner\?" \(from the human\):\nYes, and link to the sale page/);
  assert.equal((await gateway.listWorkers())[0]!.waitingOn, undefined);
  // The conductor is told afterwards, so it can propose a rule.
  const boss = adapter.sessions.find((s) => s.options.profile.name === "boss")!;
  assert.match(boss.prompts.join("\n"), /The human answered worker .* question "Should empty carts show a banner\?"/);
});

test("other questions go to the conductor, which can answer or escalate but not answer reserved categories", async () => {
  await fresh({ conductorProfile: "boss" });
  let asked = 0;
  adapter.onPrompt = async (session, text) => {
    if (session.options.profile.name === "boss" || !text.includes("Task T-")) return;
    const worker = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    asked += 1;
    await gateway.handleTool({ role: "worker", workerId: worker.id }, "ask", {
      question: asked === 1 ? "Which test runner?" : asked === 2 ? "Tabs or spaces?" : "Delete the old table?",
      category: asked === 3 ? "destructive" : "other",
    });
  };
  for (const task of ["T-1", "T-2", "T-3"]) {
    await gateway.handleTool(conductor, "worker_start", { task, brief: "work" });
    await settle();
  }
  const ids = events.flatMap((e) => (e.type === "question.asked" ? [e.questionId] : []));
  const routes = events.flatMap((e) => (e.type === "question.asked" ? [e.route] : []));
  assert.deepEqual(routes, ["conductor", "conductor", "card"]);
  const boss = adapter.sessions.find((s) => s.options.profile.name === "boss")!;
  assert.match(boss.prompts.join("\n"), new RegExp(`\\[question ${ids[0]} from worker .* category other\\] Which test runner\\?`));

  await gateway.handleTool(conductor, "question_answer", { question_id: ids[0], answer: "node:test" });
  await settle();
  assert.match(adapter.workers()[0]!.prompts[1]!, /\(from the conductor\):\nnode:test/);
  await assert.rejects(gateway.handleTool(conductor, "question_answer", { question_id: ids[0], answer: "again" }), /already been answered/);

  const escalated = (await gateway.handleTool(conductor, "question_escalate", { question_id: ids[1] })) as { card: string };
  assert.equal(gateway.listCards().find((c) => c.id === escalated.card)!.body, "Tabs or spaces?");

  await assert.rejects(gateway.handleTool(conductor, "question_answer", { question_id: ids[2], answer: "yes" }), /only be answered by the human/);
});

test("a question the conductor answers after escalating it, e.g. once the human said it in the chat, takes its card with it", async () => {
  await fresh({ conductorProfile: "boss" });
  adapter.onPrompt = async (session, text) => {
    if (session.options.profile.name === "boss" || !text.includes("Task T-1")) return;
    const [worker] = await gateway.listWorkers();
    await gateway.handleTool({ role: "worker", workerId: worker!.id }, "ask", { question: "Which test runner?", category: "other" });
  };
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "work" });
  await settle();
  const questionId = events.flatMap((e) => (e.type === "question.asked" ? [e.questionId] : []))[0]!;
  const escalated = (await gateway.handleTool(conductor, "question_escalate", { question_id: questionId })) as { card: string };
  // The human chats with the conductor meanwhile: the card is still open and answerable.
  gateway.chat("use node:test for that question");
  await settle();
  assert.equal(gateway.listCards().find((c) => c.id === escalated.card)?.status, "open");

  await gateway.handleTool(conductor, "question_answer", { question_id: questionId, answer: "node:test" });
  await settle();
  assert.equal(gateway.listCards(false).find((c) => c.id === escalated.card)!.status, "expired");
  assert.ok(events.some((e) => e.type === "card.resolved" && e.card.id === escalated.card));
  assert.equal((await gateway.listWorkers())[0]!.waitingOn, undefined);
  // Answered once: a late answer on the card is refused, not delivered twice.
  await assert.rejects(gateway.answerCard(escalated.card, { text: "late" }), /already expired/);
  assert.equal(adapter.workers()[0]!.prompts.filter((p) => p.includes("Answer to your question")).length, 1);
});

test("a worker that reports done drops its unanswered questions and their cards", async () => {
  let worker = "";
  adapter.onPrompt = async (_session, text) => {
    if (!text.includes("Task T-1")) return;
    worker = (await gateway.listWorkers())[0]!.id;
    await gateway.handleTool({ role: "worker", workerId: worker }, "ask", { question: "Ship on Friday?", category: "scope" });
  };
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "work" });
  await settle();
  const card = cardOf("question")!;
  await gateway.handleTool({ role: "worker", workerId: worker }, "report", { summary: "did it without that", status: "done" });
  await settle();
  assert.equal(gateway.listCards(false).find((c) => c.id === card.id)!.status, "expired");
  assert.equal((await gateway.listWorkers())[0]!.waitingOn, undefined);
});

test("the conductor can withdraw its own card, and only its own", async () => {
  const raised = (await gateway.handleTool(conductor, "card_raise", { title: "Which colour?", options: ["Red", "Blue"] })) as { card: string };
  assert.deepEqual(await gateway.handleTool(conductor, "card_withdraw", { card_id: raised.card }), { withdrawn: true });
  await settle();
  assert.equal(gateway.listCards(false).find((c) => c.id === raised.card)!.status, "expired");
  assert.ok(events.some((e) => e.type === "card.resolved" && e.card.id === raised.card));
  assert.equal(((await gateway.handleTool(conductor, "card_withdraw", { card_id: raised.card })) as { withdrawn: boolean }).withdrawn, false);

  adapter.onPrompt = async (_session, text) => {
    if (!text.includes("Task T-1")) return;
    const [w] = await gateway.listWorkers();
    await gateway.handleTool({ role: "worker", workerId: w!.id }, "ask", { question: "Q?", category: "scope" });
  };
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "work" });
  await settle();
  await assert.rejects(gateway.handleTool(conductor, "card_withdraw", { card_id: cardOf("question")!.id }), /no card of yours/);
});

test("an unanswered question times out: the worker is told to carry on, and the card stays open", async () => {
  await fresh({ askTimeoutMs: 40 });
  adapter.onPrompt = async (_session, text) => {
    if (!text.includes("Task T-1")) return;
    const [worker] = await gateway.listWorkers();
    await gateway.handleTool({ role: "worker", workerId: worker!.id }, "ask", { question: "Ship on Friday?", category: "scope" });
  };
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "work" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  await settle();
  assert.match(adapter.workers()[0]!.prompts[1]!, /no answer yet to your question "Ship on Friday\?"/);
  assert.equal(cardOf("question")!.status, "open");
});

test("stopping a worker expires its open cards", async () => {
  adapter.onPrompt = async (_session, text) => {
    if (!text.includes("Task T-1")) return;
    const [worker] = await gateway.listWorkers();
    await gateway.handleTool({ role: "worker", workerId: worker!.id }, "ask", { question: "Q?", category: "scope" });
  };
  const started = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "work" })) as { worker_id: string };
  await settle();
  const card = cardOf("question")!;
  await gateway.stopWorker(started.worker_id);
  assert.equal(gateway.listCards(false).find((c) => c.id === card.id)!.status, "expired");
  await assert.rejects(gateway.answerCard(card.id, { text: "late" }), /already expired/);
});

const permission = (title: string, toolKind: string): PermissionRequest => ({
  toolCallId: "t1",
  title,
  toolKind,
  options: [
    { optionId: "once", name: "Allow once", kind: "allow_once" },
    { optionId: "always", name: "Always allow", kind: "allow_always" },
    { optionId: "no", name: "Reject", kind: "reject_once" },
  ],
});

test("trust modes: ask cards everything but reads, standard allows once, trust allows always, the blocklist always refuses", () => {
  assert.equal(evaluatePermission("ask", permission("Edit app.ts", "edit")), "card");
  assert.deepEqual(evaluatePermission("ask", permission("Read app.ts", "read")), { outcome: "selected", optionId: "once", reason: "ask mode: reads are allowed" });
  assert.equal((evaluatePermission("standard", permission("npm test", "execute")) as { optionId: string }).optionId, "once");
  assert.equal((evaluatePermission("trust", permission("npm test", "execute")) as { optionId: string }).optionId, "always");
  for (const command of ["git push --force origin main", "git push -f", "npm publish", "rm -rf /", "gh release create v1"]) {
    for (const mode of ["ask", "standard", "trust"] as const) {
      assert.equal((evaluatePermission(mode, permission(command, "execute")) as { optionId: string }).optionId, "no", `${mode}: ${command}`);
    }
  }
  assert.equal((evaluatePermission("standard", permission("git push origin feature", "execute")) as { optionId: string }).optionId, "once");
});

test("in ask mode a worker's permission request becomes a card and the human's choice is returned to the agent", async () => {
  await fresh({ trustMode: "ask" });
  let decision: unknown;
  adapter.onPrompt = async (session) => {
    decision = await session.options.hooks.onPermission(permission("Edit app.ts", "edit"));
  };
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "edit" });
  await new Promise((resolve) => setTimeout(resolve, 60));
  const card = cardOf("permission")!;
  assert.equal(card.body, "Edit app.ts");
  assert.equal(decision, undefined, "the agent is still waiting");
  await gateway.answerCard(card.id, { optionId: "once" });
  await settle();
  assert.deepEqual(decision, { outcome: "selected", optionId: "once", reason: "answered by the human" });
});

test("ticket references are recognised and passed to the conductor as notes", () => {
  const refs = detectTickets("Please do https://github.com/acme/shop/issues/42 and https://acme.atlassian.net/browse/SHOP-7, also PROJ-142");
  assert.deepEqual(refs.map((r) => [r.source, r.certain, r.ref]), [
    ["github", true, "issue acme/shop#42"],
    ["jira", true, "SHOP-7"],
    ["jira", false, "PROJ-142"],
  ]);
  const turn = composeTurn([{ from: "human", text: "do SHOP-7", notes: describeTickets(refs) }], false);
  assert.match(turn, /\[tacet\] ticket reference: GitHub issue acme\/shop#42/);
  assert.match(turn, /\[tacet\] "PROJ-142" looks like a tracker key/);
  assert.deepEqual(detectTickets("no tickets here, just UTF-8 and v1-2"), []);
});

test("two agents on one task share a contract and merge into one integration branch; conflicts are reported, not forced", async () => {
  await gateway.handleTool(conductor, "task_contract_set", { task: "SHOP-1", contract: "API: GET /cart returns { items: [] }" });
  const api = (await gateway.handleTool(conductor, "worker_start", { task: "SHOP-1", brief: "backend", profile: "alpha" })) as { worker_id: string; branch: string };
  const ui = (await gateway.handleTool(conductor, "worker_start", { task: "SHOP-1", brief: "frontend", profile: "beta" })) as { worker_id: string; branch: string };
  const clash = (await gateway.handleTool(conductor, "worker_start", { task: "SHOP-1", brief: "also backend", profile: "alpha" })) as { worker_id: string };
  await settle();

  for (const session of adapter.workers()) assert.match(session.prompts[0]!, /Shared contract for task SHOP-1[\s\S]*GET \/cart/);
  assert.deepEqual(adapter.workers().map((s) => s.options.profile.name), ["alpha", "beta", "alpha"]);

  const cwd = (id: string) => gateway.readWorker(id).worker.cwd;
  writeFileSync(join(cwd(api.worker_id), "api.txt"), "cart api\n");
  writeFileSync(join(cwd(api.worker_id), "app.txt"), "base\napi line\n");
  writeFileSync(join(cwd(ui.worker_id), "ui.txt"), "cart ui\n");
  writeFileSync(join(cwd(clash.worker_id), "app.txt"), "base\nconflicting line\n");

  const first = (await gateway.handleTool(conductor, "task_merge", { worker_id: api.worker_id })) as { merged: boolean; integrationBranch: string; files: string[] };
  const second = (await gateway.handleTool(conductor, "task_merge", { worker_id: ui.worker_id })) as { merged: boolean; files: string[] };
  assert.equal(first.merged, true);
  assert.equal(first.integrationBranch, "tacet/shop-1");
  assert.deepEqual(first.files.sort(), ["api.txt", "app.txt"]);
  assert.deepEqual(second.files, ["ui.txt"]);

  const integration = join(repo, ".tacet", "local", "worktrees", "shop-1-integration");
  assert.ok(existsSync(join(integration, "api.txt")) && existsSync(join(integration, "ui.txt")));

  const third = (await gateway.handleTool(conductor, "task_merge", { worker_id: clash.worker_id })) as { merged: boolean; conflicts: string[] };
  assert.equal(third.merged, false);
  assert.deepEqual(third.conflicts, ["app.txt"]);
  assert.equal(git(integration, "status", "--porcelain"), "", "the failed merge was aborted cleanly");

  // A later worker on the same task starts from the merged work, not from the original code.
  const later = (await gateway.handleTool(conductor, "worker_start", { task: "SHOP-1", brief: "polish", profile: "beta" })) as { worker_id: string };
  await settle();
  assert.ok(existsSync(join(cwd(later.worker_id), "api.txt")) && existsSync(join(cwd(later.worker_id), "ui.txt")));
  // Stopping it removes its empty worktree; the clashing worker's unmerged change is kept.
  await gateway.stopWorker(later.worker_id);
  await gateway.stopWorker(clash.worker_id);
  assert.equal(gateway.readWorker(later.worker_id).worker.workspaceRemoved, true);
  assert.notEqual(gateway.readWorker(clash.worker_id).worker.workspaceRemoved, true);
  assert.ok(existsSync(join(cwd(clash.worker_id), "app.txt")));

  // The human's own checkout and branch were never touched.
  assert.equal(readFileSync(join(repo, "app.txt"), "utf8"), "base\n");
  assert.equal(git(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
});

test("workers cannot use conductor tools, including the new ones", async () => {
  const started = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "work" })) as { worker_id: string };
  const worker = { role: "worker" as const, workerId: started.worker_id };
  for (const tool of ["rule_set", "question_answer", "task_merge", "card_raise", "worker_stop"]) {
    await assert.rejects(gateway.handleTool(worker, tool, {}), /workers cannot call/);
  }
});
