/**
 * Secrets reach MCP entries and agent profiles through a provider.
 * The upstream server is test/fixtures/mock-mcp.ts; the agent is a stand-in that records what it was started with.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { nodeScript } from "../src/config.js";
import type { AgentProfile } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import type { McpServerConfig } from "../src/mcp/registry.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { EnvSecrets, type SecretsProvider } from "../src/providers/secrets.js";
import { MemoryStorage } from "../src/providers/storage.js";

const mock = nodeScript("test/fixtures/mock-mcp.ts");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => unknown, label: string, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!(await what()) && Date.now() < end) await pause(25);
  assert.ok(await what(), `timed out waiting for: ${label}`);
};

class Session implements AgentSession {
  readonly capabilities = { resume: true, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  constructor(readonly sessionId: string, readonly options: StartSessionOptions) {}
  async prompt() {
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class Agent implements AgentAdapter {
  sessions: Session[] = [];
  async start(options: StartSessionOptions) {
    const session = new Session(`s-${this.sessions.length + 1}`, options);
    this.sessions.push(session);
    return session;
  }
}

const dirs: string[] = [];
const gateways: Gateway[] = [];

async function open(servers: Record<string, McpServerConfig>, secrets: SecretsProvider, extra: Partial<GatewayOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tacet-secrets-"));
  dirs.push(dir);
  execFileSync("git", ["-C", dir, "init", "-b", "main"]);
  writeFileSync(join(dir, ".gitignore"), ".tacet/\n");
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init"]);
  const userFile = join(dir, "user-mcp.json");
  writeFileSync(userFile, JSON.stringify(servers));
  const agent = new Agent();
  const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x", env: { KEEP: "1" }, secrets: ["AGENT_KEY", "ABSENT"] }];
  const gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: agent,
    profiles,
    availableProfiles: ["alpha"],
    defaultWorkerProfile: "alpha",
    projectRoot: dir,
    rulesFile: join(dir, "rules.json"),
    schedulesFile: join(dir, "schedules.json"),
    scheduleTickMs: 3_600_000,
    userMcpFile: userFile,
    mcpApprovalsFile: join(dir, "approved.json"),
    mcpTuning: { backoffMs: [50] },
    secrets,
    ...extra,
  });
  gateways.push(gateway);
  await gateway.listen();
  return { gateway, agent };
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

const entry = (env: Record<string, string>): McpServerConfig => ({ description: "A mock server", command: mock.command, args: mock.args, env });
const infoOf = (g: Gateway, name: string) => g.listMcpServers().find((s) => s.name === name);

test("the environment provider reads the environment it was given", () => {
  assert.equal(new EnvSecrets({ A: "1" }).get("A"), "1");
  assert.equal(new EnvSecrets({}).get("A"), undefined);
});

test("an MCP entry is filled from the provider, not from process.env", async () => {
  assert.equal(process.env.DB_URL, undefined);
  const { gateway } = await open({ db: entry({ URL: "${env:DB_URL}" }) }, { get: (n) => (n === "DB_URL" ? "postgres://x" : undefined) });
  await until(() => infoOf(gateway, "db")?.status === "ready", "db ready");
});

test("a value the provider does not have reads as not set", async () => {
  const { gateway } = await open({ jira: entry({ TOKEN: "${env:JIRA_TOKEN}" }) }, { get: () => undefined });
  const info = infoOf(gateway, "jira")!;
  assert.deepEqual({ status: info.status, reason: info.reason }, { status: "unavailable", reason: "JIRA_TOKEN is not set" });
});

test("an agent profile is started with the secrets it names", async () => {
  const { gateway, agent } = await open({}, { get: (n) => (n === "AGENT_KEY" ? "k" : undefined) });
  await gateway.listModels("alpha");
  assert.deepEqual(agent.sessions.at(-1)!.options.profile.env, { KEEP: "1", AGENT_KEY: "k" });
});

test("load is awaited before servers are read", async () => {
  let loaded = false;
  const provider: SecretsProvider = {
    async load() {
      await pause(50);
      loaded = true;
    },
    get(name) {
      if (!loaded) throw new Error("read before load");
      return name === "DB_URL" ? "postgres://x" : undefined;
    },
  };
  const { gateway } = await open({ db: entry({ URL: "${env:DB_URL}" }) }, provider);
  assert.equal(loaded, true);
  await until(() => infoOf(gateway, "db")?.status === "ready", "db ready");
});
