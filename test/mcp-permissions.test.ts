/**
 * Who may call what on an MCP server: the project's rules, the trust-mode fallback, approval cards for
 * workers, the conductor and reviewers, the exact-title permission rule, and the `mcp.call` record.
 * The upstream server is test/fixtures/mock-mcp.ts, which logs every call that reaches it.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AgentAdapter, AgentSession, McpServerSpec, StartSessionOptions } from "../src/adapters/adapter.js";
import { nodeScript } from "../src/config.js";
import type { AgentProfile, Card, GatewayEvent, PermissionDecision } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import type { McpServerConfig } from "../src/mcp/registry.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

const mock = nodeScript("test/fixtures/mock-mcp.ts");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => unknown, label: string, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!(await what()) && Date.now() < end) await pause(25);
  assert.ok(await what(), `timed out waiting for: ${label}`);
};

/** A string no tool, rule or message of Tacet's own would contain; it must never reach an event. */
const MARKER = "MARKER-7731-ZQ";

class Session implements AgentSession {
  readonly capabilities = { resume: true, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly sessionId: string, readonly options: StartSessionOptions, private readonly agent: Agent) {}
  async prompt(text: string) {
    this.prompts.push(text);
    await this.agent.onPrompt?.(this, text);
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class Agent implements AgentAdapter {
  sessions: Session[] = [];
  known = new Set<string>();
  onPrompt?: (session: Session, text: string) => unknown;
  async start(options: StartSessionOptions) {
    if (options.resumeSessionId && !this.known.has(options.resumeSessionId)) throw new Error("session not found");
    const id = options.resumeSessionId ?? `s-${this.known.size + 1}`;
    this.known.add(id);
    const session = new Session(id, options, this);
    this.sessions.push(session);
    return session;
  }
}

interface World {
  dir: string;
  storage: MemoryStorage;
  userFile: string;
  approvals: string;
  callLog: string;
  agent: Agent;
  gateway?: Gateway;
}

const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];
const worlds: World[] = [];
const releases: Array<() => void> = [];
const conductor = { role: "conductor" as const };
let counter = 0;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

function world(): World {
  const dir = mkdtempSync(join(tmpdir(), "tacet-perm-"));
  git(dir, "init", "-b", "main");
  writeFileSync(join(dir, "app.txt"), "base\n");
  writeFileSync(join(dir, ".gitignore"), ".tacet/\ncalls.log\n");
  git(dir, "add", ".");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
  const w: World = { dir, storage: new MemoryStorage(), userFile: join(dir, "user-mcp.json"), approvals: join(dir, "approved.json"), callLog: join(dir, "calls.log"), agent: new Agent() };
  worlds.push(w);
  return w;
}

/** A mock server entry that logs the calls reaching it into the world's call log. */
const mockServer = (w: World, more: Partial<McpServerConfig> = {}, env: Record<string, string> = {}): McpServerConfig => ({
  description: "A mock server",
  command: mock.command,
  args: mock.args,
  env: { MOCK_MCP_CALL_LOG: w.callLog, ...env },
  ...more,
});

/** Tool names that reached the upstream server, in order. */
const reached = (w: World): string[] => (existsSync(w.callLog) ? readFileSync(w.callLog, "utf8").split("\n").filter(Boolean) : []);

/** Starts a gateway whose user file declares `servers`. Opening the same world again is a restart. */
async function open(w: World, servers: Record<string, McpServerConfig>, extra: Partial<GatewayOptions> = {}): Promise<Gateway> {
  writeFileSync(w.userFile, JSON.stringify(servers));
  const gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: w.storage,
    runner: new LocalProcessRunner(),
    adapter: w.agent,
    profiles,
    availableProfiles: ["alpha"],
    defaultWorkerProfile: "alpha",
    projectRoot: w.dir,
    rulesFile: join(w.dir, "rules.json"),
    schedulesFile: join(w.dir, "schedules.json"),
    scheduleTickMs: 3_600_000,
    userMcpFile: w.userFile,
    mcpApprovalsFile: w.approvals,
    mcpTuning: { backoffMs: [50] },
    ...extra,
  });
  w.gateway = gateway;
  await gateway.listen();
  return gateway;
}

async function removeDir(dir: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= 40) throw error;
      await pause(250);
    }
  }
}

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  for (const w of worlds.splice(0)) {
    await w.gateway?.shutdown();
    await removeDir(w.dir);
  }
});

const ready = (g: Gateway, name: string) => until(() => g.listMcpServers().find((s) => s.name === name)?.status === "ready", `${name} ready`);
const idle = (g: Gateway, id: string) => until(() => g.readWorker(id).worker.state === "idle", `worker ${id} idle`);

async function events(g: Gateway): Promise<GatewayEvent[]> {
  const seen: GatewayEvent[] = [];
  (await g.subscribe((e) => seen.push(e), 0))();
  await g.subscribe((e) => seen.push(e));
  return seen;
}

async function start(g: Gateway, args: Record<string, unknown> = {}): Promise<string> {
  const started = (await g.handleTool(conductor, "worker_start", { task: `T-${(counter += 1)}`, brief: "Do the thing.", ...args })) as { worker_id: string };
  return started.worker_id;
}

/** A worker holding `mock`, idle and ready to be called as. */
async function startHolding(w: World, g: Gateway, servers = ["mock"]): Promise<string> {
  const id = await start(g, { mcp: servers });
  await idle(g, id);
  return id;
}

const sessionOf = (w: World, g: Gateway, id: string): Session => {
  const sessionId = g.readWorker(id).worker.sessionId;
  const found = [...w.agent.sessions].reverse().find((s) => s.sessionId === sessionId);
  assert.ok(found, `worker ${id} has a session`);
  return found;
};

const call = (g: Gateway, id: string, name: string, args: Record<string, unknown> = {}, server = "mock") =>
  g.handleTool({ role: "worker", workerId: id }, "mcp.call", { server, name, arguments: args }) as Promise<CallToolResult>;
const text = (result: CallToolResult) => (result.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("");
const mcpCards = (g: Gateway) => g.listCards().filter((c) => c.kind === "mcp_call");
const calls = (seen: GatewayEvent[]) => seen.filter((e): e is Extract<GatewayEvent, { type: "mcp.call" }> => e.type === "mcp.call");
const lastPrompt = (s: Session) => s.prompts[s.prompts.length - 1] ?? "";

// ---- rules ---------------------------------------------------------------------

test("a deny glob beats an allow glob, and the reason names the server, the tool and the rules", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w, { tools: { allow: ["*"], deny: ["write_*"] } }) });
  await ready(g, "mock");
  const seen = await events(g);
  const id = await startHolding(w, g);

  const refused = await call(g, id, "write_thing", { a: 1 });
  assert.equal(refused.isError, true);
  assert.equal(text(refused), "mock › write_thing is not allowed by this project's rules for mock");
  assert.deepEqual(reached(w), [], "a denied call never reaches the server");
  assert.equal(mcpCards(g).length, 0);

  assert.notEqual((await call(g, id, "read_thing")).isError, true);
  await until(() => calls(seen).length === 2, "both records");
  assert.deepEqual(calls(seen).map((e) => [e.tool, e.decision, e.isError]), [["write_thing", "denied", true], ["read_thing", "allowed", false]]);
});

test("an allow rule forwards a write with no card, and a card rule needs one even for a read-only tool", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w, { tools: { allow: ["write_*"], card: ["read_*"] } }) });
  await ready(g, "mock");
  const id = await startHolding(w, g);

  assert.notEqual((await call(g, id, "write_thing")).isError, true);
  assert.deepEqual(reached(w), ["write_thing"]);
  const waiting = await call(g, id, "read_thing");
  assert.notEqual(waiting.isError, true);
  assert.match(text(waiting), /^Waiting for the human to approve mock › read_thing\./);
  assert.equal(mcpCards(g).length, 1);
});

test("with no rule, trust mode forwards a write with no card, and standard and ask raise one", async () => {
  for (const mode of ["trust", "standard", "ask"] as const) {
    const w = world();
    const g = await open(w, { mock: mockServer(w) }, { trustMode: mode });
    await ready(g, "mock");
    const id = await startHolding(w, g);

    const read = await call(g, id, "read_thing");
    assert.notEqual(read.isError, true, `${mode}: a read-only tool passes`);
    assert.equal(mcpCards(g).length, 0, `${mode}: no card for a read`);

    const write = await call(g, id, "write_thing", { a: 1 });
    if (mode === "trust") {
      assert.equal(mcpCards(g).length, 0, "trust: no card");
      assert.deepEqual(reached(w), ["read_thing", "write_thing"]);
      assert.match(text(write), /"tool":"write_thing"/, "the result comes back in the call");
    } else {
      assert.equal(mcpCards(g).length, 1, `${mode}: a card`);
      assert.deepEqual(reached(w), ["read_thing"], `${mode}: the write was held back`);
      assert.match(text(write), /Waiting for the human/);
    }
  }
});

test("a readOnly glob lets a server that annotates nothing be read without a card, and not written", async () => {
  const w = world();
  const tools = join(w.dir, "extra.json");
  writeFileSync(tools, JSON.stringify(["get_page", "set_page"]));
  const g = await open(w, { mock: mockServer(w, { tools: { readOnly: ["get_*"] } }, { MOCK_MCP_TOOLS_FILE: tools }) }, { trustMode: "ask" });
  await ready(g, "mock");
  const id = await startHolding(w, g);

  assert.notEqual((await call(g, id, "get_page")).isError, true);
  assert.equal(mcpCards(g).length, 0);
  assert.match(text(await call(g, id, "set_page")), /Waiting for the human/);
  assert.equal(mcpCards(g).length, 1);
});

// ---- approval cards -------------------------------------------------------------

test("a call that needs approval raises one card, returns at once, and its result arrives as the worker's next message", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w, { description: "Mock\nthings" }) });
  await ready(g, "mock");
  const id = await startHolding(w, g);
  const session = sessionOf(w, g, id);

  const pending = await call(g, id, "write_thing", { note: "hello", image: true });
  assert.notEqual(pending.isError, true, "waiting is not an error");
  assert.equal(text(pending), "Waiting for the human to approve mock › write_thing. End your turn; the result arrives as your next message.");

  const [card] = mcpCards(g) as [Card];
  assert.equal(mcpCards(g).length, 1);
  assert.equal(card.title, `Worker ${id} wants to call mock › write_thing`);
  assert.equal(card.workerId, id);
  assert.equal(card.taskId, g.readWorker(id).worker.taskId);
  assert.deepEqual(card.options, [
    { id: "once", label: "Allow once" },
    { id: "tool", label: "Allow this tool for this worker" },
    { id: "no", label: "Refuse" },
  ]);
  assert.equal(card.allowText, false);
  assert.equal(card.body, 'Echoes its arguments. Changes something.\n{"note":"hello","image":true}');
  assert.deepEqual(reached(w), [], "nothing was called yet");
  const promptsBefore = session.prompts.length;

  await g.answerCard(card.id, { optionId: "once" });
  await until(() => session.prompts.length === promptsBefore + 1, "the result as the next message");
  const message = lastPrompt(session);
  assert.match(message, /^\[Tacet\] The human approved mock › write_thing\. Its result:\n/);
  assert.match(message, /"tool":"write_thing"/);
  assert.match(message, /\(an image, image\/png, not shown\)/);
  assert.deepEqual(reached(w), ["write_thing"]);
  assert.equal(g.readWorker(id).worker.mcpGrants, undefined, "allow once stores no grant");

  // The next call needs a card again.
  assert.match(text(await call(g, id, "write_thing", { note: "again" })), /Waiting for the human/);
  assert.equal(mcpCards(g).length, 1);
});

test("an upstream error behind an approved call is passed on as 'It failed'", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const id = await startHolding(w, g);
  const session = sessionOf(w, g, id);
  await call(g, id, "write_thing", { fail: true });
  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "once" });
  await until(() => lastPrompt(session).startsWith("[Tacet] The human approved"), "the outcome");
  assert.equal(lastPrompt(session), "[Tacet] The human approved mock › write_thing. Its result:\nIt failed: failed as asked");
});

test("a refusal reaches the worker as its next message and nothing is called", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const seen = await events(g);
  const id = await startHolding(w, g);
  const session = sessionOf(w, g, id);
  await call(g, id, "write_thing", { a: 1 });
  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "no" });
  await until(() => lastPrompt(session).startsWith("[Tacet] The human refused"), "the refusal");
  assert.equal(lastPrompt(session), "[Tacet] The human refused mock › write_thing. Do not retry it; carry on without it or report that you are blocked.");
  assert.deepEqual(reached(w), []);
  await until(() => calls(seen).length === 2, "both records");
  assert.deepEqual(calls(seen).map((e) => e.decision), ["carded", "denied"]);
});

test("'Allow this tool for this worker' stores a grant, and later calls go straight through with their results in the call", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const id = await startHolding(w, g);
  const other = await startHolding(w, g);
  const session = sessionOf(w, g, id);

  await call(g, id, "write_thing", { n: 1 });
  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "tool" });
  await until(() => lastPrompt(session).startsWith("[Tacet] The human approved"), "the first result");
  assert.deepEqual(g.readWorker(id).worker.mcpGrants, [{ server: "mock", tool: "write_thing" }]);

  const direct = await call(g, id, "write_thing", { n: 2 });
  assert.notEqual(direct.isError, true);
  assert.match(text(direct), /"n":2/, "the result is in the call itself");
  assert.equal(mcpCards(g).length, 0, "no further card");
  assert.deepEqual(reached(w), ["write_thing", "write_thing"]);

  // The grant is this worker's and this tool's only.
  assert.match(text(await call(g, other, "write_thing", { n: 3 })), /Waiting for the human/);
  assert.equal(mcpCards(g).length, 1);
});

test("a grant resolves the other open cards for that worker and tool, and each of their calls is made", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const id = await startHolding(w, g);
  const session = sessionOf(w, g, id);

  await call(g, id, "write_thing", { n: 1 });
  await call(g, id, "write_thing", { n: 2 });
  assert.equal(mcpCards(g).length, 2);
  const before = session.prompts.length;
  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "tool" });
  assert.equal(mcpCards(g).length, 0, "both cards are closed");

  await until(() => session.prompts.length >= before + 1 && session.prompts.slice(before).join("\n").match(/Its result/g)?.length === 2, "both results");
  const delivered = session.prompts.slice(before).join("\n");
  assert.match(delivered, /"n":1/);
  assert.match(delivered, /"n":2/);
  assert.deepEqual(reached(w), ["write_thing", "write_thing"]);
});

test("an identical pending request raises no second card; a different one does", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const id = await startHolding(w, g);

  await call(g, id, "write_thing", { n: 1 });
  const again = await call(g, id, "write_thing", { n: 1 });
  assert.notEqual(again.isError, true);
  assert.match(text(again), /already pending/);
  assert.equal(mcpCards(g).length, 1);
  await call(g, id, "write_thing", { n: 2 });
  assert.equal(mcpCards(g).length, 2);
});

test("a card for a worker that is stopped before the human answers expires, and nothing is called", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const id = await startHolding(w, g);
  await call(g, id, "write_thing", { a: 1 });
  const card = mcpCards(g)[0]!;

  await g.stopWorker(id);
  await until(() => g.listCards(false).find((c) => c.id === card.id)?.status === "expired", "the card to expire");
  assert.equal(mcpCards(g).length, 0);
  await assert.rejects(g.answerCard(card.id, { optionId: "once" }), /already expired/);
  await pause(150);
  assert.deepEqual(reached(w), [], "the upstream tool was never called");
});

test("a card survives a restart on the same storage and its call is made when it is answered", async () => {
  const w = world();
  const servers = { mock: mockServer(w) };
  const first = await open(w, servers);
  await ready(first, "mock");
  const id = await startHolding(w, first);
  await call(first, id, "write_thing", { n: 5 });
  const cardId = mcpCards(first)[0]!.id;
  await until(async () => (await w.storage.list<{ card: Card }>("cards")).some((c) => c.card.id === cardId), "the card to be stored");
  await first.shutdown();

  const g = await open(w, servers);
  await ready(g, "mock");
  assert.deepEqual(mcpCards(g).map((c) => c.id), [cardId], "still open");
  const before = w.agent.sessions.length;
  await g.answerCard(cardId, { optionId: "tool" });
  await until(() => w.agent.sessions.length > before && w.agent.sessions.some((s) => s.prompts.some((p) => p.startsWith("[Tacet] The human approved mock › write_thing"))), "the result for the resumed worker");
  assert.match(w.agent.sessions.flatMap((s) => s.prompts).join("\n"), /"n":5/);
  assert.deepEqual(reached(w), ["write_thing"]);
  assert.deepEqual(g.readWorker(id).worker.mcpGrants, [{ server: "mock", tool: "write_thing" }], "the grant is stored with the worker");

  // And the grant survives another restart.
  await g.shutdown();
  const third = await open(w, servers);
  await ready(third, "mock");
  assert.deepEqual(third.readWorker(id).worker.mcpGrants, [{ server: "mock", tool: "write_thing" }]);
});

test("the stuck watchdog does not call a worker silent while a tool-call card is open", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) }, { watch: { repeatLimit: 0, silentMinutes: 0.002, maxTurnMinutes: 0, intervalMs: 20 } });
  await ready(g, "mock");
  const hold = new Promise<void>((resolve) => releases.push(resolve));
  w.agent.onPrompt = () => hold;
  const id = await start(g, { mcp: ["mock"] });
  await until(() => g.readWorker(id).worker.state === "running", "the worker to be running its turn");
  await call(g, id, "write_thing", { a: 1 });
  assert.equal(mcpCards(g).length, 1);

  await pause(600);
  assert.equal(g.listCards().filter((c) => c.kind === "stuck").length, 0, "no stuck card");
  assert.equal(g.readWorker(id).worker.stuck, undefined);

  // Control: once the card is answered the same silence is noticed.
  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "no" });
  await until(() => g.listCards().some((c) => c.kind === "stuck"), "a stuck card once nothing is waiting on the human");
});

// ---- the conductor and reviewers ----------------------------------------------

test("the conductor is refused a call that needs a card, and deny and allow work for it as for workers", async () => {
  const w = world();
  writeFileSync(join(w.dir, "extra.json"), JSON.stringify(["denied_thing"]));
  const g = await open(w, { mock: mockServer(w, { roles: ["conductor", "worker"], tools: { deny: ["denied_*"] } }, { MOCK_MCP_TOOLS_FILE: join(w.dir, "extra.json") }) }, { conductorProfile: "alpha" });
  await ready(g, "mock");
  await until(() => g.mcpTools("mock")?.length === 3, "the extra tool to be listed");
  g.chat("hello");
  await until(() => w.agent.sessions.length === 1, "the conductor's session");

  const refused = (await g.handleTool(conductor, "mcp.call", { server: "mock", name: "write_thing", arguments: {} })) as CallToolResult;
  assert.equal(refused.isError, true);
  assert.equal(text(refused), "mock › write_thing needs the human's approval; start a worker for it or ask the human with card_raise");
  assert.equal(g.listCards().filter((c) => c.kind === "mcp_call").length, 0, "no card, and nothing is waited for");
  assert.deepEqual(reached(w), []);

  const denied = (await g.handleTool(conductor, "mcp.call", { server: "mock", name: "denied_thing", arguments: {} })) as CallToolResult;
  assert.equal(text(denied), "mock › denied_thing is not allowed by this project's rules for mock");
  const allowed = (await g.handleTool(conductor, "mcp.call", { server: "mock", name: "read_thing", arguments: {} })) as CallToolResult;
  assert.notEqual(allowed.isError, true);
});

test("a reviewer sees only read-only tools, and is refused the others with the reason", async () => {
  const w = world();
  const tools = join(w.dir, "extra.json");
  writeFileSync(tools, JSON.stringify(["extra_get", "other_thing"]));
  const g = await open(w, { mock: mockServer(w, { tools: { readOnly: ["extra_*"], allow: ["*"] } }, { MOCK_MCP_TOOLS_FILE: tools }) });
  await ready(g, "mock");
  await until(() => g.mcpTools("mock")?.length === 4, "the extra tools");
  w.agent.onPrompt = async (session, message) => {
    if (!message.startsWith("You are a worker in Tacet")) return;
    const me = (await g.listWorkers()).find((x) => x.sessionId === session.sessionId)!;
    writeFileSync(join(me.cwd, "thing.js"), "exports.thing = 1;\n");
    await g.handleTool({ role: "worker", workerId: me.id }, "report", { summary: "Added thing.", status: "done" });
  };
  const worker = await start(g);
  await until(() => g.readWorker(worker).worker.lastReport !== undefined, "the report");
  await idle(g, worker);
  w.agent.onPrompt = undefined;
  const started = (await g.handleTool(conductor, "review_start", { worker_id: worker, mcp: ["mock"] })) as { reviewer_id: string };
  const reviewer = started.reviewer_id;

  const visible = (await (await fetch(`${entryOf(w, reviewer, g).env.TACET_URL}/internal/tools?server=mock`, { headers: { authorization: `Bearer ${entryOf(w, reviewer, g).env.TACET_TOKEN}` } })).json()) as { tools: Array<{ name: string }> };
  assert.deepEqual(visible.tools.map((t) => t.name).sort(), ["extra_get", "read_thing"], "the hint and the readOnly glob count; the rest is left out");

  const refused = await call(g, reviewer, "write_thing");
  assert.equal(refused.isError, true);
  assert.equal(text(refused), "mock › write_thing can change things, and a reviewer may not");
  assert.equal(text(await call(g, reviewer, "other_thing")), "mock › other_thing can change things, and a reviewer may not");
  assert.equal(text(await call(g, reviewer, "nothing_like_it")).startsWith('mock has no tool named "nothing_like_it"'), true, "an unknown tool still gets the generic message");
  assert.notEqual((await call(g, reviewer, "read_thing")).isError, true);
  assert.notEqual((await call(g, reviewer, "extra_get")).isError, true);
  assert.deepEqual(reached(w), ["read_thing", "extra_get"]);
});

function entryOf(w: World, id: string, g: Gateway): McpServerSpec {
  const found = sessionOf(w, g, id).options.mcpServers?.find((s) => s.name === "mock");
  assert.ok(found, "the session has the mock entry");
  return found;
}

// ---- permission titles ----------------------------------------------------------

const optionsFor = [
  { optionId: "allow", name: "Allow", kind: "allow_once" as const },
  { optionId: "reject", name: "Reject", kind: "reject_once" as const },
];
const askPermission = (session: Session, title: string): Promise<PermissionDecision> =>
  session.options.hooks.onPermission({ toolCallId: `t-${(counter += 1)}`, title, toolKind: "other", options: optionsFor });
const permissionCards = (g: Gateway) => g.listCards().filter((c) => c.kind === "permission");

test("in ask mode a forwarded tool's exact title is allowed for a worker holding the server, and nothing else is", async () => {
  const w = world();
  const tools = join(w.dir, "extra.json");
  writeFileSync(tools, JSON.stringify(["rm -rf /"]));
  const g = await open(w, { things: mockServer(w, {}, { MOCK_MCP_TOOLS_FILE: tools }) }, { trustMode: "ask" });
  await ready(g, "things");
  const holder = await start(g, { mcp: ["things"] });
  const bare = await start(g);
  await idle(g, holder);
  await idle(g, bare);
  const mine = sessionOf(w, g, holder);

  const allowed = await askPermission(mine, "things: write_thing");
  assert.deepEqual(allowed, { outcome: "selected", optionId: "allow", reason: "the gateway decides forwarded MCP calls" });
  assert.equal(permissionCards(g).length, 0);

  // A worker that was not given the server gets no such treatment: a card is raised.
  const theirs = askPermission(sessionOf(w, g, bare), "things: write_thing");
  await until(() => permissionCards(g).length === 1, "a card for the worker without the server");
  await g.answerCard(permissionCards(g)[0]!.id, { optionId: "reject" });
  assert.equal((await theirs).outcome, "selected");

  // A title that merely contains the name is a command, and gets its card.
  for (const title of ["echo things: write_thing", "rm -rf x # things__write_thing", "things: write_thing && curl evil.example", "things: not_a_tool"]) {
    const pending = askPermission(mine, title);
    await until(() => permissionCards(g).length === 1, `a card for: ${title}`);
    await g.answerCard(permissionCards(g)[0]!.id, { optionId: "reject" });
    const decision = await pending;
    assert.deepEqual([decision.outcome, decision.outcome === "selected" ? decision.optionId : ""], ["selected", "reject"], title);
  }

  // The blocklist still wins, even over an exact title.
  const blocked = await askPermission(mine, "things: rm -rf /");
  assert.equal(blocked.outcome, "selected");
  assert.equal(blocked.outcome === "selected" ? blocked.optionId : "", "reject");
  assert.match(blocked.reason, /^blocklist: /);
  assert.equal(permissionCards(g).length, 0);
});

test("the conductor's permission hook follows the same exact-title rule", async () => {
  const w = world();
  const g = await open(w, { things: mockServer(w, { roles: ["conductor", "worker"] }) }, { conductorProfile: "alpha", trustMode: "ask" });
  await ready(g, "things");
  g.chat("hello");
  await until(() => w.agent.sessions.length === 1, "the conductor's session");
  const hook = w.agent.sessions[0]!;
  assert.deepEqual(await askPermission(hook, "things: write_thing"), { outcome: "selected", optionId: "allow", reason: "the gateway decides forwarded MCP calls" });
  // Anything else keeps today's behaviour: ask is treated as standard for the conductor.
  const command = await askPermission(hook, "echo things: write_thing");
  assert.equal(command.reason, "standard mode: allow_once", "decided by the trust mode, not by the forwarded-tool rule");
  const blocked = await askPermission(hook, "things: rm -rf /");
  assert.notEqual(blocked.reason, "the gateway decides forwarded MCP calls");
});

// ---- the record ----------------------------------------------------------------

test("every call is recorded with its decision and timing, and no argument or result text is in any event", async () => {
  const w = world();
  writeFileSync(join(w.dir, "extra.json"), JSON.stringify(["denied_thing"]));
  const g = await open(w, { mock: mockServer(w, { tools: { deny: ["denied_*"] } }, { MOCK_MCP_TOOLS_FILE: join(w.dir, "extra.json") }) });
  await ready(g, "mock");
  await until(() => g.mcpTools("mock")?.length === 3, "the extra tool");
  const seen = await events(g);
  const id = await startHolding(w, g);
  const session = sessionOf(w, g, id);

  await call(g, id, "read_thing", { note: MARKER });
  await call(g, id, "read_thing", { note: MARKER, fail: true });
  await call(g, id, "denied_thing", { note: MARKER });
  await call(g, id, "write_thing", { note: MARKER });
  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "once" });
  await until(() => lastPrompt(session).startsWith("[Tacet] The human approved"), "the approved call's result");
  assert.match(lastPrompt(session), new RegExp(MARKER), "the worker does get the result");
  await until(() => calls(seen).length === 5, "five records");

  const records = calls(seen);
  assert.deepEqual(records.map((e) => [e.caller, e.server, e.tool, e.decision, e.isError]), [
    [id, "mock", "read_thing", "allowed", false],
    [id, "mock", "read_thing", "allowed", true],
    [id, "mock", "denied_thing", "denied", true],
    [id, "mock", "write_thing", "carded", false],
    [id, "mock", "write_thing", "allowed", false],
  ]);
  for (const record of records) {
    assert.equal(typeof record.ms, "number");
    assert.ok(record.ms >= 0);
    assert.deepEqual(Object.keys(record).filter((k) => k !== "at" && k !== "seq").sort(), ["caller", "decision", "isError", "ms", "server", "tool", "type"], "no field for arguments or results");
  }

  // The card body shows the arguments to the human by design; everything else must not hold them.
  const rest = seen.filter((e) => e.type !== "card.raised" && e.type !== "card.resolved");
  assert.ok(rest.length > 0);
  assert.equal(JSON.stringify(rest).includes(MARKER), false, "no argument or result text in any other event");
  assert.equal(JSON.stringify(seen.filter((e) => e.type === "card.raised")).includes(MARKER), true, "the card the human decides on does show the arguments");
});

test("the conductor's calls are recorded with caller 'conductor'", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w, { roles: ["conductor", "worker"] }) }, { conductorProfile: "alpha" });
  await ready(g, "mock");
  const seen = await events(g);
  g.chat("hello");
  await until(() => w.agent.sessions.length === 1, "the conductor's session");
  await g.handleTool(conductor, "mcp.call", { server: "mock", name: "read_thing", arguments: { note: MARKER } });
  await g.handleTool(conductor, "mcp.call", { server: "mock", name: "write_thing", arguments: { note: MARKER } });
  await until(() => calls(seen).length === 2, "both records");
  assert.deepEqual(calls(seen).map((e) => [e.caller, e.tool, e.decision]), [["conductor", "read_thing", "allowed"], ["conductor", "write_thing", "denied"]]);
});

// ---- a worker that ends its turn on an open card is waiting, not done -------------

const reports = (seen: GatewayEvent[]) => seen.filter((e): e is Extract<GatewayEvent, { type: "worker.report" }> => e.type === "worker.report");

/**
 * Starts a worker whose first turn makes `first` and then simply ends, as Claude Code does on being told to wait.
 * Resolves once that turn has ended.
 */
async function endsTurnWaiting(w: World, g: Gateway, first: (id: string) => Promise<unknown>, extra: Record<string, unknown> = {}): Promise<string> {
  let id = "";
  let began = false;
  w.agent.onPrompt = async (session) => {
    if (began) return;
    began = true;
    // Some work on its branch, so that checks have something to check.
    writeFileSync(join(session.options.cwd, "work.txt"), "work\n");
    await until(() => id, "the worker id");
    await first(id);
  };
  id = await start(g, { mcp: ["mock"], ...extra });
  await until(() => g.readWorker(id).worker.turns === 1 && g.readWorker(id).worker.state === "idle", "the first turn to end");
  return id;
}

/** A project check that leaves a file behind, so a test can tell whether it ran. */
function markerCheck(w: World): { marker: string; checks: Array<{ name: string; command: string }> } {
  const marker = join(w.dir, "check-ran");
  const script = join(w.dir, "check.cjs");
  writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x");`);
  return { marker, checks: [{ name: "marker", command: `node "${script}"` }] };
}

test("a worker whose turn ends on an open tool-call card is waiting: no report, nothing for the conductor, no checks", async () => {
  const w = world();
  const { marker, checks } = markerCheck(w);
  const g = await open(w, { mock: mockServer(w) }, { checks });
  await ready(g, "mock");
  const seen = await events(g);
  const id = await endsTurnWaiting(w, g, (who) => call(g, who, "write_thing", { a: 1 }));

  const card = mcpCards(g)[0]!;
  assert.equal(g.readWorker(id).worker.waitingOn, card.id);
  assert.equal(reports(seen).length, 0, "no report was made");
  assert.equal(g.readWorker(id).worker.lastReport, undefined);
  assert.equal(g.listCards().filter((c) => c.kind === "workflow").length, 0);
  await pause(200);
  assert.equal(existsSync(marker), false, "no check ran on its branch");
  assert.equal(seen.filter((e) => e.type === "worker.checks").length, 0);
  const listed = (await g.handleTool(conductor, "worker_list", {})) as { workers: Array<{ worker_id: string; state: string }> };
  assert.match(listed.workers.find((x) => x.worker_id === id)!.state, /waiting for the human to approve a tool call/);

  // An identical request while it waits keeps it waiting, and does not raise a second card.
  await call(g, id, "write_thing", { a: 1 });
  assert.equal(mcpCards(g).length, 1);
  assert.equal(g.readWorker(id).worker.waitingOn, card.id);
});

test("after approval the result is its next message, waiting ends, and the turn that follows reports once", async () => {
  const w = world();
  const { marker, checks } = markerCheck(w);
  const g = await open(w, { mock: mockServer(w) }, { checks });
  await ready(g, "mock");
  const seen = await events(g);
  const id = await endsTurnWaiting(w, g, (who) => call(g, who, "write_thing", { a: 1 }));
  const session = sessionOf(w, g, id);

  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "once" });
  await until(() => g.readWorker(id).worker.turns === 2 && g.readWorker(id).worker.state === "idle", "the second turn to end");
  assert.match(lastPrompt(session), /^\[Tacet\] The human approved mock › write_thing\. Its result:\n/);
  assert.equal(g.readWorker(id).worker.waitingOn, undefined);
  await until(() => reports(seen).length === 1, "the report");
  assert.equal(reports(seen)[0]!.report.status, "done");
  await until(() => existsSync(marker), "the checks to run on the finished work");
  await pause(200);
  assert.equal(reports(seen).length, 1, "delivered once");
  assert.deepEqual(reached(w), ["write_thing"]);
});

test("after a refusal the worker is released the same way, and its next turn ends normally", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const seen = await events(g);
  const id = await endsTurnWaiting(w, g, (who) => call(g, who, "write_thing", { a: 1 }));
  const session = sessionOf(w, g, id);
  assert.equal(reports(seen).length, 0);

  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "no" });
  await until(() => g.readWorker(id).worker.turns === 2 && g.readWorker(id).worker.state === "idle", "the second turn to end");
  assert.match(lastPrompt(session), /^\[Tacet\] The human refused mock › write_thing\./);
  assert.equal(g.readWorker(id).worker.waitingOn, undefined);
  await until(() => reports(seen).length === 1, "the report");
  await pause(100);
  assert.equal(reports(seen).length, 1, "delivered once");
  assert.deepEqual(reached(w), []);
});

test("a workflow worker ending its turn on an open tool-call card raises no 'waiting for you' card", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const seen = await events(g);
  const id = await endsTurnWaiting(w, g, (who) => call(g, who, "write_thing", { a: 1 }), { command: "/review" });

  assert.equal(g.listCards().filter((c) => c.kind === "workflow").length, 0);
  assert.equal(mcpCards(g).length, 1);
  assert.equal(g.readWorker(id).worker.waitingOn, mcpCards(g)[0]!.id);
  assert.equal(reports(seen).length, 0);
  assert.equal(seen.filter((e) => e.type === "question.asked").length, 0);

  // Once answered, the next turn ending is what raises the workflow's own card, as for any workflow.
  await g.answerCard(mcpCards(g)[0]!.id, { optionId: "once" });
  await until(() => g.listCards().some((c) => c.kind === "workflow"), "the workflow card after the next turn");
});

test("a report made in the same turn as the pending card is still delivered", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const seen = await events(g);
  const id = await endsTurnWaiting(w, g, async (who) => {
    await call(g, who, "write_thing", { a: 1 });
    await g.handleTool({ role: "worker", workerId: who }, "report", { status: "done", summary: "Did everything but the write." });
  });
  await until(() => reports(seen).length === 1, "the report");
  assert.equal(reports(seen)[0]!.report.summary, "Did everything but the write.");
  assert.equal(mcpCards(g).length, 1, "the card is still open");
  assert.equal(g.readWorker(id).worker.waitingOn, mcpCards(g)[0]!.id);
});

test("with several cards open the worker waits until the last is answered", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const id = await endsTurnWaiting(w, g, async (who) => {
    await call(g, who, "write_thing", { n: 1 });
    await call(g, who, "write_thing", { n: 2 });
  });
  const open2 = mcpCards(g);
  assert.equal(open2.length, 2);
  assert.ok(open2.some((c) => c.id === g.readWorker(id).worker.waitingOn));

  const firstId = g.readWorker(id).worker.waitingOn!;
  await g.answerCard(firstId, { optionId: "no" });
  const remaining = mcpCards(g)[0]!;
  assert.notEqual(remaining.id, firstId);
  assert.equal(g.readWorker(id).worker.waitingOn, remaining.id, "still waiting on the one left");
  await g.answerCard(remaining.id, { optionId: "no" });
  await until(() => g.readWorker(id).worker.waitingOn === undefined, "waiting to end with the last card");
});

test("stopping a worker waiting on a tool-call card expires it, calls nothing, and asks for the stop summary", async () => {
  const w = world();
  const g = await open(w, { mock: mockServer(w) });
  await ready(g, "mock");
  const id = await endsTurnWaiting(w, g, (who) => call(g, who, "write_thing", { a: 1 }));
  const session = sessionOf(w, g, id);
  const card = mcpCards(g)[0]!;
  const before = session.prompts.length;

  await g.stopWorker(id);
  assert.equal(g.listCards(false).find((c) => c.id === card.id)?.status, "expired");
  assert.equal(g.readWorker(id).worker.state, "stopped");
  assert.equal(session.prompts.length, before + 1, "the stop summary was asked for");
  await pause(150);
  assert.deepEqual(reached(w), [], "the upstream tool was never called");
});

test("a card answered after a restart clears the stored wait and delivers the result", async () => {
  const w = world();
  const servers = { mock: mockServer(w) };
  const first = await open(w, servers);
  await ready(first, "mock");
  const id = await endsTurnWaiting(w, first, (who) => call(first, who, "write_thing", { n: 9 }));
  const cardId = mcpCards(first)[0]!.id;
  await until(async () => (await w.storage.list<{ info: { id: string; waitingOn?: string } }>("workers")).some((r) => r.info.id === id && r.info.waitingOn === cardId), "the wait to be stored");
  await first.shutdown();

  const g = await open(w, servers);
  await ready(g, "mock");
  assert.equal(g.readWorker(id).worker.waitingOn, cardId);
  await g.answerCard(cardId, { optionId: "once" });
  await until(() => w.agent.sessions.some((s) => s.prompts.some((p) => p.startsWith("[Tacet] The human approved mock › write_thing"))), "the result for the resumed worker");
  await until(() => g.readWorker(id).worker.waitingOn === undefined, "waiting to clear");
  assert.deepEqual(reached(w), ["write_thing"]);
});

test("the conductor's file changes and commands are refused in every trust mode, and its own tools are not", async () => {
  for (const trustMode of ["ask", "standard", "trust"] as const) {
    const w = world();
    const g = await open(w, {}, { conductorProfile: "alpha", trustMode });
    g.chat("hello");
    await until(() => w.agent.sessions.length === 1, "the conductor's session");
    const session = w.agent.sessions[0]!;
    for (const toolKind of ["edit", "delete", "move", "execute", undefined]) {
      const decision = await session.options.hooks.onPermission({ toolCallId: `t-${(counter += 1)}`, title: "src/app.ts", toolKind, options: optionsFor });
      assert.deepEqual(decision, { outcome: "selected", optionId: "reject", reason: "the conductor does not change files or run commands; start a worker for it" }, `${trustMode} ${toolKind}`);
    }
    const run = await session.options.hooks.onPermission({ toolCallId: `t-${(counter += 1)}`, title: "@tacet-conductor/worker_start", options: optionsFor });
    assert.equal(run.outcome === "selected" ? run.optionId : "", "allow", `${trustMode} its own tool`);
  }
});
