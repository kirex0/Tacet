/**
 * MCP servers reach agents: the conductor chooses them, each one is forwarded under its own name,
 * and a session is told when one it should have is not there.
 * The upstream server is test/fixtures/mock-mcp.ts; the agents are stand-ins that record what they were given.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AgentAdapter, AgentSession, McpServerSpec, StartSessionOptions } from "../src/adapters/adapter.js";
import { CONDUCTOR_BRIEF, reviewBrief, workerBrief, workflowBrief } from "../src/conductor/briefs.js";
import { nodeScript } from "../src/config.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import type { McpServerConfig } from "../src/mcp/registry.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

const mock = nodeScript("test/fixtures/mock-mcp.ts");
const forward = nodeScript("src/mcp/forward.ts");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => unknown, label: string, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!(await what()) && Date.now() < end) await pause(25);
  assert.ok(await what(), `timed out waiting for: ${label}`);
};

// Writes are forwarded without a card only in trust mode; the tests that call write_thing here are about forwarding, not permission (see mcp-permissions.test.ts).
const server = (env: Record<string, string> = {}, more: Partial<McpServerConfig> = {}): McpServerConfig => ({
  description: "A mock server",
  command: mock.command,
  args: mock.args,
  env,
  ...more,
});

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

/** Stands in for an agent: remembers what each session was given, and can resume what it started. */
class Agent implements AgentAdapter {
  sessions: Session[] = [];
  known = new Set<string>();
  onStart?: (options: StartSessionOptions) => Promise<void>;
  onPrompt?: (session: Session, text: string) => unknown;
  async start(options: StartSessionOptions) {
    if (options.resumeSessionId && !this.known.has(options.resumeSessionId)) throw new Error("session not found");
    await this.onStart?.(options);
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
  agent: Agent;
  gateway?: Gateway;
}

const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];
const worlds: World[] = [];
const clients: Client[] = [];
const conductor = { role: "conductor" as const };
let counter = 0;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

function world(): World {
  const dir = mkdtempSync(join(tmpdir(), "tacet-fwd-"));
  git(dir, "init", "-b", "main");
  writeFileSync(join(dir, "app.txt"), "base\n");
  writeFileSync(join(dir, ".gitignore"), ".tacet/\n");
  git(dir, "add", ".");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
  const w: World = { dir, storage: new MemoryStorage(), userFile: join(dir, "user-mcp.json"), approvals: join(dir, "approved.json"), agent: new Agent() };
  worlds.push(w);
  return w;
}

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

/** A server stopped a moment ago may still hold the directory as its working directory on Windows; try again. */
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
  for (const client of clients.splice(0)) await client.close().catch(() => {});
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
  return seen;
}

/** worker_start as the conductor calls it. Each call is its own task, so branches do not collide. */
async function start(g: Gateway, args: Record<string, unknown> = {}): Promise<{ worker_id: string; mcp: string[] }> {
  return (await g.handleTool(conductor, "worker_start", { task: `T-${(counter += 1)}`, brief: "Do the thing.", ...args })) as { worker_id: string; mcp: string[] };
}

const names = (session: Session) => (session.options.mcpServers ?? []).map((s) => s.name);
const entry = (session: Session, name: string): McpServerSpec => {
  const found = session.options.mcpServers?.find((s) => s.name === name);
  assert.ok(found, `the session has no entry named ${name} (it has: ${names(session).join(", ")})`);
  return found;
};

interface ToolReply {
  ok: boolean;
  tools?: Array<{ name: string; description: string; inputSchema: unknown; annotations: Record<string, unknown> }>;
  error?: string;
}
const fetchTools = async (e: McpServerSpec, server = e.env.TACET_MCP_SERVER!): Promise<ToolReply> =>
  (await (await fetch(`${e.env.TACET_URL}/internal/tools?server=${server}`, { headers: { authorization: `Bearer ${e.env.TACET_TOKEN}` } })).json()) as ToolReply;
const callOver = async (e: McpServerSpec, args: Record<string, unknown>) =>
  (await (
    await fetch(`${e.env.TACET_URL}/internal/tool`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${e.env.TACET_TOKEN}` }, body: JSON.stringify({ tool: "mcp.call", args }) })
  ).json()) as { ok: boolean; result?: { isError?: boolean; content: Array<{ type: string; text: string }> }; error?: string };
const text = (result: { content: Array<{ text?: string }> }) => result.content.map((c) => c.text ?? "").join("");

// ---- end to end ----------------------------------------------------------------

test("the real forwarding program offers the server's tools under their own names and carries calls through the gateway", async () => {
  const w = world();
  const g = await open(w, { mock: server() }, { trustMode: "trust" });
  await ready(g, "mock");
  await start(g, { mcp: ["mock"] });
  await until(() => w.agent.sessions.length === 1, "the worker's session");
  const e = entry(w.agent.sessions[0]!, "mock");
  assert.deepEqual([e.command, e.args], [forward.command, forward.args]);
  assert.equal(e.env.TACET_MCP_SERVER, "mock");

  const client = new Client({ name: "agent", version: "0" }, { capabilities: {} });
  clients.push(client);
  await client.connect(new StdioClientTransport({ command: e.command, args: e.args, env: e.env }));

  const listed = await client.listTools();
  assert.deepEqual(listed.tools.map((t) => t.name).sort(), ["read_thing", "write_thing"], "the original names, with no prefix");
  const read = listed.tools.find((t) => t.name === "read_thing")!;
  assert.equal(read.description, "Echoes its arguments. Read-only.");
  assert.deepEqual(read.inputSchema, { type: "object", properties: {}, additionalProperties: true });
  assert.deepEqual(read.annotations, { readOnlyHint: true });
  assert.deepEqual(listed.tools.find((t) => t.name === "write_thing")!.annotations, { readOnlyHint: false });

  const called = await client.callTool({ name: "read_thing", arguments: { q: "x" } });
  assert.notEqual(called.isError, true);
  const echoed = JSON.parse(text(called as { content: Array<{ text?: string }> })) as { tool: string; args: { q: string } };
  assert.deepEqual([echoed.tool, echoed.args.q], ["read_thing", "x"]);

  const failed = await client.callTool({ name: "write_thing", arguments: { fail: true } });
  assert.equal(failed.isError, true, "the server's own isError arrives unchanged");
  assert.equal(text(failed as { content: Array<{ text?: string }> }), "failed as asked");

  const refused = await client.callTool({ name: "no_such_tool", arguments: {} });
  assert.equal(refused.isError, true);
  assert.match(text(refused as { content: Array<{ text?: string }> }), /mock has no tool named "no_such_tool"/);
});

test("a forwarding program that cannot fetch its tools still starts and offers none", async () => {
  const w = world();
  const g = await open(w, { mock: server() });
  await ready(g, "mock");
  await start(g, { mcp: ["mock"] });
  await until(() => w.agent.sessions.length === 1, "the worker's session");
  const e = entry(w.agent.sessions[0]!, "mock");
  const client = new Client({ name: "agent", version: "0" }, { capabilities: {} });
  clients.push(client);
  // A token the gateway does not know: the endpoint answers with an error.
  await client.connect(new StdioClientTransport({ command: e.command, args: e.args, env: { ...e.env, TACET_TOKEN: "nope" } }));
  assert.deepEqual((await client.listTools()).tools, []);
  const refused = await client.callTool({ name: "read_thing", arguments: {} });
  assert.equal(refused.isError, true);
});

// ---- what a session is given ----------------------------------------------------

test("a worker given a server gets an entry named as the server; one given none gets only its own", async () => {
  const w = world();
  const g = await open(w, { mock: server() });
  const withIt = await start(g, { mcp: ["mock", "mock"] });
  const without = await start(g);
  await until(() => w.agent.sessions.length === 2, "both sessions");
  const [first, second] = w.agent.sessions as [Session, Session];
  assert.deepEqual(names(first), ["tacet-worker", "mock"]);
  assert.deepEqual(names(second), ["tacet-worker"]);
  assert.equal(entry(first, "mock").env.TACET_TOKEN, entry(first, "tacet-worker").env.TACET_TOKEN, "one token for the session");
  assert.deepEqual(withIt.mcp, ["mock"]);
  assert.deepEqual(without.mcp, []);
  assert.deepEqual(g.readWorker(withIt.worker_id).worker.mcp, ["mock"], "stored on the worker, once");
  assert.equal("mcp" in g.readWorker(without.worker_id).worker, false, "omitted when empty");
  const listed = (await g.handleTool(conductor, "worker_list", {})) as { workers: Array<{ worker_id: string; mcp: string[] }> };
  assert.deepEqual(listed.workers.find((x) => x.worker_id === withIt.worker_id)!.mcp, ["mock"]);
});

test("a name that is unknown, unavailable, awaiting approval, disabled or not for workers fails worker_start and starts nothing", async () => {
  const w = world();
  const g = await open(
    w,
    {
      mock: server(),
      broken: server({ TOKEN: "${env:TACET_TEST_SURELY_UNSET_VARIABLE}" }),
      off: server({}, { enabled: false }),
      planner: server({}, { roles: ["conductor"] }),
    },
    { mcp: { fresh: server() } },
  );
  const attempts: Array<[string, RegExp]> = [
    ["nope", /there is no MCP server named "nope" \(known: broken, fresh, mock, off, planner\)/],
    ["broken", /broken cannot be used now: unavailable: TACET_TEST_SURELY_UNSET_VARIABLE is not set/],
    ["fresh", /fresh cannot be used now: waiting for the human to approve it/],
    ["off", /off cannot be used now: disabled/],
    ["planner", /planner is not for workers \(its roles: conductor\)/],
  ];
  for (const [name, message] of attempts) {
    await assert.rejects(start(g, { mcp: ["mock", name] }), message);
  }
  await assert.rejects(start(g, { mcp: "mock" }), /"mcp" must be a list of MCP server names/);
  assert.equal((await g.listWorkers()).length, 0, "no worker was created");
  assert.equal(w.agent.sessions.length, 0, "no session was started");
});

test("attach: always and attach.tags give servers without being asked, and an unusable one is left out with a line in the brief", async () => {
  const w = world();
  const g = await open(w, {
    everywhere: server({}, { description: "For everyone", attach: "always" }),
    frontend: server({}, { description: "For the frontend", attach: { tags: ["frontend"] } }),
    asked: server({}, { description: "Only when asked" }),
    down: server({ TOKEN: "${env:TACET_TEST_SURELY_UNSET_VARIABLE}" }, { description: "Needs a token", attach: "always" }),
    planner: server({}, { roles: ["conductor"], attach: "always" }),
  });
  const plain = await start(g);
  const tagged = await start(g, { tags: ["Frontend"] });
  const asked = await start(g, { mcp: ["asked", "everywhere"] });
  assert.deepEqual(plain.mcp, ["everywhere"]);
  assert.deepEqual(tagged.mcp, ["everywhere", "frontend"]);
  assert.deepEqual(asked.mcp, ["asked", "everywhere"].sort());
  await until(() => w.agent.sessions.length === 3, "three sessions");
  await until(() => w.agent.sessions.every((s) => s.prompts.length > 0), "all briefs");
  const briefOf = (i: number) => w.agent.sessions[i]!.prompts[0]!;
  assert.match(briefOf(0), /Tools from these MCP servers are also available to you: everywhere \(For everyone\)\. If the task needs a server you were not given, say which one in your report/);
  assert.match(briefOf(1), /everywhere \(For everyone\), frontend \(For the frontend\)\./);
  assert.match(briefOf(0), /would normally have been given to you but cannot be used now.*down \(unavailable: TACET_TEST_SURELY_UNSET_VARIABLE is not set\)/);
  assert.doesNotMatch(briefOf(0), /planner/, "a conductor-only server is not attached to a worker, and not reported");
});

test("a workflow worker is told about its servers too", async () => {
  const w = world();
  const g = await open(w, { mock: server({}, { description: "Mock things" }) });
  await start(g, { mcp: ["mock"], command: "/review" });
  // A workflow start may first open a throwaway session to see who offers the command; the worker's is the one that gets a prompt.
  const prompted = () => w.agent.sessions.find((s) => s.prompts[0] !== undefined);
  await until(() => prompted() !== undefined, "the first message");
  const brief = prompted()!.prompts[0]!;
  assert.ok(brief.startsWith("/review "));
  assert.match(brief, /Tools from these MCP servers are also available to you: mock \(Mock things\)/);
});

test("roles decide who may be given a server: a conductor-role server reaches the conductor and not workers", async () => {
  const w = world();
  const g = await open(
    w,
    {
      planner: server({}, { roles: ["conductor"], attach: "always" }),
      both: server({}, { roles: ["conductor", "worker"] }),
      plain: server(),
    },
    { conductorProfile: "alpha" },
  );
  await ready(g, "planner");
  await ready(g, "both");
  g.chat("hello");
  await until(() => w.agent.sessions.length === 1, "the conductor's session");
  assert.deepEqual(names(w.agent.sessions[0]!), ["tacet-conductor", "both", "planner"]);
  assert.equal(entry(w.agent.sessions[0]!, "planner").env.TACET_MCP_SERVER, "planner");

  const one = await start(g, { mcp: ["both"] });
  const none = await start(g);
  await until(() => w.agent.sessions.length === 3, "the workers' sessions");
  assert.deepEqual(names(w.agent.sessions[1]!), ["tacet-worker", "both"]);
  assert.deepEqual(names(w.agent.sessions[2]!), ["tacet-worker"], "attach: always does not reach a worker for a conductor-only server");
  assert.deepEqual([one.mcp, none.mcp], [["both"], []]);

  // The conductor can call what it holds, and not what it does not.
  const own = (await g.handleTool(conductor, "mcp.call", { server: "planner", name: "read_thing", arguments: { a: 1 } })) as { isError?: boolean };
  assert.notEqual(own.isError, true);
  const other = (await g.handleTool(conductor, "mcp.call", { server: "plain", name: "read_thing", arguments: {} })) as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(other.isError, true);
  assert.match(other.content[0]!.text, /plain was not given to this session/);
});

// ---- calls ----------------------------------------------------------------------

test("a call checks the caller's set and the tool, and failures come back as isError results", async () => {
  const w = world();
  const g = await open(w, { mock: server(), crashy: server({ MOCK_MCP_CRASH_ON: "write_thing" }) }, { trustMode: "trust" });
  await ready(g, "mock");
  await ready(g, "crashy");
  await start(g, { mcp: ["mock", "crashy"] });
  await start(g);
  await until(() => w.agent.sessions.length === 2, "both sessions");
  const [given, notGiven] = [entry(w.agent.sessions[0]!, "tacet-worker"), entry(w.agent.sessions[1]!, "tacet-worker")];

  // The token decides who is asking: a worker without the server cannot reach it, however it asks.
  const denied = await callOver(notGiven, { server: "mock", name: "read_thing", arguments: {} });
  assert.equal(denied.ok, true, "the HTTP layer returns the CallToolResult itself");
  assert.equal(denied.result!.isError, true);
  assert.match(text(denied.result!), /mock was not given to this session/);
  assert.equal((await fetchTools(notGiven, "mock")).ok, false, "nor can it list the tools");

  const fine = await callOver(given, { server: "mock", name: "read_thing", arguments: { n: 2 } });
  assert.notEqual(fine.result!.isError, true);
  assert.deepEqual((JSON.parse(text(fine.result!)) as { args: unknown }).args, { n: 2 }, "content passes through as it is, not as JSON text of a wrapper");

  const missing = await callOver(given, { server: "mock", name: "delete_everything", arguments: {} });
  assert.match(text(missing.result!), /mock has no tool named "delete_everything" \(it offers: read_thing, write_thing\)/);

  const upstream = await callOver(given, { server: "mock", name: "write_thing", arguments: { fail: true } });
  assert.deepEqual([upstream.result!.isError, text(upstream.result!)], [true, "failed as asked"]);

  const crashed = await callOver(given, { server: "crashy", name: "write_thing", arguments: {} });
  assert.equal(crashed.result!.isError, true, "an infrastructure failure is an isError result too");
  assert.match(text(crashed.result!), /crashy/);

  const badArguments = await callOver(given, { server: "mock", name: "read_thing", arguments: [1] });
  assert.match(text(badArguments.result!), /"arguments" must be an object/);
  const noServer = await callOver(given, { name: "read_thing" });
  assert.match(text(noServer.result!), /"server" must be a non-empty string/);
});

test("the tool endpoint takes only a token, and never a browser", async () => {
  const w = world();
  const g = await open(w, { mock: server() });
  await ready(g, "mock");
  await start(g, { mcp: ["mock"] });
  await until(() => w.agent.sessions.length === 1, "the session");
  const e = entry(w.agent.sessions[0]!, "mock");
  const url = `${e.env.TACET_URL}/internal/tools?server=mock`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { authorization: `Bearer ${e.env.TACET_TOKEN}`, origin: "http://evil.example" } })).status, 403);
  assert.equal((await fetch(url, { method: "POST", headers: { authorization: `Bearer ${e.env.TACET_TOKEN}` } })).status, 404);
  assert.equal((await fetch(`${e.env.TACET_URL}/internal/tools`, { headers: { authorization: `Bearer ${e.env.TACET_TOKEN}` } })).status, 400);
  const unknown = (await (await fetch(url, { headers: { authorization: "Bearer not-a-token" } })).json()) as ToolReply;
  assert.deepEqual([unknown.ok, unknown.error], [false, "unknown token"]);
  const tools = await fetchTools(e);
  assert.deepEqual(tools.tools!.map((t) => t.name), ["read_thing", "write_thing"]);
});

// ---- servers that are not ready -------------------------------------------------

test("a server that is still starting is waited for", async () => {
  const w = world();
  const g = await open(w, { late: server({ MOCK_MCP_START_DELAY_MS: "1500" }) });
  const { worker_id } = await start(g, { mcp: ["late"] });
  await until(() => w.agent.sessions.length === 1, "the session");
  assert.notEqual(g.listMcpServers().find((s) => s.name === "late")!.status, "unavailable", "accepted while starting");
  const tools = await fetchTools(entry(w.agent.sessions[0]!, "late"));
  assert.deepEqual(tools.tools!.map((t) => t.name), ["read_thing", "write_thing"]);
  await idle(g, worker_id);
  await g.sendToWorker(worker_id, "next");
  await until(() => w.agent.sessions[0]!.prompts.length === 2, "the second message");
  assert.doesNotMatch(w.agent.sessions[0]!.prompts[1]!, /was not ready/);
});

test("a server that never becomes ready yields no tools, a status event, and a line in the worker's brief or next message", async () => {
  const w = world();
  const g = await open(w, { slow: server({ MOCK_MCP_START_DELAY_MS: "60000" }) }, { mcpReadyWaitMs: 300 });
  const line = "[Tacet] slow was not ready and is not available in this session";

  // The agent asks for its tools while its session is still opening, so the first turn has not started.
  let first: ToolReply | undefined;
  w.agent.onStart = async (options) => {
    w.agent.onStart = undefined;
    first = await fetchTools(options.mcpServers!.find((s) => s.name === "slow")!);
  };
  const one = await start(g, { mcp: ["slow"] });
  await until(() => w.agent.sessions[0]?.prompts[0] !== undefined, "the first message");
  assert.deepEqual(first, { ok: true, tools: [] });
  assert.ok(w.agent.sessions[0]!.prompts[0]!.startsWith(line), "prepended to the brief");
  assert.match(w.agent.sessions[0]!.prompts[0]!, /You are a worker in Tacet/);
  const seen = await events(g);
  const status = seen.find((e) => e.type === "mcp.status" && e.server === "slow" && /not ready in time/.test(e.reason ?? ""));
  assert.ok(status, "an mcp.status event says it was left out");

  // Asking after the first turn: the next message carries the line, once.
  const two = await start(g, { mcp: ["slow"] });
  await until(() => w.agent.sessions[1]?.prompts[0] !== undefined, "the second worker's brief");
  await idle(g, two.worker_id);
  assert.doesNotMatch(w.agent.sessions[1]!.prompts[0]!, /was not ready/);
  assert.deepEqual((await fetchTools(entry(w.agent.sessions[1]!, "slow"))).tools, []);
  assert.deepEqual((await fetchTools(entry(w.agent.sessions[1]!, "slow"))).tools, [], "asking again queues no second line");
  await g.sendToWorker(two.worker_id, "carry on");
  await until(() => w.agent.sessions[1]!.prompts.length === 2, "the next message");
  assert.equal(w.agent.sessions[1]!.prompts[1], `${line}\n\nMessage from the conductor:\ncarry on`);
  await idle(g, two.worker_id);
  await g.sendToWorker(two.worker_id, "and again");
  await until(() => w.agent.sessions[1]!.prompts.length === 3, "a third message");
  assert.equal(w.agent.sessions[1]!.prompts[2], "Message from the conductor:\nand again", "the line is said once");
  await idle(g, one.worker_id);
});

// ---- resuming -------------------------------------------------------------------

test("a resumed worker keeps its set, loses a server that is disabled or gone, and is told", async () => {
  const w = world();
  const all = { mock: server(), other: server(), gone: server() };
  const first = await open(w, all);
  const { worker_id } = await start(first, { mcp: ["mock", "other", "gone"] });
  await idle(first, worker_id);
  assert.deepEqual(names(w.agent.sessions[0]!), ["tacet-worker", "gone", "mock", "other"]);
  await first.shutdown();

  const second = await open(w, { mock: server(), other: server({}, { enabled: false }) });
  assert.deepEqual(second.readWorker(worker_id).worker.mcp, ["gone", "mock", "other"], "the stored set is kept");
  await second.sendToWorker(worker_id, "again");
  await until(() => w.agent.sessions.length === 2 && w.agent.sessions[1]!.prompts.length === 1, "the resumed turn");
  const resumed = w.agent.sessions[1]!;
  assert.equal(resumed.options.resumeSessionId, w.agent.sessions[0]!.sessionId, "it was a resume");
  assert.deepEqual(names(resumed), ["tacet-worker", "mock"]);
  assert.notEqual(entry(resumed, "mock").env.TACET_TOKEN, entry(w.agent.sessions[0]!, "mock").env.TACET_TOKEN, "a new token");
  const message = resumed.prompts[0]!;
  assert.match(message, /^\[Tacet\] gone is not available in this session \(it is no longer declared\)\./);
  assert.match(message, /other is not available in this session \(disabled in its entry\)\./);
  assert.match(message, /Message from the conductor:\nagain$/);
  const seen = await events(second);
  assert.ok(seen.some((e) => e.type === "mcp.status" && e.server === "other" && /left out of worker/.test(e.reason ?? "")), "an event for each");
  assert.ok(seen.some((e) => e.type === "mcp.status" && e.server === "gone"));
  // The resume went ahead: the worker is working and the server it kept still answers.
  const tools = await fetchTools(entry(resumed, "mock"));
  assert.equal(tools.tools!.length, 2);
});

// ---- the conductor's tools -------------------------------------------------------

test("mcp_list describes each server and never carries tool schemas", async () => {
  const w = world();
  const g = await open(w, {
    mock: server({}, { description: "Mock things", attach: { tags: ["data"] } }),
    broken: server({ T: "${env:TACET_TEST_SURELY_UNSET_VARIABLE}" }, { description: "Broken" }),
  });
  await ready(g, "mock");
  const listed = (await g.handleTool(conductor, "mcp_list", {})) as { servers: Array<Record<string, unknown>> };
  const mockRow = listed.servers.find((s) => s.name === "mock")!;
  assert.deepEqual(mockRow, { name: "mock", description: "Mock things", source: "user", runs: "gateway", status: "ready", reason: null, attach: { tags: ["data"] }, roles: ["worker"], tool_count: 2 });
  const broken = listed.servers.find((s) => s.name === "broken")!;
  assert.deepEqual([broken.status, broken.reason, broken.tool_count], ["unavailable", "TACET_TEST_SURELY_UNSET_VARIABLE is not set", 0]);
  const raw = JSON.stringify(listed);
  assert.doesNotMatch(raw, /inputSchema|additionalProperties|properties/, "no tool schemas");
  assert.doesNotMatch(raw, /read_thing/, "no tool names either");
});

test("review_start takes mcp like worker_start, and attach applies to reviewers", async () => {
  const w = world();
  const g = await open(w, { mock: server({}, { description: "Mock things" }), auto: server({}, { description: "Always there", attach: "always" }), other: server() });
  w.agent.onPrompt = async (session, message) => {
    if (!message.startsWith("You are a worker in Tacet")) return;
    const me = (await g.listWorkers()).find((x) => x.sessionId === session.sessionId)!;
    writeFileSync(join(me.cwd, "thing.js"), "exports.thing = 1;\n");
    await g.handleTool({ role: "worker", workerId: me.id }, "report", { summary: "Added thing.", status: "done" });
  };
  const worker = await start(g);
  await until(() => g.readWorker(worker.worker_id).worker.lastReport !== undefined, "the report");
  await idle(g, worker.worker_id);
  const before = w.agent.sessions.length;

  await assert.rejects(g.handleTool(conductor, "review_start", { worker_id: worker.worker_id, mcp: ["nope"] }), /there is no MCP server named "nope"/);
  assert.equal(w.agent.sessions.length, before, "a bad name starts no reviewer");

  w.agent.onPrompt = undefined;
  const started = (await g.handleTool(conductor, "review_start", { worker_id: worker.worker_id, mcp: ["mock"] })) as { reviewer_id: string; mcp: string[] };
  assert.deepEqual(started.mcp, ["auto", "mock"]);
  await until(() => w.agent.sessions.length === before + 1 && w.agent.sessions[before]!.prompts.length === 1, "the reviewer's brief");
  const reviewer = w.agent.sessions[before]!;
  assert.deepEqual(names(reviewer), ["tacet-worker", "auto", "mock"]);
  assert.match(reviewer.prompts[0]!, /^You are a reviewer in Tacet/);
  assert.match(reviewer.prompts[0]!, /Tools from these MCP servers are also available to you: auto \(Always there\), mock \(Mock things\)\./);
  assert.deepEqual(g.readWorker(started.reviewer_id).worker.mcp, ["auto", "mock"]);
});

// ---- briefs ---------------------------------------------------------------------

test("the briefs carry the paragraph when there are servers, and a line for one that was left out", () => {
  const mcp = [{ name: "figma", description: "Read Figma designs" }, { name: "postgres", description: "Query the dev database" }];
  const paragraph = "Tools from these MCP servers are also available to you: figma (Read Figma designs), postgres (Query the dev database). If the task needs a server you were not given, say which one in your report instead of working around it.";
  assert.ok(workerBrief("T-1", "Do it.", { mcp }).includes(paragraph));
  assert.ok(workflowBrief("/review", "T-1", "Do it.", { mcp }).includes(paragraph));
  assert.ok(reviewBrief({ id: "w1", taskId: "T-1", baseCommit: "abc", brief: "x" }, { mcp }).includes(paragraph));

  for (const brief of [workerBrief("T-1", "Do it."), workflowBrief("/review", "T-1", "Do it."), reviewBrief({ id: "w1", taskId: "T-1", baseCommit: "abc", brief: "x" })]) {
    assert.doesNotMatch(brief, /MCP servers/, "nothing is said when there are none");
  }
  const left = workerBrief("T-1", "Do it.", { mcpLeft: [{ name: "figma", reason: "unavailable: FIGMA_TOKEN is not set" }] });
  assert.match(left, /would normally have been given to you but cannot be used now, so do not count on them: figma \(unavailable: FIGMA_TOKEN is not set\)\./);
  assert.doesNotMatch(left, /also available to you/);

  assert.match(CONDUCTOR_BRIEF, /MCP servers:/);
  assert.match(CONDUCTOR_BRIEF, /mcp_list\(\)/);
  assert.match(CONDUCTOR_BRIEF, /Pass only the servers the task needs/);
  assert.match(CONDUCTOR_BRIEF, /start a new worker with that server/);
  assert.match(CONDUCTOR_BRIEF, /exactly as they do/);
});
