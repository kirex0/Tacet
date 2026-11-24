/**
 * Shared helpers for hosted-mode tests: plain HTTP requests that may set any Host and Origin,
 * server settings without a file, and a gateway with both listeners on free ports.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../../src/adapters/adapter.js";
import { Gateway } from "../../src/gateway.js";
import { LocalTokenAuth, type AuthProvider } from "../../src/providers/auth.js";
import { LocalProcessRunner } from "../../src/providers/runner.js";
import { MemoryStorage } from "../../src/providers/storage.js";
import type { ServerSettings } from "../../src/server/settings.js";

/** One request to 127.0.0.1, with the headers exactly as given: `fetch` will not let a caller set Host. */
export function raw(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * Settings for a gateway at http://tacet.test on any free port. The address-derived fields
 * (origin, host, hosts, basePath, secure) follow `publicUrl` unless they are given too.
 */
export function settingsFor(overrides: Partial<ServerSettings> = {}): ServerSettings {
  const publicUrl = (overrides.publicUrl ?? "http://tacet.test").replace(/\/+$/, "");
  const address = new URL(publicUrl);
  return {
    publicUrl,
    origin: address.origin,
    host: address.host,
    basePath: address.pathname === "/" ? "" : address.pathname.replace(/\/+$/, ""),
    secure: address.protocol === "https:",
    bind: "127.0.0.1",
    port: 0,
    hosts: [address.host],
    allowedOrigins: [],
    frameAncestors: [],
    issuers: [],
    serverKeyHashes: [],
    sessionSecret: new Uint8Array(randomBytes(32)),
    standardMcp: {},
    standardRules: [],
    mcpSources: "all",
    ...overrides,
  };
}

class Session implements AgentSession {
  readonly sessionId = "s1";
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  constructor(readonly options: StartSessionOptions) {}
  prompt() {
    return new Promise<{ stopReason: string }>(() => {});
  }
  async cancel() {}
  async close() {}
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

/** Accepts only the token `good`, as Uma. */
const goodOnly: AuthProvider = {
  async authenticate({ token }) {
    const uma = { userId: "u1", tenantId: "t", name: "Uma" };
    return token === "good" ? uma : null;
  },
};

/**
 * A hosted gateway on a temporary git repository, with a stand-in agent that never answers.
 * `port` is the public listener's; `gateway.url` is the loopback one, where `localToken` works.
 */
export async function startHosted(options: { settings?: Partial<ServerSettings>; publicAuth?: AuthProvider }): Promise<{
  gateway: Gateway;
  port: number;
  localToken: string;
  close(): Promise<void>;
}> {
  const root = mkdtempSync(join(tmpdir(), "tacet-hosted-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.ts"), "export const app = 1;\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");

  const auth = new LocalTokenAuth();
  const adapter: AgentAdapter = { start: async (o) => new Session(o) };
  const gateway = new Gateway({
    auth,
    publicAuth: options.publicAuth ?? goodOnly,
    server: settingsFor(options.settings),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles: [{ name: "alpha", agent: "alpha", command: "x" }],
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
  });
  const close = async () => {
    try {
      await gateway.shutdown();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  };
  try {
    await gateway.listen();
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
  return { gateway, port: gateway.publicPort!, localToken: auth.token, close };
}
