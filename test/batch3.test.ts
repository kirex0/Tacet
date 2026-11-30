/**
 * Behaviour fixes from the usability test, driven through the gateway with a stand-in agent:
 * the conductor's MCP permission requests, who stopped a worker, merging over a review that asked for changes,
 * naming an agent in chat, and the conductor's login failure message.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent, PermissionDecision, PermissionOption } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import type { StorageProvider } from "../src/providers/storage.js";

const HOLD = Symbol("hold");

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  private release?: (reason: string) => void;
  constructor(readonly options: StartSessionOptions, private readonly world: World) {}
  get isBoss() {
    return this.options.profile.name === "boss";
  }
  async prompt(text: string) {
    this.prompts.push(text);
    const result = await this.world.onPrompt(this, text);
    if (result === HOLD) {
      this.options.hooks.onUpdate({ kind: "text", text: "Halfway through. " });
      return { stopReason: await new Promise<string>((resolve) => (this.release = resolve)) };
    }
    if (typeof result === "string" && result) this.options.hooks.onUpdate({ kind: "text", text: result });
    return { stopReason: "end_turn" };
  }
  async cancel() {
    this.release?.("cancelled");
  }
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  onPrompt: (session: Session, text: string) => unknown = () => {};
  async start(options: StartSessionOptions) {
    const session = new Session(options, this);
    this.sessions.push(session);
    return session;
  }
  boss() {
    return this.sessions.find((s) => s.isBoss)!;
  }
  bossPrompts() {
    return this.sessions.filter((s) => s.isBoss).flatMap((s) => s.prompts).join("\n");
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "kiro", agent: "kiro", command: "x" },
  { name: "codex", agent: "codex", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
const options3: PermissionOption[] = [
  { optionId: "allow_once", name: "Allow", kind: "allow_once" },
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
  { optionId: "cancel", name: "Cancel", kind: "reject_once" },
];
let repo: string;
let world: World;
let gateway: Gateway;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const actor = { userId: "u1", name: "Sam" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const report = (workerId: string, summary: string) => gateway.handleTool({ role: "worker", workerId }, "report", { summary, status: "done" });
const chatReplies = () => events.flatMap((e) => (e.type === "chat.message" && e.from === "conductor" ? [e.text] : []));
const openCards = (kind: string) => gateway.listCards(true).filter((c) => c.kind === kind && c.status === "open");
let counter = 0;
const id = () => `call-${(counter += 1)}`;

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
    availableProfiles: ["alpha", "kiro", "codex"],
    rulesFile: join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`),
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-batch3-"));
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

// ---- 1. the conductor's MCP tools under codex -------------------------------------

/** Opens the conductor's session and runs `script` inside its turn, where remembered titles are live. */
async function inConductorTurn(script: (hooks: StartSessionOptions["hooks"]) => Promise<void>): Promise<void> {
  let failure: unknown;
  world.onPrompt = async (session) => {
    if (!session.isBoss) return;
    try {
      await script(session.options.hooks);
    } catch (error) {
      failure = error;
    }
  };
  const before = world.bossPrompts().length;
  gateway.chat("hello");
  await until(() => world.bossPrompts().length > before, "the conductor's turn");
  await until(() => chatReplies().length > 0, "the turn to end");
  if (failure) throw failure;
}

const selected = (decision: PermissionDecision) => (decision.outcome === "selected" ? decision.optionId : decision.outcome);

test("codex's untitled execute request is allowed for the conductor's own tool, by the title its tool call carried", async () => {
  for (const [trustMode, expected] of [["ask", "allow_once"], ["standard", "allow_once"], ["trust", "allow_always"]] as const) {
    await fresh({ trustMode });
    await inConductorTurn(async (hooks) => {
      const call = id();
      hooks.onUpdate({ kind: "tool", toolCallId: call, title: "mcp.tacet-conductor.worker_list", toolKind: "execute", status: "pending" });
      // What codex sends: an id and an options list, no title.
      const decision = await hooks.onPermission({ toolCallId: call, toolKind: "execute", options: options3 });
      assert.equal(selected(decision), expected, trustMode);
    });
  }
});

test("a command is still refused, whatever else the conductor's turn has remembered", async () => {
  await fresh();
  await inConductorTurn(async (hooks) => {
    const refused = async (label: string, request: Parameters<typeof hooks.onPermission>[0]) => {
      const decision = await hooks.onPermission(request);
      assert.equal(selected(decision), "cancel", label);
    };
    const good = id();
    hooks.onUpdate({ kind: "tool", toolCallId: good, title: "mcp.tacet-conductor.worker_list", toolKind: "execute" });
    // The one allowed call's title does not carry over to any other id.
    await refused("another call's id", { toolCallId: id(), toolKind: "execute", options: options3 });

    const shell = id();
    hooks.onUpdate({ kind: "tool", toolCallId: shell, title: "echo mcp.tacet-conductor.worker_list", toolKind: "execute" });
    await refused("a command whose text contains the shape", { toolCallId: shell, toolKind: "execute", options: options3 });

    const spaced = id();
    hooks.onUpdate({ kind: "tool", toolCallId: spaced, title: "mcp.tacet-conductor.worker list", toolKind: "execute" });
    await refused("spaces in the title", { toolCallId: spaced, toolKind: "execute", options: options3 });

    const long = id();
    hooks.onUpdate({ kind: "tool", toolCallId: long, title: "mcp.tacet-conductor.worker_list.more", toolKind: "execute" });
    await refused("extra segments", { toolCallId: long, toolKind: "execute", options: options3 });

    const other = id();
    hooks.onUpdate({ kind: "tool", toolCallId: other, title: "mcp.figma.get_file", toolKind: "execute" });
    await refused("a server the conductor was not given", { toolCallId: other, toolKind: "execute", options: options3 });

    const chained = id();
    hooks.onUpdate({ kind: "tool", toolCallId: chained, title: "mcp.tacet-conductor.worker_list; rm -rf x", toolKind: "execute" });
    await refused("a command chained after the title", { toolCallId: chained, toolKind: "execute", options: options3 });

    // A title the request carries itself is judged as it is, and is not replaced by the remembered one.
    await refused("the request's own title wins", { toolCallId: good, title: "rm -rf build", toolKind: "execute", options: options3 });

    const edit = id();
    hooks.onUpdate({ kind: "tool", toolCallId: edit, title: "mcp.tacet-conductor.worker_list", toolKind: "edit" });
    // A forbidden kind that the title names an own tool for is allowed by the rule; an edit of a file is not named so.
    await refused("an edit titled as a file", { toolCallId: id(), title: "src/app.ts", toolKind: "edit", options: options3 });
  });
});

test("a title remembered in one turn does not decide a request in the next", async () => {
  await fresh();
  const call = id();
  await inConductorTurn(async (hooks) => {
    hooks.onUpdate({ kind: "tool", toolCallId: call, title: "mcp.tacet-conductor.worker_list", toolKind: "execute" });
  });
  const session = world.boss();
  const decision = await session.options.hooks.onPermission({ toolCallId: call, toolKind: "execute", options: options3 });
  assert.equal(selected(decision), "cancel", "between turns the same id names nothing");
});

test("the remembered titles are bounded", async () => {
  await fresh();
  await inConductorTurn(async (hooks) => {
    const first = id();
    hooks.onUpdate({ kind: "tool", toolCallId: first, title: "mcp.tacet-conductor.worker_list", toolKind: "execute" });
    for (let i = 0; i < 400; i++) hooks.onUpdate({ kind: "tool", toolCallId: `bulk-${i}`, title: "x", toolKind: "read" });
    assert.equal(selected(await hooks.onPermission({ toolCallId: first, toolKind: "execute", options: options3 })), "cancel", "the oldest was dropped");
    assert.equal(selected(await hooks.onPermission({ toolCallId: "bulk-399", title: "mcp.tacet-conductor.worker_list", toolKind: "execute", options: options3 })), "allow_once");
  });
});

// ---- 2. who stopped a worker --------------------------------------------------------

const STOPPED_LINE = "\n[Tacet] The human stopped this worker themselves. Do not restart it, replace it or hand its work on unless they ask you to.";

/** The worker has been cancelled and given the request for a summary, so a "stop now" has a summary to cut. */
const asked = (workerId: string) => {
  const session = world.sessions.find((s) => !s.isBoss && s.options.profile.name === gateway.readWorker(workerId).worker.profile);
  return session?.prompts.some((p) => p.startsWith("Tacet: the human has stopped this task")) ?? false;
};

async function workerMidTask(): Promise<string> {
  world.onPrompt = (session, text) => {
    if (session.isBoss) return "ok";
    if (text.startsWith("Tacet: the human has stopped this task")) return "I got as far as the parser.";
    return HOLD;
  };
  const worker = await gateway.startWorker({ taskId: "STOP-1", brief: "write a parser" });
  await until(() => world.sessions.some((s) => !s.isBoss && s.prompts.length > 0), "the worker to start its turn");
  return worker.id;
}

test("a stop by the human tells the conductor so on its own line, and the worker records it", async () => {
  await fresh();
  const workerId = await workerMidTask();
  await gateway.stopWorker(workerId, { actor });
  assert.equal(gateway.readWorker(workerId).worker.stoppedBy, "human");
  await until(() => world.bossPrompts().includes("status stopped"), "the conductor to hear");
  assert.ok(world.bossPrompts().includes(STOPPED_LINE), world.bossPrompts());
});

test("a stop by the conductor, or by Tacet, carries no such line", async () => {
  await fresh();
  let workerId = await workerMidTask();
  await gateway.handleTool(conductor, "worker_stop", { worker_id: workerId });
  await until(() => gateway.readWorker(workerId).worker.state === "stopped", "the stop");
  assert.equal(gateway.readWorker(workerId).worker.stoppedBy, "conductor");
  await until(() => world.bossPrompts().includes("status stopped"), "the conductor to hear");
  assert.ok(!world.bossPrompts().includes("The human stopped this worker themselves"));

  await fresh();
  workerId = await workerMidTask();
  await gateway.stopWorker(workerId);
  assert.equal(gateway.readWorker(workerId).worker.stoppedBy, "tacet");
  await until(() => world.bossPrompts().includes("status stopped"), "the conductor to hear");
  assert.ok(!world.bossPrompts().includes("The human stopped this worker themselves"));

  // An idle worker is closed with no report; who closed it is still recorded.
  await fresh();
  const idle = await gateway.startWorker({ taskId: "STOP-2", brief: "x" });
  world.onPrompt = () => "";
  await until(() => gateway.readWorker(idle.id).worker.state === "idle", "the worker to finish");
  await gateway.handleTool(conductor, "worker_stop", { worker_id: idle.id });
  assert.equal(gateway.readWorker(idle.id).worker.stoppedBy, "conductor");
});

test("a human stop that follows a conductor stop is the one that counts, and not the other way round", async () => {
  await fresh();
  const workerId = await workerMidTask();
  // A summary that never ends keeps the conductor's stop in flight.
  world.onPrompt = (session) => (session.isBoss ? "ok" : HOLD);
  await gateway.handleTool(conductor, "worker_stop", { worker_id: workerId });
  await until(() => asked(workerId), "the summary to be asked for");
  assert.equal(gateway.readWorker(workerId).worker.stoppedBy, "conductor");
  await gateway.stopWorker(workerId, { now: true, actor });
  assert.equal(gateway.readWorker(workerId).worker.stoppedBy, "human");
  await until(() => world.bossPrompts().includes("status stopped"), "the conductor to hear");
  assert.ok(world.bossPrompts().includes(STOPPED_LINE));

  await fresh();
  const second = await workerMidTask();
  world.onPrompt = (session) => (session.isBoss ? "ok" : HOLD);
  void gateway.stopWorker(second, { actor });
  await until(() => asked(second), "the summary to be asked for");
  await gateway.handleTool(conductor, "worker_stop", { worker_id: second, now: true });
  assert.equal(gateway.readWorker(second).worker.stoppedBy, "human", "a later conductor stop does not take it back");
});

test("who stopped a worker survives a restart", async () => {
  const storage: StorageProvider = new MemoryStorage();
  await fresh({ storage });
  const workerId = await workerMidTask();
  await gateway.stopWorker(workerId, { actor });
  await gateway.shutdown();
  await fresh({ storage });
  assert.equal(gateway.readWorker(workerId).worker.stoppedBy, "human");
  assert.equal(gateway.readWorker(workerId).worker.state, "stopped");
});

// ---- 3. merging over a review that asked for changes ---------------------------------

/** A worker that wrote a file and reported; its reviewer's verdict is the given text. */
async function reviewedWorker(task: string, verdict: string): Promise<string> {
  world.onPrompt = async (session, text) => {
    if (session.isBoss) return "ok";
    const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    if (text.startsWith("You are a reviewer in Tacet")) {
      await report(me.id, verdict);
      return;
    }
    if (text.startsWith("You are a worker in Tacet")) {
      writeFileSync(join(me.cwd, `${task}.js`), "exports.x = 1;\n");
      await report(me.id, "Added it.");
    }
  };
  const worker = await gateway.startWorker({ taskId: task, brief: "add the thing" });
  await until(() => gateway.readWorker(worker.id).worker.state === "idle", "the worker to be idle");
  await gateway.handleTool(conductor, "review_start", { worker_id: worker.id });
  await until(() => gateway.readWorker(worker.id).worker.review?.status === "changes_requested", "the verdict");
  return worker.id;
}

const REQUEST = "Verdict: request changes\n\n1. x.js:1 is wrong, and this finding is long enough to be shown.";

test("in the default mode a merge over a review that asked for changes becomes a card, and nothing merges until it is answered", async () => {
  for (const trustMode of ["ask", "standard", "trust"] as const) {
    await fresh({ trustMode });
    const workerId = await reviewedWorker(`MR-${trustMode}`, REQUEST);
    const label = gateway.readWorker(workerId).worker.label;
    const first = (await gateway.handleTool(conductor, "task_merge", { worker_id: workerId })) as { pending_card: string; message: string };
    assert.match(first.message, /Nothing was merged/);
    const card = gateway.listCards(true).find((c) => c.id === first.pending_card)!;
    assert.equal(card.kind, "merge_review");
    assert.equal(card.title, `Merge worker ${workerId}${label ? ` (${label})` : ""}'s changes although the review asked for changes?`);
    assert.match(card.body, /request changes/);
    assert.ok(card.body.endsWith("\n\nThe reviewer asked for changes and they have not been made."));
    assert.deepEqual(card.options, [{ id: "merge", label: "Merge anyway" }, { id: "no", label: "Not now" }]);
    assert.equal(card.defaultOption, "no");
    assert.equal(card.workerId, workerId);
    await pause(100);
    assert.equal(gateway.readWorker(workerId).worker.merged ?? false, false, `${trustMode}: not merged while the card is open`);

    // Asking again joins the one card.
    const again = (await gateway.handleTool(conductor, "task_merge", { worker_id: workerId })) as { pending_card: string };
    assert.equal(again.pending_card, card.id);
    assert.equal(openCards("merge_review").length, 1);
  }
});

test("a long review summary is cut on the card", async () => {
  await fresh();
  const workerId = await reviewedWorker("MR-LONG", `Verdict: request changes\n\n${"finding ".repeat(200)}`);
  const result = (await gateway.handleTool(conductor, "task_merge", { worker_id: workerId })) as { pending_card: string };
  const card = gateway.listCards(true).find((c) => c.id === result.pending_card)!;
  assert.ok(card.body.length < 800, `${card.body.length}`);
  assert.match(card.body, /\.\.\.\n\nThe reviewer asked/);
});

test("Not now tells the conductor the human declined; Merge anyway performs the merge and tells it the result", async () => {
  await fresh();
  const declined = await reviewedWorker("MR-NO", REQUEST);
  const first = (await gateway.handleTool(conductor, "task_merge", { worker_id: declined })) as { pending_card: string };
  await gateway.answerCard(first.pending_card, { optionId: "no" }, actor);
  await until(() => world.bossPrompts().includes(`The human declined to merge worker ${declined}'s changes`), "the conductor to be told");
  assert.match(world.bossPrompts(), /\[tacet\] The human declined to merge worker \w+'s changes while the review asks for changes\. Nothing was merged\. Send the review's findings to the worker with worker_send\./);
  assert.equal(gateway.readWorker(declined).worker.merged ?? false, false);
  // The review stands, so the conductor is asked to wait for the human again, with a new card.
  const next = (await gateway.handleTool(conductor, "task_merge", { worker_id: declined })) as { pending_card: string };
  assert.notEqual(next.pending_card, first.pending_card);

  await fresh();
  const agreed = await reviewedWorker("MR-YES", REQUEST);
  const asked = (await gateway.handleTool(conductor, "task_merge", { worker_id: agreed })) as { pending_card: string };
  await gateway.answerCard(asked.pending_card, { optionId: "merge" }, actor);
  await until(() => gateway.readWorker(agreed).worker.merged === true, "the merge");
  await until(() => world.bossPrompts().includes("chose to merge"), "the conductor to be told");
  assert.match(world.bossPrompts(), new RegExp(`\\[tacet\\] The human chose to merge worker ${agreed}'s changes anyway\\. Tacet merged them: \\{.*"merged":true`));
});

test("Merge anyway re-checks the other refusals, and the work having changed since", async () => {
  await fresh();
  const workerId = await reviewedWorker("MR-STALE", REQUEST);
  const asked = (await gateway.handleTool(conductor, "task_merge", { worker_id: workerId })) as { pending_card: string };
  // The worker is sent back in: the review no longer counts, and what the human saw is not what is there.
  world.onPrompt = () => {};
  await gateway.sendToWorker(workerId, "Fix it.");
  await until(() => gateway.readWorker(workerId).worker.review === undefined, "the review to be dropped");
  await until(() => gateway.readWorker(workerId).worker.state === "idle", "the worker to be idle");
  await gateway.answerCard(asked.pending_card, { optionId: "merge" }, actor);
  await until(() => world.bossPrompts().includes("have changed since the review"), "the conductor to be told");
  assert.equal(gateway.readWorker(workerId).worker.merged ?? false, false);

  // A refusal that comes up while the card is open is reported, not skipped.
  await fresh();
  const busy = await reviewedWorker("MR-BUSY", REQUEST);
  const card = (await gateway.handleTool(conductor, "task_merge", { worker_id: busy })) as { pending_card: string };
  world.onPrompt = (session) => (session.isBoss ? "ok" : HOLD);
  await gateway.sendToWorker(busy, "Another change.");
  // Its files changed, which clears the review: the answer is about work that is gone, and nothing merges.
  await until(() => gateway.readWorker(busy).worker.state === "running", "the worker to be running");
  await gateway.answerCard(card.pending_card, { optionId: "merge" }, actor);
  await until(() => world.bossPrompts().includes("chose to merge"), "the conductor to be told");
  assert.equal(gateway.readWorker(busy).worker.merged ?? false, false);
});

test("a project that requires review refuses as before, and an unreviewed or approved worker merges with no card", async () => {
  await fresh({ review: { mode: "required" } });
  const refused = await reviewedWorker("MR-REQ", REQUEST);
  await assert.rejects(gateway.handleTool(conductor, "task_merge", { worker_id: refused }), /asked for changes, and this project does not merge without an approving review/);
  assert.equal(openCards("merge_review").length, 0);

  await fresh();
  world.onPrompt = async (session) => {
    if (session.isBoss) return;
    const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    writeFileSync(join(me.cwd, "plain.js"), "exports.y = 2;\n");
    await report(me.id, "Done.");
  };
  const plain = await gateway.startWorker({ taskId: "MR-PLAIN", brief: "x" });
  await until(() => gateway.readWorker(plain.id).worker.state === "idle", "idle");
  const merged = (await gateway.handleTool(conductor, "task_merge", { worker_id: plain.id })) as { merged: boolean };
  assert.equal(merged.merged, true);
  assert.equal(openCards("merge_review").length, 0);
});

// ---- 4. an agent the person named ------------------------------------------------------

async function startFromChat(message: string, args: Record<string, unknown> = {}): Promise<{ started: unknown }> {
  let started: unknown;
  world.onPrompt = async (session) => {
    if (!session.isBoss || started !== undefined) return "";
    started = await gateway.handleTool(conductor, "worker_start", { task: "NAME-1", brief: "write the notes api", ...args });
    return "ok";
  };
  gateway.chat(message);
  await until(() => started !== undefined, "the conductor to call worker_start");
  return { started };
}

const NO_DEFAULT = { defaultWorkerProfile: undefined, workerMode: "ask" as const };

test("an agent named in the human's message starts the worker with no card; the worker started line names it", async () => {
  await fresh(NO_DEFAULT);
  const { started } = await startFromChat("have a Kiro worker write the notes API");
  assert.equal((started as { agent: string }).agent, "kiro");
  assert.equal(openCards("agent_choice").length, 0);
  const line = events.find((e) => e.type === "worker.started");
  assert.equal(line?.type === "worker.started" ? line.worker.agent : "", "kiro");
});

test("two agents named, or none, raise the card as before", async () => {
  await fresh(NO_DEFAULT);
  const two = await startFromChat("have kiro or codex write it");
  assert.ok("pending_card" in (two.started as object) || "card" in (two.started as object), JSON.stringify(two.started));
  assert.equal(openCards("agent_choice").length, 1);

  await fresh(NO_DEFAULT);
  await startFromChat("write the notes API");
  assert.equal(openCards("agent_choice").length, 1);

  await fresh(NO_DEFAULT);
  await startFromChat("have a kirov worker write it");
  assert.equal(openCards("agent_choice").length, 1, "a longer word is not the agent");
});

test("the conductor's own profile wins over what the message names, and a worker started outside a human turn raises the card", async () => {
  await fresh(NO_DEFAULT);
  const { started } = await startFromChat("have kiro write it", { profile: "codex" });
  assert.equal((started as { agent: string }).agent, "codex");
  assert.equal(openCards("agent_choice").length, 0);

  await fresh(NO_DEFAULT);
  const direct = await gateway.handleTool(conductor, "worker_start", { task: "NAME-2", brief: "x" });
  assert.ok("pending_card" in (direct as object), JSON.stringify(direct));
  assert.equal(openCards("agent_choice").length, 1);
});

test("an agent that is not usable is not matched", async () => {
  await fresh({ ...NO_DEFAULT, availableProfiles: ["alpha", "kiro"] });
  await startFromChat("have codex write it");
  assert.equal(openCards("agent_choice").length, 1);
});

// ---- 5. the conductor's login failure --------------------------------------------------

test("a conductor that is not logged in says which agent, its own error, and what to do", async () => {
  await fresh();
  world.onPrompt = (session) => {
    if (session.isBoss) throw new Error("Authentication required\n  at somewhere");
  };
  gateway.chat("hello");
  await until(() => chatReplies().some((t) => t.startsWith("The conductor failed")), "the failure message");
  assert.equal(
    chatReplies().find((t) => t.startsWith("The conductor failed")),
    "The conductor failed: boss could not log in (Authentication required at somewhere). Check that boss runs and is logged in (tacet doctor --prompt boss), then send a message to try again.",
  );
});

test("another conductor failure keeps its own wording", async () => {
  await fresh();
  world.onPrompt = (session) => {
    if (session.isBoss) throw new Error("connection closed");
  };
  gateway.chat("hello");
  await until(() => chatReplies().some((t) => t.startsWith("The conductor failed")), "the failure message");
  assert.equal(chatReplies().find((t) => t.startsWith("The conductor failed")), "The conductor failed: connection closed. Send a message to restart it.");
});

test("a worker that is not logged in says which agent, its own error, and what to do", async () => {
  await fresh();
  world.onPrompt = (session) => {
    if (!session.isBoss) throw new Error("Authentication required");
  };
  const worker = await gateway.startWorker({ taskId: "LOGIN-1", brief: "x" });
  // The state is set first and the message is rewritten after the process is looked at.
  await until(() => /not logged in/.test(gateway.readWorker(worker.id).worker.error ?? ""), "the failure message");
  assert.equal(gateway.readWorker(worker.id).worker.error, "alpha is not logged in (Authentication required). Check that alpha runs and is logged in (tacet doctor --prompt alpha), then retry");
});
