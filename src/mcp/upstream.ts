/**
 * The gateway as an MCP client: it runs or connects to the servers the human declared, keeps them
 * up, caches their tool lists and carries calls to them. One connection per server, shared by every
 * caller, for the life of the gateway.
 *
 * `McpHub` is what the gateway holds. `UpstreamServer` is one connection with its restarts, its
 * queue and its limits. `probeUpstream` makes a single attempt and closes, for `tacet mcp test`.
 */
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError, ToolListChangedNotificationSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { version } from "../config.js";
import type { McpServerInfo, McpStatus } from "../core/types.js";
import {
  approvalHash,
  BLOCKED_REASONS,
  describeForApproval,
  envReferences,
  expandLaunch,
  loadMcpDeclarations,
  McpApprovals,
  type McpDeclaration,
  type McpLaunch,
  type McpServerConfig,
  type McpSources,
} from "./registry.js";
import { EnvSecrets, type SecretsProvider } from "../providers/secrets.js";

/** A tool as the server described it. The schema is JSON Schema, passed on as it came. */
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface McpTuning {
  /** Waits before each restart; the last one repeats. */
  backoffMs: number[];
  /** How long a call may wait for a free slot before it fails with "<server> is busy". */
  queueLimitMs: number;
  /** How long connecting and the first tool list may take. */
  startTimeoutMs: number;
  /** How long a connection must last before the next failure starts the backoff again. */
  stableMs: number;
}

export const DEFAULT_TUNING: McpTuning = { backoffMs: [1000, 5000, 30_000, 300_000], queueLimitMs: 120_000, startTimeoutMs: 120_000, stableMs: 60_000 };
export const DEFAULT_CALL_TIMEOUT_SECONDS = 120;
/** Total text one result may carry. */
export const MCP_TEXT_LIMIT = 200_000;

/** Cuts a result's text to the limit; anything that is not text passes as it is. */
export function capText(result: CallToolResult, limit = MCP_TEXT_LIMIT): CallToolResult {
  let room = limit;
  let dropped = 0;
  const content: CallToolResult["content"] = [];
  for (const item of result.content ?? []) {
    if (item.type !== "text") {
      content.push(item);
      continue;
    }
    if (item.text.length <= room) {
      room -= item.text.length;
      content.push(item);
    } else {
      dropped += item.text.length - room;
      if (room > 0) content.push({ ...item, text: item.text.slice(0, room) });
      room = 0;
    }
  }
  if (dropped === 0) return result;
  content.push({ type: "text", text: `[Tacet cut this result: ${dropped} more characters were dropped to keep it within ${limit}]` });
  return { ...result, content };
}

/** A server started through a shell or npx has children of its own; on Windows killing the parent leaves them. */
function killTree(pid: number | null): void {
  if (!pid) return;
  try {
    process.kill(pid, 0);
  } catch {
    return;
  }
  if (process.platform === "win32") spawn("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
  else {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

/** One live connection to a server. */
interface Connection {
  client: Client;
  pid: number | null;
  tools: McpTool[];
  /** Resolves with a reason when the connection ends, for any cause. */
  closed: Promise<string>;
  close(): Promise<void>;
}

async function listAll(client: Client, timeout: number): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, { timeout });
    for (const tool of page.tools) {
      tools.push({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema as Record<string, unknown>,
        annotations: tool.annotations as Record<string, unknown> | undefined,
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function newClient(): Client {
  return new Client({ name: "tacet", version }, { capabilities: {} });
}

/** Runs `stop` when the signal fires, or at once if it already has. */
function onAbort(signal: AbortSignal, stop: () => void): void {
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
}

/** Streamable HTTP first, then the older SSE transport when the server answers 400, 404 or 405 to it. */
async function connectRemote(launch: Extract<McpLaunch, { kind: "remote" }>, timeout: number, onChanged: () => void, signal: AbortSignal): Promise<{ client: Client; closed: Promise<string> }> {
  const url = new URL(launch.url);
  const requestInit = { headers: launch.headers };
  const attach = (client: Client) => {
    client.setNotificationHandler(ToolListChangedNotificationSchema, onChanged);
    onAbort(signal, () => void client.close().catch(() => {}));
    return new Promise<string>((resolve) => {
      client.onclose = () => resolve("connection closed");
    });
  };
  const first = newClient();
  const firstClosed = attach(first);
  try {
    await first.connect(new StreamableHTTPClientTransport(url, { requestInit }), { timeout });
    return { client: first, closed: firstClosed };
  } catch (error) {
    await first.close().catch(() => {});
    const code = error instanceof StreamableHTTPError ? error.code : undefined;
    if (!(code === 400 || code === 404 || code === 405)) throw error;
  }
  const second = newClient();
  const secondClosed = attach(second);
  try {
    await second.connect(new SSEClientTransport(url, { requestInit }), { timeout });
  } catch (error) {
    await second.close().catch(() => {});
    throw error;
  }
  return { client: second, closed: secondClosed };
}

async function openConnection(launch: McpLaunch, cwd: string, startTimeoutMs: number, onChanged: (connection: Connection) => void, signal: AbortSignal): Promise<Connection> {
  let connection: Connection | undefined;
  const changed = () => connection && onChanged(connection);
  let client: Client;
  let closed: Promise<string>;
  let pid: number | null = null;
  let stderr = "";
  let transport: StdioClientTransport | undefined;

  if (launch.kind === "stdio") {
    client = newClient();
    client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
    transport = new StdioClientTransport({ command: launch.command, args: launch.args, env: launch.env, cwd, stderr: "pipe" });
    // Unread, the pipe fills and the server stalls; the tail also says why it died.
    transport.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2000);
    });
    closed = new Promise<string>((resolve) => {
      client.onclose = () => {
        const last = stderr.trim().split(/\r?\n/).pop()?.trim();
        resolve(last ? `connection closed (${last.slice(0, 200)})` : "connection closed");
      };
    });
    const stdio = transport;
    onAbort(signal, () => {
      void client.close().catch(() => {});
      killTree(stdio.pid);
    });
    try {
      await client.connect(transport, { timeout: startTimeoutMs });
    } catch (error) {
      pid = transport.pid;
      await client.close().catch(() => {});
      killTree(pid);
      const last = stderr.trim().split(/\r?\n/).pop()?.trim();
      if (last && error instanceof McpError && error.code === ErrorCode.ConnectionClosed) throw new Error(`${error.message}: ${last.slice(0, 200)}`);
      throw error;
    }
    pid = transport.pid;
  } else {
    ({ client, closed } = await connectRemote(launch, startTimeoutMs, changed, signal));
  }

  try {
    const tools = await listAll(client, startTimeoutMs);
    connection = {
      client,
      pid,
      tools,
      closed,
      async close() {
        await client.close().catch(() => {});
        killTree(pid);
      },
    };
    return connection;
  } catch (error) {
    await client.close().catch(() => {});
    killTree(pid);
    throw error;
  }
}

/** The reason to show for a failure to connect, with anything that was expanded hidden again. */
function describeFailure(error: unknown, scrub: (text: string) => string, startTimeoutMs: number): string {
  if (error instanceof UnauthorizedError || (error instanceof StreamableHTTPError && (error.code === 401 || error.code === 403))) {
    return "needs a sign-in Tacet cannot do yet (the server refused the credentials; check the token in headers)";
  }
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) return `did not answer within ${Math.round(startTimeoutMs / 1000)} seconds`;
  const message = error instanceof Error ? error.message : String(error);
  return scrub(message).replace(/\s+/g, " ").slice(0, 300);
}

/** Calls beyond `limit` wait in arrival order; one that waits longer than `waitMs` fails. */
class Gate {
  private running = 0;
  private readonly waiting: Array<{ grant: () => void }> = [];
  constructor(private readonly limit: number | undefined, private readonly waitMs: number, private readonly name: string) {}

  async acquire(): Promise<() => void> {
    if (this.limit === undefined) return () => {};
    if (this.running < this.limit) {
      this.running += 1;
      return this.releaser();
    }
    return new Promise((resolve, reject) => {
      const entry = {
        grant: () => {
          clearTimeout(timer);
          this.running += 1;
          resolve(this.releaser());
        },
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        reject(new Error(`${this.name} is busy`));
      }, this.waitMs);
      timer.unref();
      this.waiting.push(entry);
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running -= 1;
      this.waiting.shift()?.grant();
    };
  }
}

export interface UpstreamOptions {
  cwd: string;
  tuning?: Partial<McpTuning>;
  timeoutSeconds?: number;
  concurrency?: number;
  /** Hides what was expanded from `${env:…}` in text that might quote it. */
  scrub?: (text: string) => string;
  onStatus?: (status: McpStatus, reason?: string) => void;
}

/** One server: connects in the background, comes back after a failure, and carries calls. */
export class UpstreamServer {
  private state: { status: McpStatus; reason?: string } = { status: "starting" };
  private connection?: Connection;
  private cached: McpTool[] = [];
  private closed = false;
  private started = false;
  private wake?: () => void;
  private readonly waiters = new Set<(ready: boolean) => void>();
  private readonly gate: Gate;
  private readonly tuning: McpTuning;
  private readonly scrub: (text: string) => string;
  private loop?: Promise<void>;
  private readonly abort = new AbortController();

  constructor(readonly name: string, private readonly launch: McpLaunch, private readonly options: UpstreamOptions) {
    this.tuning = { ...DEFAULT_TUNING, ...options.tuning };
    this.scrub = options.scrub ?? ((text) => text);
    this.gate = new Gate(options.concurrency, this.tuning.queueLimitMs, name);
  }

  get status(): McpStatus {
    return this.state.status;
  }
  get reason(): string | undefined {
    return this.state.reason;
  }
  /** The tools as last listed. Empty while the server is down. */
  get tools(): McpTool[] {
    return this.state.status === "ready" ? [...this.cached] : [];
  }

  /** Begins connecting in the background. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.loop = this.run();
  }

  /** True as soon as the server is ready; false after `ms` or once it has been closed. */
  waitReady(ms: number): Promise<boolean> {
    if (this.state.status === "ready") return Promise.resolve(true);
    if (this.closed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (ready: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve(ready);
      };
      const timer = setTimeout(() => done(false), ms);
      timer.unref();
      this.waiters.add(done);
    });
  }

  async call(tool: string, args: Record<string, unknown>): Promise<CallToolResult> {
    this.assertUp();
    const release = await this.gate.acquire();
    try {
      // The queue may have been long: the server may have gone down meanwhile.
      this.assertUp();
      const seconds = this.options.timeoutSeconds ?? DEFAULT_CALL_TIMEOUT_SECONDS;
      try {
        const result = await this.connection!.client.callTool({ name: tool, arguments: args }, undefined, { timeout: seconds * 1000 });
        return capText(result as CallToolResult);
      } catch (error) {
        throw this.explain(error, tool, seconds);
      }
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.abort.abort();
    this.wake?.();
    for (const done of [...this.waiters]) done(false);
    await this.connection?.close();
    this.connection = undefined;
    await this.loop;
  }

  private assertUp(): void {
    if (this.state.status !== "ready" || !this.connection) {
      throw new Error(`${this.name} is not available: ${this.state.reason ?? (this.state.status === "starting" ? "it is still starting" : this.state.status)}`);
    }
  }

  private explain(error: unknown, tool: string, seconds: number): Error {
    if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) return new Error(`${this.name} › ${tool} did not answer within ${seconds} seconds`);
    if (error instanceof McpError && error.code === ErrorCode.ConnectionClosed) return new Error(`${this.name} disconnected during the call to ${tool}`);
    return new Error(`${this.name} › ${tool}: ${this.scrub(error instanceof Error ? error.message : String(error))}`);
  }

  private set(status: McpStatus, reason?: string): void {
    if (this.state.status === status && this.state.reason === reason) return;
    this.state = { status, reason };
    if (!this.closed) this.options.onStatus?.(status, reason);
    if (status === "ready") for (const done of [...this.waiters]) done(true);
  }

  private async refresh(connection: Connection): Promise<void> {
    try {
      const tools = await listAll(connection.client, this.tuning.startTimeoutMs);
      if (this.connection === connection) this.cached = tools;
    } catch {
      // The old list stays; the next change tries again.
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      timer.unref();
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = done;
    });
  }

  private async run(): Promise<void> {
    for (let attempt = 0; !this.closed; attempt += 1) {
      this.set("starting");
      let readyAt = 0;
      let reason: string;
      try {
        const connection = await openConnection(this.launch, this.options.cwd, this.tuning.startTimeoutMs, (c) => void this.refresh(c), this.abort.signal);
        if (this.closed) {
          await connection.close();
          return;
        }
        this.connection = connection;
        this.cached = connection.tools;
        readyAt = Date.now();
        this.set("ready");
        reason = await connection.closed;
        await connection.close();
        this.connection = undefined;
        this.cached = [];
      } catch (error) {
        reason = describeFailure(error, this.scrub, this.tuning.startTimeoutMs);
      }
      if (this.closed) return;
      this.set("unavailable", this.scrub(reason));
      // A connection that held for a while was working: the next failure starts the delays again.
      if (readyAt && Date.now() - readyAt >= this.tuning.stableMs) attempt = -1;
      await this.pause(this.tuning.backoffMs[Math.min(Math.max(attempt, 0), this.tuning.backoffMs.length - 1)] ?? 300_000);
    }
  }
}

/** One attempt, then close. For `tacet mcp test` and `tacet doctor`. */
export async function probeUpstream(launch: McpLaunch, cwd: string, scrub: (text: string) => string, tuning: Partial<McpTuning> = {}): Promise<{ ok: true; tools: McpTool[] } | { ok: false; reason: string }> {
  const timeout = tuning.startTimeoutMs ?? DEFAULT_TUNING.startTimeoutMs;
  try {
    const connection = await openConnection(launch, cwd, timeout, () => {}, new AbortController().signal);
    await connection.close();
    return { ok: true, tools: connection.tools };
  } catch (error) {
    return { ok: false, reason: describeFailure(error, scrub, timeout) };
  }
}

// ---- the hub the gateway holds ----------------------------------------------

export interface McpHubOptions {
  projectRoot: string;
  /** The `mcp` object of the project's config, unvalidated. */
  project?: unknown;
  /** Left out: no user file is read. */
  userFile?: string;
  /** Left out: nothing counts as approved and approvals are not recorded. */
  approvalsFile?: string;
  tuning?: Partial<McpTuning>;
  /** Where `${env:NAME}` values come from. Left out: the process environment. */
  secrets?: SecretsProvider;
  /** The deployer's servers, always approved, and which other declarations may run. Left out: none, and all may. */
  company?: { entries: Record<string, unknown>; sources: McpSources };
  /** Called on every change of any server's status, and once for each server when it is first known. */
  onStatus?: (server: string, status: McpStatus, reason?: string) => void;
}

interface Slot {
  declaration: McpDeclaration;
  approved: boolean;
  upstream?: UpstreamServer;
  /** A reason found before connecting, such as a missing variable. Nothing is retried for it. */
  fixed?: string;
  announced?: string;
}

export class McpHub {
  /** The declaration that runs under each name. */
  readonly slots = new Map<string, Slot>();
  /** Declarations that may not run: a company server's name taken, or a source the deployment does not allow. Listed, never started. */
  blocked: McpDeclaration[] = [];
  /** Problems with a whole file, such as unreadable JSON. */
  fileProblems: string[] = [];
  private readonly approvals?: McpApprovals;
  private closed = false;

  constructor(private readonly options: McpHubOptions) {
    // Without a file nothing is approved: a hub never reaches for the real home directory on its own.
    this.approvals = options.approvalsFile ? new McpApprovals(options.approvalsFile) : undefined;
  }

  /** Reads the project's servers, the user file's when one is given, and the company's when given. Nothing is started. */
  load(): void {
    const { declarations, fileProblems } = loadMcpDeclarations(this.options.project, this.options.userFile ?? "", this.options.company);
    this.fileProblems = fileProblems;
    this.slots.clear();
    this.blocked = [];
    for (const declaration of declarations) {
      if (declaration.blocked) {
        this.blocked.push(declaration);
        continue;
      }
      const config = declaration.config;
      const approved =
        declaration.source !== "project" || (config !== undefined && (this.approvals?.isApproved(this.options.projectRoot, declaration.name, approvalHash(config)) ?? false));
      this.slots.set(declaration.name, { declaration, approved });
    }
  }

  /** Announces every server's first status and starts each one that may run now. */
  start(): void {
    for (const slot of this.slots.values()) {
      if (this.startable(slot)) this.begin(slot);
      this.report(slot);
    }
  }

  /** Project servers waiting for the human's word. */
  pendingApprovals(): Array<{ name: string; title: string; body: string }> {
    return [...this.slots.values()].filter((slot) => this.statusOf(slot).status === "needs_approval").map((slot) => ({ name: slot.declaration.name, ...describeForApproval(slot.declaration) }));
  }

  /** Records the approval of a project server as it is declared now, and starts it. */
  approve(name: string): boolean {
    const slot = this.slots.get(name);
    if (!slot || slot.approved || !slot.declaration.config) return false;
    // Without an approvals file the approval holds for this run only.
    this.approvals?.approve(this.options.projectRoot, name, approvalHash(slot.declaration.config));
    slot.approved = true;
    if (this.startable(slot)) this.begin(slot);
    this.report(slot);
    return true;
  }

  /** Every declaration that runs or may run, then the blocked ones; a name can therefore appear more than once. */
  list(): McpServerInfo[] {
    const info = (declaration: McpDeclaration, status: McpStatus, reason: string | undefined, toolCount: number): McpServerInfo => {
      const config = declaration.config;
      return {
        name: declaration.name,
        description: declaration.description,
        runs: config?.runs ?? "gateway",
        source: declaration.source,
        status,
        ...(reason !== undefined ? { reason } : {}),
        ...(config?.attach !== undefined ? { attach: config.attach } : {}),
        roles: config?.roles ?? ["worker"],
        toolCount,
        ...(config?.personalSecrets !== undefined ? { personalSecrets: [...config.personalSecrets] } : {}),
      };
    };
    return [
      ...[...this.slots.values()].map((slot) => {
        const { status, reason } = this.statusOf(slot);
        return info(slot.declaration, status, reason, status === "ready" ? slot.upstream!.tools.length : 0);
      }),
      ...this.blocked.map((declaration) => info(declaration, "unavailable", BLOCKED_REASONS[declaration.blocked!], 0)),
    ];
  }

  /** The declared settings of a valid entry: permissions, limits. Never expanded. */
  config(name: string): McpServerConfig | undefined {
    return this.slots.get(name)?.declaration.config;
  }

  /** The cached tools of a server that is ready; undefined when it is not. */
  tools(name: string): McpTool[] | undefined {
    const upstream = this.slots.get(name)?.upstream;
    return upstream?.status === "ready" ? upstream.tools : undefined;
  }

  /** Waits up to `ms` for a server to be ready. False at once for one that cannot become ready by itself. */
  async waitReady(name: string, ms: number): Promise<boolean> {
    const slot = this.slots.get(name);
    if (!slot?.upstream) return false;
    return slot.upstream.waitReady(ms);
  }

  /** Throws with a plain message when the server is unknown or down; the tool's own errors come back in the result. */
  async call(name: string, tool: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const slot = this.slots.get(name);
    if (!slot) throw new Error(`there is no MCP server named "${name}"`);
    if (!slot.upstream) throw new Error(`${name} is not available: ${this.statusOf(slot).reason ?? this.statusOf(slot).status}`);
    return slot.upstream.call(tool, args);
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.slots.values()].map((slot) => slot.upstream?.close()));
  }

  private startable(slot: Slot): boolean {
    const config = slot.declaration.config;
    return config !== undefined && config.enabled !== false && (config.runs ?? "gateway") === "gateway" && slot.approved && !slot.upstream && slot.fixed === undefined;
  }

  /** The values an entry names, asked of the provider one by one; a name it does not have is left out. */
  private secretsFor(config: McpServerConfig): NodeJS.ProcessEnv {
    const secrets = this.options.secrets ?? new EnvSecrets();
    const values: NodeJS.ProcessEnv = {};
    for (const name of envReferences(config)) {
      const value = secrets.get(name);
      if (value !== undefined) values[name] = value;
    }
    return values;
  }

  private begin(slot: Slot): void {
    const config = slot.declaration.config!;
    const expanded = expandLaunch(config, this.secretsFor(config));
    if (!expanded.ok) {
      slot.fixed = expanded.reason;
      return;
    }
    slot.upstream = new UpstreamServer(slot.declaration.name, expanded.launch, {
      cwd: this.options.projectRoot,
      tuning: this.options.tuning,
      timeoutSeconds: config.timeoutSeconds,
      concurrency: config.concurrency,
      scrub: expanded.scrub,
      onStatus: () => this.report(slot),
    });
    slot.upstream.start();
  }

  private statusOf(slot: Slot): { status: McpStatus; reason?: string } {
    const { declaration } = slot;
    const config = declaration.config;
    if (!config) return { status: "unavailable", reason: declaration.problem!.startsWith(`${declaration.name}: `) ? declaration.problem!.slice(declaration.name.length + 2) : declaration.problem! };
    if (config.enabled === false) return { status: "disabled" };
    if ((config.runs ?? "gateway") === "agent") return { status: "unavailable", reason: "agent placement is not built yet" };
    if (!slot.approved) return { status: "needs_approval" };
    if (slot.fixed !== undefined) return { status: "unavailable", reason: slot.fixed };
    if (slot.upstream) return { status: slot.upstream.status, ...(slot.upstream.reason !== undefined ? { reason: slot.upstream.reason } : {}) };
    return { status: "starting" };
  }

  private report(slot: Slot): void {
    if (this.closed) return;
    const { status, reason } = this.statusOf(slot);
    const key = `${status}|${reason ?? ""}`;
    if (slot.announced === key) return;
    slot.announced = key;
    this.options.onStatus?.(slot.declaration.name, status, reason);
  }
}
