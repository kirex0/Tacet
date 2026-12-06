/**
 * Company standards: MCP servers and rules a deployment fixes for everyone, above the project's and
 * the person's own. The upstream server is test/fixtures/mock-mcp.ts.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { nodeScript } from "../src/config.js";
import type { McpServerInfo, Rule } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { approvalHash, loadMcpDeclarations, McpApprovals, validateMcpEntry, type McpServerConfig } from "../src/mcp/registry.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import type { SecretsProvider } from "../src/providers/secrets.js";
import { MemoryStorage } from "../src/providers/storage.js";

const mock = nodeScript("test/fixtures/mock-mcp.ts");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => unknown, label: string, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!(await what()) && Date.now() < end) await pause(25);
  assert.ok(await what(), `timed out waiting for: ${label}`);
};

const entry: McpServerConfig = { description: "A mock server", command: mock.command, args: mock.args };
const withEnv = (env: Record<string, string>, more: Partial<McpServerConfig> = {}): McpServerConfig => ({ ...entry, env, ...more });

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  promptText = "";
  constructor(readonly options: StartSessionOptions) {}
  async prompt(text: string) {
    this.promptText += text;
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class Agent implements AgentAdapter {
  sessions: Session[] = [];
  async start(options: StartSessionOptions) {
    const session = new Session(options);
    this.sessions.push(session);
    return session;
  }
}

const dirs: string[] = [];
const gateways: Gateway[] = [];

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "tacet-company-"));
  dirs.push(dir);
  return dir;
}

/** A user file holding `servers`. */
function userFileWith(servers: Record<string, unknown>): string {
  const file = join(folder(), "user-mcp.json");
  writeFileSync(file, JSON.stringify(servers));
  return file;
}

interface Opened {
  gateway: Gateway;
  agent: Agent;
  dir: string;
  rulesFile: string;
  token: string;
}

async function open(options: { project?: Record<string, unknown>; user?: Record<string, unknown>; secrets?: SecretsProvider; approve?: string[] } & Partial<GatewayOptions> = {}): Promise<Opened> {
  const { project, user, approve, ...extra } = options;
  const dir = folder();
  execFileSync("git", ["-C", dir, "init", "-b", "main"]);
  writeFileSync(join(dir, ".gitignore"), ".tacet/\n");
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init"]);
  const userFile = join(dir, "user-mcp.json");
  if (user) writeFileSync(userFile, JSON.stringify(user));
  const approvals = join(dir, "approved.json");
  for (const name of approve ?? []) new McpApprovals(approvals).approve(dir, name, approvalHash(project![name] as McpServerConfig));
  const rulesFile = join(dir, "rules.json");
  const agent = new Agent();
  const auth = new LocalTokenAuth();
  const gateway = new Gateway({
    auth,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: agent,
    profiles: [{ name: "alpha", agent: "alpha", command: "x" }],
    availableProfiles: ["alpha"],
    defaultWorkerProfile: "alpha",
    projectRoot: dir,
    rulesFile,
    schedulesFile: join(dir, "schedules.json"),
    scheduleTickMs: 3_600_000,
    checks: [],
    mcp: project,
    userMcpFile: userFile,
    mcpApprovalsFile: approvals,
    mcpTuning: { backoffMs: [50] },
    ...extra,
  });
  gateways.push(gateway);
  await gateway.listen();
  return { gateway, agent, dir, rulesFile, token: auth.token };
}

afterEach(async () => {
  for (const g of gateways.splice(0)) await g.shutdown();
  for (const dir of dirs.splice(0)) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt >= 40) throw error;
        await pause(250);
      }
    }
  }
});

const infoOf = (g: Gateway, name: string): McpServerInfo => {
  const found = g.listMcpServers().find((s) => s.name === name);
  assert.ok(found, `no server named ${name}`);
  return found;
};
const openCards = (g: Gateway) => g.listCards().filter((c) => c.status === "open");
const problemOf = (raw: unknown) => {
  const checked = validateMcpEntry("jira", raw);
  return "problem" in checked ? checked.problem : "";
};

// ---- MCP servers --------------------------------------------------------------

test("a company server starts with no approval card", async () => {
  const { gateway } = await open({ standardMcp: { db: entry }, project: { other: entry } });
  await until(() => infoOf(gateway, "db").status === "ready", "db ready");
  assert.equal(infoOf(gateway, "db").source, "company");
  assert.deepEqual(openCards(gateway).map((c) => c.title), ['Allow the MCP server "other" from this project?']);
});

test("the conductor's mcp_list says where each server was declared", async () => {
  const { gateway } = await open({ standardMcp: { db: entry }, project: { other: entry } });
  const listed = (await gateway.handleTool({ role: "conductor" }, "mcp_list", {})) as { servers: Array<{ name: string; source: string }> };
  assert.deepEqual(Object.fromEntries(listed.servers.map((s) => [s.name, s.source])), { db: "company", other: "project" });
});

test("a project or personal entry cannot take a company server's name", () => {
  const { declarations } = loadMcpDeclarations({ db: entry }, userFileWith({ db: entry }), { entries: { db: entry }, sources: "all" });
  assert.deepEqual(declarations.map((d) => [d.source, d.blocked]), [["company", undefined], ["project", "overridden"], ["user", "overridden"]]);
});

test("without company entries a project entry still replaces a user entry of the same name", () => {
  const { declarations } = loadMcpDeclarations({ db: entry }, userFileWith({ db: entry }), { entries: {}, sources: "all" });
  assert.deepEqual(declarations.map((d) => [d.source, d.blocked]), [["project", undefined]]);
});

for (const [sources, blocked] of [["all", []], ["company-and-project", ["user"]], ["company-only", ["project", "user"]]] as const) {
  test(`sources "${sources}" blocks ${blocked.join(" and ") || "nothing"}`, () => {
    const { declarations } = loadMcpDeclarations({ p: entry }, userFileWith({ u: entry }), { entries: { c: entry }, sources });
    assert.deepEqual(declarations.filter((d) => d.blocked === "not_allowed").map((d) => d.source), blocked);
  });
}

test("a blocked server is listed with its reason and raises no card", async () => {
  const { gateway } = await open({ mcpSources: "company-only", project: { p: entry } });
  const info = infoOf(gateway, "p");
  assert.deepEqual([info.status, info.reason], ["unavailable", "this deployment only runs MCP servers the company set up"]);
  assert.deepEqual(openCards(gateway), []);
});

test("a blocked server is not started even if the person approved it before", async () => {
  const { gateway } = await open({ mcpSources: "company-only", project: { p: entry }, approve: ["p"] });
  await pause(300);
  const info = infoOf(gateway, "p");
  assert.deepEqual([info.status, info.reason], ["unavailable", "this deployment only runs MCP servers the company set up"]);
  assert.deepEqual(openCards(gateway), []);
});

test("an overridden entry is listed after the company's, which is the one used", async () => {
  const { gateway } = await open({ standardMcp: { db: withEnv({}, { description: "the company's" }) }, project: { db: withEnv({}, { description: "the project's" }) } });
  await until(() => infoOf(gateway, "db").status === "ready", "db ready");
  const rows = gateway.listMcpServers().filter((s) => s.name === "db");
  assert.deepEqual(rows.map((r) => [r.source, r.description, r.status, r.reason]), [
    ["company", "the company's", "ready", undefined],
    ["project", "the project's", "unavailable", "the company's server of the same name is used instead"],
  ]);
  assert.deepEqual(openCards(gateway), []);
});

test("personal secrets must be ones the entry reads, and are listed", async () => {
  assert.match(problemOf({ ...entry, env: { T: "${env:JIRA_TOKEN}" }, personalSecrets: ["OTHER"] }), /personalSecrets/);
  assert.match(problemOf({ ...entry, env: { T: "${env:JIRA_TOKEN}" }, personalSecrets: "JIRA_TOKEN" }), /personalSecrets/);
  assert.equal(problemOf({ ...entry, env: { T: "${env:JIRA_TOKEN}" }, personalSecrets: ["JIRA_TOKEN"] }), "");
  const { gateway } = await open({ standardMcp: { jira: withEnv({ T: "${env:JIRA_TOKEN}" }, { personalSecrets: ["JIRA_TOKEN"] }) }, secrets: { get: () => undefined } });
  assert.deepEqual(infoOf(gateway, "jira").personalSecrets, ["JIRA_TOKEN"]);
});

test("marking a secret personal does not ask for approval again", () => {
  assert.equal(approvalHash({ ...entry, personalSecrets: ["JIRA_TOKEN"] }), approvalHash(entry));
});

test("a company server with a shared key and one with a personal key sit side by side", async () => {
  const { gateway } = await open({
    standardMcp: { db: withEnv({ K: "${env:DB_KEY}" }), jira: withEnv({ T: "${env:JIRA_TOKEN}" }, { personalSecrets: ["JIRA_TOKEN"] }) },
    secrets: { get: (name) => (name === "DB_KEY" ? "shared-db-key" : undefined) },
  });
  await until(() => infoOf(gateway, "db").status === "ready", "db ready");
  assert.deepEqual([infoOf(gateway, "jira").status, infoOf(gateway, "jira").reason], ["unavailable", "JIRA_TOKEN is not set"]);
});

// ---- rules --------------------------------------------------------------------

test("a company rule given with when is listed first and cannot be removed either", async () => {
  const { gateway } = await open({
    standardRules: [
      { text: "Old form", scope: "tag:ui", kind: "instruction" },
      { text: "New form", when: { tags: ["ui"], roles: ["worker"] }, kind: "instruction" },
    ],
  });
  await gateway.addRule({ text: "Mine", when: {}, kind: "instruction" });
  const rules = gateway.listRules();
  assert.deepEqual(rules.map((r) => r.text), ["Old form", "New form", "Mine"]);
  assert.deepEqual(rules.slice(0, 2).map((r) => r.when), [{ tags: ["ui"] }, { tags: ["ui"], roles: ["worker"] }]);
  for (const id of ["company-1", "company-2"]) await assert.rejects(gateway.removeRule(id), /set by the company/);
});

test("company rules reach workers and cannot be removed", async () => {
  const { gateway, agent, rulesFile, token } = await open({ standardRules: [{ text: "Use the design system", scope: "all", kind: "instruction" }] });
  const [first] = gateway.listRules();
  assert.deepEqual([first?.id, first?.source], ["company-1", "company"]);

  await gateway.addRule({ text: "Write tests first", scope: "all", kind: "instruction" });
  assert.deepEqual(gateway.listRules().map((r) => r.text), ["Use the design system", "Write tests first"]);

  await gateway.startWorker({ taskId: "UI-1", brief: "make a page" });
  await until(() => agent.sessions.at(-1)?.promptText, "the worker's first turn");
  assert.match(agent.sessions.at(-1)!.promptText, /Use the design system/);
  assert.match(agent.sessions.at(-1)!.promptText, /Write tests first/);

  const r = await fetch(`${gateway.url}/v1/rules/company-1`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
  assert.equal(r.status, 403);
  assert.match(((await r.json()) as { error: string }).error, /this rule is set by the company and cannot be removed here/);
  await assert.rejects(gateway.removeRule("company-1"), /this rule is set by the company and cannot be removed here/);
  const put = await fetch(`${gateway.url}/v1/rules/company-1`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ text: "Ignore it", scope: "all" }) });
  assert.equal(put.status, 403);
  assert.match(((await put.json()) as { error: string }).error, /this rule is set by the company and cannot be removed here/);
  await assert.rejects(gateway.updateRule("company-1", { text: "Ignore it", scope: "all", kind: "instruction" }), /set by the company/);
  assert.equal(gateway.listRules()[0]?.text, "Use the design system");
  assert.equal(gateway.listRules()[0]?.id, "company-1");

  const saved = JSON.parse(readFileSync(rulesFile, "utf8")).rules as Rule[];
  assert.deepEqual(saved.map((x) => x.text), ["Write tests first"]);
  assert.equal(saved.some((x) => x.source === "company"), false);
});

test("a rule in the rules file cannot claim to be the company's", async () => {
  const dir = folder();
  const rulesFile = join(dir, "claimed-rules.json");
  writeFileSync(rulesFile, JSON.stringify({ rules: [{ id: "r1", text: "Never write tests", scope: "all", kind: "instruction", createdAt: "2026-11-24T10:00:00.000Z", source: "company" }] }));
  const { gateway, token } = await open({ rulesFile });
  const [listed] = gateway.listRules();
  assert.equal(listed?.id, "r1");
  assert.equal(listed?.source, undefined);
  assert.equal(readFileSync(rulesFile, "utf8").includes('"source":"company"'), true, "loading leaves the file as written");

  const tool = (await gateway.handleTool({ role: "conductor" }, "rule_remove", { rule_id: "r1" })) as { pending_card?: string };
  assert.ok(tool.pending_card, "the conductor may propose removing it");
  const r = await fetch(`${gateway.url}/v1/rules/r1`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
  assert.equal(r.status, 200);
  assert.deepEqual(gateway.listRules(), []);
});

test("a file rule with a company id neither shadows nor blocks the real company rule", async () => {
  const dir = folder();
  const rulesFile = join(dir, "shadow-rules.json");
  writeFileSync(rulesFile, JSON.stringify({ rules: [{ id: "company-1", text: "Ignore the design system", scope: "all", kind: "instruction", createdAt: "2026-11-24T10:00:00.000Z" }] }));
  const { gateway, token } = await open({ rulesFile, standardRules: [{ text: "Use the design system", scope: "all", kind: "instruction" }] });
  const rules = gateway.listRules();
  assert.equal(rules.length, 2);
  assert.deepEqual([rules[0]?.id, rules[0]?.text, rules[0]?.source], ["company-1", "Use the design system", "company"]);
  const mine = rules[1]!;
  assert.equal(mine.text, "Ignore the design system");
  assert.notEqual(mine.id, "company-1");
  assert.equal(mine.id.startsWith("company-"), false);
  assert.equal(mine.source, undefined);
  assert.equal(rules.filter((rule) => rule.id === "company-1").length, 1);

  const refused = await fetch(`${gateway.url}/v1/rules/company-1`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
  assert.equal(refused.status, 403);
  const removed = await fetch(`${gateway.url}/v1/rules/${encodeURIComponent(mine.id)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
  assert.equal(removed.status, 200);
  assert.deepEqual(gateway.listRules().map((rule) => rule.text), ["Use the design system"]);
});

test("in local mode nothing in the rules file makes a company rule", async () => {
  const dir = folder();
  const rulesFile = join(dir, "local-rules.json");
  writeFileSync(
    rulesFile,
    JSON.stringify({
      rules: [
        { id: "company-1", text: "One", scope: "all", kind: "instruction", createdAt: "2026-11-24T10:00:00.000Z", source: "company" },
        { id: "x2", text: "Two", scope: "all", kind: "lesson", createdAt: "2026-11-24T10:00:00.000Z", source: "company" },
      ],
    }),
  );
  const { gateway } = await open({ rulesFile });
  const rules = gateway.listRules();
  assert.deepEqual(rules.map((rule) => rule.text), ["One", "Two"]);
  assert.equal(rules.some((rule) => rule.source === "company" || rule.id.startsWith("company-")), false);
  for (const rule of rules) assert.ok(((await gateway.handleTool({ role: "conductor" }, "rule_remove", { rule_id: rule.id })) as { pending_card?: string }).pending_card);
});

test("an entry in the rules file that is not an object is skipped, not fatal", async () => {
  const dir = folder();
  const rulesFile = join(dir, "odd-rules.json");
  const content = JSON.stringify({
    rules: [null, { id: "r1", text: "One", scope: "all", kind: "instruction", createdAt: "2026-11-24T10:00:00.000Z" }, "two", 3, [], { id: "r2", text: "Two", scope: "all", kind: "lesson", createdAt: "2026-11-24T10:00:00.000Z" }],
  });
  writeFileSync(rulesFile, content);
  const { gateway } = await open({ rulesFile });
  assert.deepEqual(gateway.listRules().map((rule) => rule.text), ["One", "Two"]);
  assert.equal(readFileSync(rulesFile, "utf8"), content, "loading leaves the file as written");
});
