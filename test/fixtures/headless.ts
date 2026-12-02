/**
 * Shared setup for the headless-mode tests: a stand-in agent whose turns can be held open, a git project,
 * and a headless gateway with timings short enough to test. No real agent is ever started.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../../src/adapters/adapter.js";
import type { AgentProfile } from "../../src/core/types.js";
import { Gateway, type GatewayOptions } from "../../src/gateway.js";
import { LocalTokenAuth } from "../../src/providers/auth.js";
import { LocalProcessRunner } from "../../src/providers/runner.js";
import { MemoryStorage, type StorageProvider } from "../../src/providers/storage.js";

export class HeldSession implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions, private readonly adapter: HeldAdapter) {}
  async prompt(text: string) {
    this.prompts.push(text);
    // While held, the worker is "running"; releasing ends its turn, and its last words become its report.
    if (this.adapter.held) await this.adapter.held;
    this.options.hooks.onUpdate({ kind: "text", text: `finished ${this.prompts.length}` });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

export class HeldAdapter implements AgentAdapter {
  sessions: HeldSession[] = [];
  held?: Promise<void>;
  private release?: () => void;
  hold(): void {
    this.held = new Promise((resolve) => (this.release = resolve));
  }
  letGo(): void {
    this.release?.();
    this.held = undefined;
  }
  async start(options: StartSessionOptions) {
    const session = new HeldSession(options, this);
    this.sessions.push(session);
    return session;
  }
}

export const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

export function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "tacet-headless-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/local/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
  return repo;
}

export const removeRepo = (repo: string) => rmSync(repo, { recursive: true, force: true, maxRetries: 5 });

export interface Rig {
  gateway: Gateway;
  adapter: HeldAdapter;
  storage: StorageProvider;
  auth: LocalTokenAuth;
}

/** A gateway on `repo`. Pass `storage` to simulate a restart. Headless unless `headless: false` is given. */
export async function startGateway(repo: string, { adapter: given, ...overrides }: Partial<GatewayOptions> & { adapter?: HeldAdapter } = {}): Promise<Rig> {
  const adapter = given ?? new HeldAdapter();
  const storage = overrides.storage ?? new MemoryStorage();
  const auth = new LocalTokenAuth();
  const gateway = new Gateway({
    auth,
    storage,
    runner: new LocalProcessRunner(),
    adapter,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    headless: true,
    headlessCoalesceMs: 60,
    ...overrides,
  });
  await gateway.listen();
  return { gateway, adapter, storage, auth };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check: () => boolean | Promise<boolean>, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

export const conductor = { role: "conductor" as const };

/** The internal tool endpoint, as the bridge calls it. */
export async function callTool(gateway: Gateway, token: string, tool: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: any; error?: string }> {
  const res = await fetch(`${gateway.url}/internal/tool`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ tool, args }),
  });
  return (await res.json()) as { ok: boolean; result?: any; error?: string };
}
