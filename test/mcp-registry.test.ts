/**
 * MCP servers: declaring them, approving a project's, connecting to them, and what they may leak.
 * Servers here are test/fixtures/mock-mcp.ts, started the way a real one would be.
 */
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AgentAdapter } from "../src/adapters/adapter.js";
import { nodeScript } from "../src/config.js";
import { mcpCommand } from "../src/commands/mcp.js";
import type { GatewayEvent, McpServerInfo } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { approvalHash, expandLaunch, loadMcpDeclarations, validateMcpEntry, type McpServerConfig } from "../src/mcp/registry.js";
import { capText } from "../src/mcp/upstream.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

const mock = nodeScript("test/fixtures/mock-mcp.ts");
const SECRET = "s3cr3t-Value-9f2c41";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => unknown, label: string, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!(await what()) && Date.now() < end) await pause(50);
  assert.ok(await what(), `timed out waiting for: ${label}`);
};

/** A stdio entry for the mock server; `env` is what the server process is given. */
const stdio = (env: Record<string, string> = {}, more: Partial<McpServerConfig> = {}): McpServerConfig => ({
  description: "A mock server",
  command: mock.command,
  args: mock.args,
  env,
  ...more,
});

const standIn: AgentAdapter = {
  async start() {
    throw new Error("no agent is used here");
  },
};

interface World {
  dir: string;
  storage: MemoryStorage;
  userFile: string;
  approvals: string;
  gateway?: Gateway;
}

const worlds: World[] = [];
const children: ChildProcess[] = [];

function world(): World {
  const dir = mkdtempSync(join(tmpdir(), "tacet-mcp-"));
  const w: World = { dir, storage: new MemoryStorage(), userFile: join(dir, "user-mcp.json"), approvals: join(dir, "approved.json") };
  worlds.push(w);
  return w;
}

/** Starts a gateway on the world. Restart delays are short so a test need not wait for the real ones. */
async function open(w: World, mcp: Record<string, unknown> | undefined, user?: Record<string, unknown>, tuning = {}): Promise<Gateway> {
  if (user) writeFileSync(w.userFile, JSON.stringify(user));
  const gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: w.storage,
    runner: new LocalProcessRunner(),
    adapter: standIn,
    profiles: [],
    availableProfiles: [],
    projectRoot: w.dir,
    rulesFile: join(w.dir, "rules.json"),
    schedulesFile: join(w.dir, "schedules.json"),
    scheduleTickMs: 3_600_000,
    mcp,
    userMcpFile: w.userFile,
    mcpApprovalsFile: w.approvals,
    mcpTuning: { backoffMs: [50], ...tuning },
  });
  w.gateway = gateway;
  await gateway.listen();
  return gateway;
}

const status = (g: Gateway, name: string): McpServerInfo => {
  const found = g.listMcpServers().find((s) => s.name === name);
  assert.ok(found, `no server named ${name}`);
  return found;
};
const ready = (g: Gateway, name: string) => until(() => status(g, name).status === "ready", `${name} ready`);

async function events(g: Gateway): Promise<GatewayEvent[]> {
  const seen: GatewayEvent[] = [];
  (await g.subscribe((e) => seen.push(e), 0))();
  return seen;
}

const mcpCards = (g: Gateway) => g.listCards().filter((c) => c.kind === "mcp_server");

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

afterEach(async () => {
  for (const child of children.splice(0)) child.kill();
  for (const w of worlds.splice(0)) {
    await w.gateway?.shutdown();
    rmSync(w.dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

// ---- the files and what they may hold -----------------------------------------

test("a project entry replaces a user entry of the same name, and each says where it came from", () => {
  const w = world();
  writeFileSync(w.userFile, JSON.stringify({ shared: stdio({}, { description: "from the user" }), mine: stdio() }));
  const { declarations, fileProblems } = loadMcpDeclarations({ shared: stdio({}, { description: "from the project" }), theirs: stdio() }, w.userFile);
  assert.deepEqual(fileProblems, []);
  assert.deepEqual(declarations.map((d) => [d.name, d.source, d.description]), [
    ["mine", "user", "A mock server"],
    ["shared", "project", "from the project"],
    ["theirs", "project", "A mock server"],
  ]);
});

test("a user file that cannot be read is reported, and the project's servers are still read", () => {
  const w = world();
  writeFileSync(w.userFile, "{ not json");
  const { declarations, fileProblems } = loadMcpDeclarations({ a: stdio() }, w.userFile);
  assert.equal(declarations.length, 1);
  assert.match(fileProblems[0]!, /could not read .*user-mcp\.json/);
});

test("every kind of bad entry is refused with a message that names the field and the rule", () => {
  const good = { description: "d", command: "x" };
  const cases: Array<[string, unknown, RegExp]> = [
    ["Upper", good, /name must be lowercase letters, digits and hyphens/],
    ["-lead", good, /name must be lowercase/],
    ["a".repeat(32), good, /at most 31 characters/],
    ["tacet-worker", good, /reserved/],
    ["tacet-conductor", good, /reserved/],
    ["a", "text", /the entry must be an object/],
    ["a", { command: "x" }, /description is required/],
    ["a", { description: "  ", command: "x" }, /description is required/],
    ["a", { description: "d" }, /command and url need exactly one/],
    ["a", { description: "d", command: "x", url: "https://x.test/mcp" }, /command and url cannot both be set/],
    ["a", { description: "d", command: "" }, /command must be a non-empty string/],
    ["a", { description: "d", command: "x", args: [1] }, /args must be a list of strings/],
    ["a", { description: "d", command: "x", env: { A: 1 } }, /env must be an object whose values are strings/],
    ["a", { description: "d", command: "x", headers: {} }, /headers only applies to a server with a url/],
    ["a", { description: "d", url: "ftp://x" }, /url must be an http/],
    ["a", { description: "d", url: "https://x.test", args: [] }, /args only applies to a server with a command/],
    ["a", { ...good, runs: "cloud" }, /runs must be "gateway" or "agent"/],
    ["a", { ...good, roles: [] }, /roles must be a non-empty list/],
    ["a", { ...good, roles: ["admin"] }, /roles must be a non-empty list/],
    ["a", { ...good, attach: "sometimes" }, /attach must be "always"/],
    ["a", { ...good, attach: { tags: [] } }, /attach must be "always"/],
    ["a", { ...good, tools: { allow: "get_*" } }, /tools\.allow must be a list/],
    ["a", { ...good, tools: { permit: [] } }, /tools\.permit is not a rule list/],
    ["a", { ...good, concurrency: 0 }, /concurrency must be a whole number of 1 or more/],
    ["a", { ...good, concurrency: 1.5 }, /concurrency must be a whole number/],
    ["a", { ...good, timeoutSeconds: 0 }, /timeoutSeconds must be a number of seconds greater than 0/],
    ["a", { ...good, enabled: "yes" }, /enabled must be true or false/],
    ["a", { ...good, colour: "red" }, /"colour" is not a field/],
  ];
  for (const [name, entry, expected] of cases) {
    const checked = validateMcpEntry(name, entry);
    assert.ok("problem" in checked, `${name} ${JSON.stringify(entry)} should be refused`);
    assert.match(checked.problem, expected);
  }
  const full = validateMcpEntry("full", { ...good, runs: "gateway", roles: ["worker", "conductor"], attach: { tags: ["a"] }, tools: { allow: ["get_*"], card: ["*"], deny: ["x"], readOnly: ["list_*"] }, concurrency: 2, timeoutSeconds: 0.5, enabled: true });
  assert.ok("config" in full);
});

test("a message about a bad entry never repeats its values", () => {
  const checked = validateMcpEntry("a", { description: "d", command: "x", env: { TOKEN: 42, OTHER: SECRET } });
  assert.ok("problem" in checked);
  assert.ok(!checked.problem.includes(SECRET));
});

test("variables are expanded only when asked, a missing one is named, and what was expanded can be hidden again", () => {
  const config = stdio({ A: "${env:TACET_T_A}" }, { command: "run-${env:TACET_T_B}" });
  const missing = expandLaunch(config, {});
  assert.deepEqual(missing, { ok: false, reason: "TACET_T_B, TACET_T_A are not set" });
  assert.deepEqual(expandLaunch(config, { TACET_T_A: "x" }), { ok: false, reason: "TACET_T_B is not set" });
  const done = expandLaunch(config, { TACET_T_A: "alpha-value", TACET_T_B: SECRET });
  assert.ok(done.ok);
  assert.equal(done.launch.kind === "stdio" && done.launch.command, `run-${SECRET}`);
  assert.equal(done.scrub(`spawn run-${SECRET} ENOENT, alpha-value`), "spawn run-${env:TACET_T_B} ENOENT, ${env:TACET_T_A}");
});

test("the approval hash covers what runs and reaches out, and nothing else", () => {
  const base = stdio({ K: "${env:X}" });
  const hash = approvalHash(base);
  assert.equal(approvalHash({ ...base, description: "other", attach: "always", roles: ["conductor"], tools: { deny: ["*"] }, enabled: false, concurrency: 3 }), hash);
  assert.notEqual(approvalHash({ ...base, args: [...(base.args ?? []), "--more"] }), hash);
  assert.notEqual(approvalHash({ ...base, command: "other" }), hash);
  assert.notEqual(approvalHash({ ...base, env: { K: "${env:Y}" } }), hash);
  assert.notEqual(approvalHash({ description: "d", url: "https://a.test" }), approvalHash({ description: "d", url: "https://b.test" }));
  assert.notEqual(approvalHash({ description: "d", url: "https://a.test", headers: { A: "1" } }), approvalHash({ description: "d", url: "https://a.test", headers: { A: "2" } }));
});

test("a result's text is cut at the limit and says how much was dropped; other content is untouched", () => {
  const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
  const capped = capText({ content: [{ type: "text", text: "a".repeat(70) }, image, { type: "text", text: "b".repeat(70) }, { type: "text", text: "c".repeat(10) }] }, 100);
  const text = capped.content.flatMap((c) => (c.type === "text" ? [c.text] : []));
  assert.equal(text[0]!.length, 70);
  assert.equal(text[1]!.length, 30);
  assert.match(text[2]!, /^\[Tacet cut this result: 50 more characters/);
  assert.ok(capped.content.some((c) => c.type === "image"));
  const small = { content: [{ type: "text" as const, text: "fine" }] };
  assert.equal(capText(small, 100), small);
});

// ---- listing and starting ------------------------------------------------------

test("a bad entry does not stop Tacet starting, and is listed as unavailable with its message", async () => {
  const w = world();
  const g = await open(w, { Bad_Name: stdio(), "needs-text": { command: "x" }, "tacet-worker": stdio() }, { good: stdio() });
  await ready(g, "good");
  const listed = g.listMcpServers();
  assert.equal(listed.length, 4);
  for (const name of ["Bad_Name", "needs-text", "tacet-worker"]) {
    const entry = status(g, name);
    assert.equal(entry.status, "unavailable");
    assert.ok(entry.reason && entry.reason.length > 10, String(entry.reason));
  }
  assert.match(status(g, "needs-text").reason!, /description is required/);
  assert.match(status(g, "tacet-worker").reason!, /reserved/);
});

test("listing shows description, placement, source, attach, roles and tool count", async () => {
  const w = world();
  const g = await open(w, undefined, {
    both: stdio({}, { description: "Both roles", roles: ["conductor", "worker"], attach: { tags: ["backend"] } }),
    plain: stdio({}, { description: "Plain", attach: "always" }),
    off: stdio({}, { enabled: false }),
    remote: stdio({}, { runs: "agent" }),
  });
  await ready(g, "both");
  await ready(g, "plain");
  assert.deepEqual(status(g, "both"), { name: "both", description: "Both roles", runs: "gateway", source: "user", status: "ready", attach: { tags: ["backend"] }, roles: ["conductor", "worker"], toolCount: 2 });
  assert.deepEqual(status(g, "plain").attach, "always");
  assert.deepEqual(status(g, "plain").roles, ["worker"]);
  assert.deepEqual(status(g, "off").status, "disabled");
  assert.equal(status(g, "remote").status, "unavailable");
  assert.equal(status(g, "remote").reason, "agent placement is not built yet");
  assert.equal(status(g, "remote").runs, "agent");
  const snapshot = await g.snapshot();
  assert.deepEqual(snapshot.mcp, g.listMcpServers());
});

test("a variable that is not set makes the server unavailable and nothing is started", async () => {
  const w = world();
  delete process.env.TACET_T_MISSING;
  const info = join(w.dir, "info.json");
  const g = await open(w, undefined, { gap: stdio({ PROBE: "${env:TACET_T_MISSING}", MOCK_MCP_INFO_FILE: info }) });
  await until(() => status(g, "gap").status === "unavailable", "gap unavailable");
  assert.equal(status(g, "gap").reason, "TACET_T_MISSING is not set");
  await pause(500);
  assert.ok(!existsSync(info), "the server must not have been started");
});

test("expanded secrets never appear in a listing, the snapshot, an event or a card", async () => {
  const w = world();
  process.env.TACET_T_SECRET = SECRET;
  try {
    const info = join(w.dir, "info.json");
    const g = await open(
      w,
      // The project's server stays waiting for approval, so its card is searched too.
      { waiting: stdio({ PROBE: "${env:TACET_T_SECRET}" }, { args: [...mock.args, "--token=${env:TACET_T_SECRET}"] }) },
      {
        working: stdio({ PROBE: "${env:TACET_T_SECRET}", MOCK_MCP_INFO_FILE: info }),
        // The operating system quotes this command in its error.
        broken: { description: "Cannot start", command: "no-such-program-${env:TACET_T_SECRET}" },
        remote: { description: "Nowhere", url: "http://127.0.0.1:1/${env:TACET_T_SECRET}", headers: { Authorization: "Bearer ${env:TACET_T_SECRET}" } },
      },
    );
    await ready(g, "working");
    await until(() => status(g, "broken").status === "unavailable" && status(g, "remote").status === "unavailable", "failures listed");
    // Expansion really happened: the server process saw the value.
    assert.equal(JSON.parse(readFileSync(info, "utf8")).probe, SECRET);
    // The waiting server's card shows its arguments as written.
    assert.ok(status(g, "broken").reason);
    assert.ok(mcpCards(g)[0]!.body.includes("--token=${env:TACET_T_SECRET}"));
    await pause(300);

    const everything = JSON.stringify([g.listMcpServers(), await g.snapshot(), await events(g), g.listCards(false), await w.storage.listEvents(0)]);
    assert.ok(!everything.includes(SECRET), "the secret leaked");
    assert.ok(everything.includes("TACET_T_SECRET"), "names of variables may be shown");
    assert.equal(mcpCards(g).length, 1);
  } finally {
    delete process.env.TACET_T_SECRET;
  }
});

// ---- approval of project servers ---------------------------------------------------

test("a project server is not started until the human allows it, and the card shows it unexpanded", async () => {
  const w = world();
  const info = join(w.dir, "info.json");
  const g = await open(w, { proj: stdio({ MOCK_MCP_INFO_FILE: info, PROBE: "${env:TACET_T_PROBE}", NOTE: "x" }, { description: "Project's own", args: [...mock.args, "--probe=${env:TACET_T_PROBE}"] }) });
  assert.equal(status(g, "proj").status, "needs_approval");
  assert.equal(status(g, "proj").source, "project");
  await pause(400);
  assert.ok(!existsSync(info), "nothing may start before approval");
  const [card] = mcpCards(g);
  assert.ok(card);
  assert.equal(card.title, 'Allow the MCP server "proj" from this project?');
  assert.deepEqual(card.options, [{ id: "allow", label: "Allow" }, { id: "later", label: "Not now" }]);
  assert.ok(card.body.includes("--probe=${env:TACET_T_PROBE}"));
  assert.match(card.body, /Reads environment variables: TACET_T_PROBE/);
  assert.match(card.body, /Sets environment variables: MOCK_MCP_INFO_FILE, PROBE, NOTE/);

  process.env.TACET_T_PROBE = "probe-value";
  try {
    await g.answerCard(card.id, { optionId: "allow" });
    await ready(g, "proj");
  } finally {
    delete process.env.TACET_T_PROBE;
  }
  const seen = JSON.parse(readFileSync(info, "utf8")) as { cwd: string; probe: string };
  assert.equal(seen.probe, "probe-value");
  assert.equal(realpathSync.native(seen.cwd), realpathSync.native(w.dir), "stdio servers start in the project root");
  assert.ok(existsSync(w.approvals));
  assert.equal(mcpCards(g).length, 0);
});

test("Not now leaves the server waiting, and one open card is not raised twice, even after a restart", async () => {
  const w = world();
  const entry = stdio({}, { description: "Project's own" });
  const first = await open(w, { proj: entry });
  const [card] = mcpCards(first);
  assert.ok(card);
  await first.shutdown();
  // A restart on the same storage finds the card still open.
  const second = await open(w, { proj: entry });
  assert.equal(mcpCards(second).length, 1);
  assert.equal(mcpCards(second)[0]!.id, card.id);
  await second.answerCard(card.id, { optionId: "later" });
  assert.equal(status(second, "proj").status, "needs_approval");
  assert.equal(mcpCards(second).length, 0);
  assert.ok(!existsSync(w.approvals));
});

test("changing a project server's command asks again; changing its description does not", async () => {
  const w = world();
  const entry = stdio();
  const first = await open(w, { proj: entry });
  await first.answerCard(mcpCards(first)[0]!.id, { optionId: "allow" });
  await ready(first, "proj");
  await first.shutdown();

  const renamed = await open(w, { proj: { ...entry, description: "A new description", attach: "always", tools: { deny: ["x"] } } });
  assert.equal(mcpCards(renamed).length, 0);
  await ready(renamed, "proj");
  await renamed.shutdown();

  const changed = await open(w, { proj: { ...entry, args: [...entry.args!, "--extra"] } });
  assert.equal(status(changed, "proj").status, "needs_approval");
  assert.equal(mcpCards(changed).length, 1);
});

test("a server from the user file starts without approval", async () => {
  const w = world();
  const g = await open(w, undefined, { mine: stdio() });
  await ready(g, "mine");
  assert.equal(mcpCards(g).length, 0);
  assert.ok(!existsSync(w.approvals));
});

// ---- connections ----------------------------------------------------------------------

test("tools are cached, and the cache follows the server's own notice that its list changed", async () => {
  const w = world();
  const toolsFile = join(w.dir, "tools.json");
  const g = await open(w, undefined, { mock: stdio({ MOCK_MCP_TOOLS_FILE: toolsFile }) });
  await ready(g, "mock");
  const tools = g.mcpTools("mock")!;
  assert.deepEqual(tools.map((t) => t.name), ["read_thing", "write_thing"]);
  assert.equal(tools[0]!.annotations?.readOnlyHint, true);
  assert.notEqual(tools[1]!.annotations?.readOnlyHint, true);
  assert.equal(tools[0]!.inputSchema.type, "object");
  assert.equal(status(g, "mock").toolCount, 2);
  writeFileSync(toolsFile, JSON.stringify(["extra_thing"]));
  await until(() => g.mcpTools("mock")?.some((t) => t.name === "extra_thing"), "the new tool is cached");
  assert.equal(status(g, "mock").toolCount, 3);
});

test("a ready server can be waited for, a server that cannot be ready is not waited for", async () => {
  const w = world();
  const g = await open(w, undefined, { mine: stdio(), off: stdio({}, { enabled: false }) });
  assert.equal(await g.waitMcpReady("off", 5_000), false);
  assert.equal(await g.waitMcpReady("nobody", 5_000), false);
  assert.equal(await g.waitMcpReady("mine", 60_000), true);
  assert.equal(g.mcpTools("off"), undefined);
});

test("a call returns the server's result and echoes the arguments", async () => {
  const w = world();
  const g = await open(w, undefined, { mock: stdio() });
  await ready(g, "mock");
  const result = await g.callMcpTool("mock", "read_thing", { a: 1 });
  const text = result.content[0]!.type === "text" ? result.content[0]!.text : "";
  assert.deepEqual(JSON.parse(text), { tool: "read_thing", args: { a: 1 }, active: 1 });
  await assert.rejects(g.callMcpTool("nobody", "read_thing", {}), /there is no MCP server named "nobody"/);
});

test("a crash is survived: the call in flight fails, calls fail at once while it is down, then it is back", async () => {
  const w = world();
  const marker = join(w.dir, "crashed");
  const g = await open(w, undefined, { flaky: stdio({ MOCK_MCP_CRASH_ON: "write_thing", MOCK_MCP_CRASH_ONCE: marker }) });
  await ready(g, "flaky");
  await assert.rejects(g.callMcpTool("flaky", "write_thing", {}), /flaky disconnected during the call to write_thing|flaky is not available/);
  // In the meantime a call is refused at once and says why.
  let refusal = "";
  await until(async () => {
    try {
      await g.callMcpTool("flaky", "read_thing", {});
      return status(g, "flaky").status === "ready" && refusal !== "";
    } catch (error) {
      refusal = (error as Error).message;
      return false;
    }
  }, "a refusal while it is down, then ready again");
  assert.match(refusal, /^flaky is not available: /);
  assert.equal(status(g, "flaky").status, "ready");
  const states = (await events(g)).flatMap((e) => (e.type === "mcp.status" && e.server === "flaky" ? [e.status] : []));
  assert.deepEqual(states.slice(0, 5), ["starting", "ready", "unavailable", "starting", "ready"]);
  const down = (await events(g)).find((e) => e.type === "mcp.status" && e.status === "unavailable");
  assert.ok(down?.type === "mcp.status" && down.reason?.startsWith("connection closed"));
  await g.callMcpTool("flaky", "write_thing", {});
});

test("a server that exits on its own is started again", async () => {
  const w = world();
  const g = await open(w, undefined, { short: stdio({ MOCK_MCP_EXIT_AFTER: "1.5" }) });
  await ready(g, "short");
  await until(() => status(g, "short").status !== "ready", "it exits");
  assert.equal(status(g, "short").status === "unavailable" || status(g, "short").status === "starting", true);
  await ready(g, "short");
});

test("concurrency 1 runs overlapping calls one at a time; without it they overlap", async () => {
  const w = world();
  const g = await open(w, undefined, { one: stdio({}, { concurrency: 1 }), free: stdio() });
  await ready(g, "one");
  await ready(g, "free");
  const together = async (server: string) =>
    Promise.all([g.callMcpTool(server, "read_thing", { delay_ms: 300 }), g.callMcpTool(server, "write_thing", { delay_ms: 300 })]).then((results) =>
      results.map((r) => (JSON.parse((r.content[0] as { text: string }).text) as { active: number }).active),
    );
  assert.deepEqual(await together("one"), [1, 1]);
  assert.deepEqual((await together("free")).sort(), [1, 2]);
});

test("a call that waits too long for its turn fails as busy", async () => {
  const w = world();
  const g = await open(w, undefined, { one: stdio({}, { concurrency: 1 }) }, { queueLimitMs: 300 });
  await ready(g, "one");
  const slow = g.callMcpTool("one", "read_thing", { delay_ms: 1500 });
  await pause(100);
  await assert.rejects(g.callMcpTool("one", "read_thing", {}), /^Error: one is busy$/);
  await slow;
  // The queue is free again.
  await g.callMcpTool("one", "read_thing", {});
});

test("a call that runs too long times out, and the server stays usable", async () => {
  const w = world();
  const g = await open(w, undefined, { slow: stdio({}, { timeoutSeconds: 0.4 }) });
  await ready(g, "slow");
  await assert.rejects(g.callMcpTool("slow", "read_thing", { delay_ms: 3000 }), /slow › read_thing did not answer within 0\.4 seconds/);
  assert.equal(status(g, "slow").status, "ready");
  await g.callMcpTool("slow", "read_thing", {});
});

test("a time spent waiting in the queue does not count against the call's own timeout", async () => {
  const w = world();
  const g = await open(w, undefined, { one: stdio({}, { concurrency: 1, timeoutSeconds: 1 }) });
  await ready(g, "one");
  const first = g.callMcpTool("one", "read_thing", { delay_ms: 700 });
  const second = g.callMcpTool("one", "read_thing", { delay_ms: 700 });
  await Promise.all([first, second]);
});

test("a very large result is cut at 200,000 characters with a note of what was dropped", async () => {
  const w = world();
  const g = await open(w, undefined, { big: stdio() });
  await ready(g, "big");
  const result = await g.callMcpTool("big", "read_thing", { size: 250_000 });
  const texts = result.content.flatMap((c) => (c.type === "text" ? [c.text] : []));
  assert.equal(texts[0]!.length, 200_000);
  assert.match(texts[1]!, /50000 more characters were dropped/);
});

test("shutdown stops every server, even one that ignores its input closing", async () => {
  const w = world();
  const info = join(w.dir, "info.json");
  const g = await open(w, undefined, { stubborn: stdio({ MOCK_MCP_INFO_FILE: info, MOCK_MCP_IGNORE_STDIN: "1" }) });
  await ready(g, "stubborn");
  const { pid } = JSON.parse(readFileSync(info, "utf8")) as { pid: number };
  process.kill(pid, 0);
  await g.shutdown();
  assert.throws(() => process.kill(pid, 0), /ESRCH|kill/, "the server process is still running");
});

test("shutting down while a server is still starting leaves nothing running", async () => {
  const w = world();
  const info = join(w.dir, "info.json");
  const g = await open(w, undefined, { early: stdio({ MOCK_MCP_INFO_FILE: info }) });
  await g.shutdown();
  // If the process got as far as writing its pid, it must be gone.
  await pause(200);
  if (existsSync(info)) {
    const { pid } = JSON.parse(readFileSync(info, "utf8")) as { pid: number };
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, "the early process is gone", 10_000);
  }
});

// ---- remote servers ----------------------------------------------------------------------

async function serveMock(env: Record<string, string>): Promise<void> {
  const child = spawn(mock.command, mock.args, { env: { ...process.env, ...env }, stdio: "ignore", windowsHide: true });
  children.push(child);
}

test("a remote server is reached over Streamable HTTP", async () => {
  const w = world();
  const port = await freePort();
  await serveMock({ MOCK_MCP_HTTP: String(port) });
  const g = await open(w, undefined, { remote: { description: "Over HTTP", url: `http://127.0.0.1:${port}/mcp`, headers: { "x-test": "1" } } });
  await ready(g, "remote");
  assert.deepEqual(g.mcpTools("remote")!.map((t) => t.name), ["read_thing", "write_thing"]);
  const result = await g.callMcpTool("remote", "read_thing", { via: "http" });
  assert.match((result.content[0] as { text: string }).text, /"via":"http"/);
});

test("a server that only speaks the older SSE transport is reached by falling back to it", async () => {
  const w = world();
  const port = await freePort();
  await serveMock({ MOCK_MCP_SSE: String(port) });
  const g = await open(w, undefined, { legacy: { description: "Over SSE", url: `http://127.0.0.1:${port}/sse` } });
  await ready(g, "legacy");
  const result = await g.callMcpTool("legacy", "write_thing", { via: "sse" });
  assert.match((result.content[0] as { text: string }).text, /"via":"sse"/);
});

// ---- the commands --------------------------------------------------------------------------

test("tacet mcp list shows each server, where it is declared and how it stands", async () => {
  const w = world();
  writeFileSync(w.userFile, JSON.stringify({ mine: stdio({}, { description: "Mine" }), gone: stdio({}, { enabled: false, description: "Off" }), lacking: stdio({ A: "${env:TACET_T_NOPE}" }, { description: "Needs a variable" }) }));
  const lines: string[] = [];
  const code = await mcpCommand(["list"], { projectRoot: w.dir, project: { proj: stdio({}, { description: "From the project" }), bad: { command: "x" } }, userFile: w.userFile, approvalsFile: w.approvals, env: {}, out: (l) => lines.push(l) });
  assert.equal(code, 0);
  const text = lines.join("\n");
  assert.match(lines[0]!, /^NAME\s+RUNS\s+DECLARED IN\s+STATUS\s+DESCRIPTION$/);
  assert.match(text, /^mine\s+gateway\s+user\s+ready to start\s+Mine$/m);
  assert.match(text, /^proj\s+gateway\s+project\s+needs approval\s+From the project$/m);
  assert.match(text, /^gone\s+gateway\s+user\s+disabled/m);
  assert.match(text, /^lacking\s+gateway\s+user\s+unavailable: TACET_T_NOPE is not set/m);
  assert.match(text, /^bad\s+gateway\s+project\s+unavailable: description is required/m);
});

test("tacet mcp test refuses an unapproved project server when nobody can be asked, and starts nothing", async () => {
  const w = world();
  const info = join(w.dir, "info.json");
  const lines: string[] = [];
  const code = await mcpCommand(["test", "proj"], { projectRoot: w.dir, project: { proj: stdio({ MOCK_MCP_INFO_FILE: info }) }, userFile: w.userFile, approvalsFile: w.approvals, interactive: false, out: (l) => lines.push(l) });
  assert.equal(code, 1);
  assert.match(lines.join("\n"), /has not been approved/);
  assert.match(lines.join("\n"), /Not started\. Approve it by running "tacet mcp test proj" in a terminal/);
  await pause(400);
  assert.ok(!existsSync(info));
});

test("tacet mcp test starts an approved server, lists its tools and leaves no process behind", async () => {
  const w = world();
  const info = join(w.dir, "info.json");
  writeFileSync(w.userFile, JSON.stringify({ mine: stdio({ MOCK_MCP_INFO_FILE: info }) }));
  const lines: string[] = [];
  const code = await mcpCommand(["test", "mine"], { projectRoot: w.dir, project: undefined, userFile: w.userFile, approvalsFile: w.approvals, out: (l) => lines.push(l) });
  assert.equal(code, 0, lines.join("\n"));
  assert.match(lines.join("\n"), /mine is working: 2 tools\./);
  assert.match(lines.join("\n"), /read_thing  \(read-only\)/);
  const { pid } = JSON.parse(readFileSync(info, "utf8")) as { pid: number };
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, "the tested server is stopped", 10_000);
  const none: string[] = [];
  assert.equal(await mcpCommand(["test", "ghost"], { projectRoot: w.dir, project: undefined, userFile: w.userFile, approvalsFile: w.approvals, out: (l) => none.push(l) }), 1);
  assert.match(none.join("\n"), /There is no MCP server named "ghost"\. Declared: mine\./);
});

test("the tacet command itself reads the project's config and, with no terminal, will not approve", async () => {
  const w = world();
  const home = join(w.dir, "home");
  mkdirSync(home);
  mkdirSync(join(w.dir, ".tacet"));
  writeFileSync(join(w.dir, ".tacet", "config.json"), JSON.stringify({ mcp: { proj: stdio({}, { description: "Declared in the project" }) } }));
  const cli = nodeScript("src/cli.ts");
  // The home directory is the temporary one, so neither the user's file nor the approvals file is the real one.
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = execFile(cli.command, [...cli.args, ...args, "--cwd", w.dir], { env: { ...process.env, HOME: home, USERPROFILE: home }, windowsHide: true }, (error, stdout, stderr) => resolve({ code: child.exitCode ?? (error ? 1 : 0), out: `${stdout}${stderr}` }));
      child.stdin?.end();
    });
  const listed = await run("mcp", "list");
  assert.equal(listed.code, 0, listed.out);
  assert.match(listed.out, /proj\s+gateway\s+project\s+needs approval\s+Declared in the project/);
  const tested = await run("mcp", "test", "proj");
  assert.equal(tested.code, 1, tested.out);
  assert.match(tested.out, /has not been approved/);
  assert.ok(!existsSync(join(home, ".tacet", "approved-mcp.json")));
  const help = await run("help");
  assert.match(help.out, /tacet mcp list/);
  assert.match(help.out, /tacet mcp test <name>/);
});
