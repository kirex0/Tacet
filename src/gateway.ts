import { randomBytes, randomUUID } from "node:crypto";
import type { AgentAdapter, AgentSession, McpServerSpec } from "./adapters/adapter.js";
import { composeTurn, followUp, workerBrief, type Inbound } from "./conductor/briefs.js";
import { nodeScript } from "./config.js";
import type {
  AgentProfile,
  ConductorState,
  GatewayEvent,
  GatewayEventBody,
  WorkerInfo,
  WorkerReport,
  WorkerUpdate,
} from "./core/types.js";
import { prepareWorkspace } from "./git/worktree.js";
import { decidePermission, type TrustMode } from "./policy/trust.js";
import type { AuthProvider } from "./providers/auth.js";
import type { RunnerProvider } from "./providers/runner.js";
import type { StorageProvider } from "./providers/storage.js";
import { startToolServer, type ToolServer } from "./server/http.js";

export interface GatewayOptions {
  auth: AuthProvider;
  storage: StorageProvider;
  runner: RunnerProvider;
  adapter: AgentAdapter;
  profiles: AgentProfile[];
  /** The project the conductor and its workers operate on. */
  projectRoot: string;
  trustMode?: TrustMode;
  /** Profile the conductor runs on. Without one there is no chat, only direct worker control. */
  conductorProfile?: string;
  /** Profile used when the conductor starts a worker without naming one. */
  defaultWorkerProfile?: string;
  maxWorkers?: number;
}

export interface StartWorkerRequest {
  taskId: string;
  brief: string;
  profile?: string;
  /** Run here instead of in a new worktree. */
  cwd?: string;
  /** Send the brief exactly as given, without the worker contract. */
  rawBrief?: boolean;
}

type Caller = { role: "conductor" } | { role: "worker"; workerId: string };

interface LiveWorker {
  info: WorkerInfo;
  session?: AgentSession;
  queue: string[];
  pumping: boolean;
  /** Everything the worker has said, bounded. */
  transcript: string;
  turnText: string;
  reportedThisTurn: boolean;
  tools: Map<string, { title: string; status?: string }>;
}

const TRANSCRIPT_LIMIT = 20_000;
const asString = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`"${name}" must be a non-empty string`);
  return value;
};

/** Owns every agent session. Front ends only send commands here and render the event stream. */
export class Gateway {
  private readonly live = new Map<string, LiveWorker>();
  private readonly listeners = new Set<(event: GatewayEvent) => void>();
  private readonly tokens = new Map<string, Caller>();
  private readonly trustMode: TrustMode;
  private toolServer?: ToolServer;
  /** Serialises event writes so sequence numbers match arrival order. */
  private eventChain: Promise<unknown> = Promise.resolve();

  private readonly conductor = {
    session: undefined as AgentSession | undefined,
    queue: [] as Inbound[],
    busy: false,
    first: true,
    text: "",
    state: "off" as ConductorState,
  };

  constructor(private readonly options: GatewayOptions) {
    this.trustMode = options.trustMode ?? "standard";
    if (options.conductorProfile) {
      this.profile(options.conductorProfile);
      this.conductor.state = "idle";
    }
  }

  /** Starts the loopback tool endpoint that injected MCP servers call back into. */
  async listen(): Promise<void> {
    this.toolServer ??= await startToolServer((token, tool, args) => {
      const caller = this.tokens.get(token);
      if (!caller) throw new Error("unknown token");
      return this.handleTool(caller, tool, args);
    });
  }

  /** Subscribes to events. Pass the last sequence number seen to replay what was missed first. */
  async subscribe(listener: (event: GatewayEvent) => void, afterSeq?: number): Promise<() => void> {
    if (afterSeq !== undefined) {
      await this.eventChain;
      for (const event of await this.options.storage.listEvents(afterSeq)) listener(event);
    }
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  get conductorState(): ConductorState {
    return this.conductor.state;
  }

  /** True when nothing is in flight: no turn running, nothing queued. */
  isQuiet(): boolean {
    if (this.conductor.busy || this.conductor.queue.length > 0) return false;
    return [...this.live.values()].every(
      (w) => w.queue.length === 0 && w.info.state !== "starting" && w.info.state !== "running",
    );
  }

  // ---- human chat ---------------------------------------------------------

  /** A message from the human to the conductor. Returns at once; replies arrive as events. */
  chat(text: string): void {
    if (!this.options.conductorProfile) throw new Error("this gateway was started without a conductor");
    this.emit({ type: "chat.message", from: "human", text });
    this.toConductor({ from: "human", text });
  }

  // ---- workers ------------------------------------------------------------

  /** Starts a worker and returns at once. Progress arrives as events. */
  async startWorker(request: StartWorkerRequest): Promise<WorkerInfo> {
    const profile = this.profile(request.profile ?? this.options.defaultWorkerProfile ?? "");
    const max = this.options.maxWorkers ?? 8;
    const open = [...this.live.values()].filter((w) => w.info.state !== "failed" && w.info.state !== "stopped");
    if (open.length >= max) {
      throw new Error(`worker limit reached (${max} open); stop a finished worker before starting another`);
    }

    const id = randomUUID().slice(0, 8);
    const workspace = request.cwd
      ? { cwd: request.cwd, isolated: false, branch: undefined, note: undefined }
      : await prepareWorkspace(this.options.projectRoot, request.taskId, id);

    const info: WorkerInfo = {
      id,
      taskId: request.taskId,
      profile: profile.name,
      agent: profile.agent,
      cwd: workspace.cwd,
      branch: workspace.branch,
      isolated: workspace.isolated,
      state: "starting",
      turns: 0,
      startedAt: new Date().toISOString(),
    };
    await this.options.storage.saveWorker(info);

    const worker: LiveWorker = {
      info,
      queue: [request.rawBrief ? request.brief : workerBrief(request.taskId, request.brief)],
      pumping: false,
      transcript: "",
      turnText: "",
      reportedThisTurn: false,
      tools: new Map(),
    };
    this.live.set(id, worker);
    if (workspace.note) {
      this.emit({ type: "worker.log", workerId: id, line: `tacet: no separate worktree (${workspace.note}); working in ${workspace.cwd}` });
    }
    void this.openWorker(worker, profile);
    return { ...info };
  }

  /** Delivers a message to a worker as its next turn. */
  async sendToWorker(workerId: string, message: string): Promise<void> {
    const worker = this.worker(workerId);
    if (worker.info.state === "failed" || worker.info.state === "stopped") {
      throw new Error(`worker ${workerId} is ${worker.info.state} and cannot take messages`);
    }
    worker.queue.push(followUp(message));
    void this.pumpWorker(worker);
  }

  /** A worker's state, latest report and recent output. */
  readWorker(workerId: string): { worker: WorkerInfo; recentOutput: string; recentTools: string[] } {
    const worker = this.worker(workerId);
    return {
      worker: { ...worker.info },
      recentOutput: worker.transcript.slice(-2000),
      recentTools: [...worker.tools.values()].slice(-10).map((t) => `${t.title} [${t.status ?? "?"}]`),
    };
  }

  /** Stops a worker's current turn and closes its session. */
  async stopWorker(workerId: string): Promise<void> {
    const worker = this.worker(workerId);
    if (worker.info.state === "failed" || worker.info.state === "stopped") return;
    worker.info.state = "stopped";
    worker.queue.length = 0;
    await worker.session?.cancel().catch(() => {});
    await this.closeWorker(worker);
  }

  async listWorkers(): Promise<WorkerInfo[]> {
    return [...this.live.values()].map((w) => ({ ...w.info }));
  }

  /** Closes every session and the tool endpoint. */
  async shutdown(): Promise<void> {
    await Promise.all([...this.live.keys()].map((id) => this.stopWorker(id).catch(() => {})));
    await this.conductor.session?.close().catch(() => {});
    this.conductor.session = undefined;
    await this.toolServer?.close();
    this.toolServer = undefined;
    await this.eventChain;
  }

  // ---- tool calls from the injected MCP servers ---------------------------

  /** Issues a token that identifies one caller to the tool endpoint. */
  issueToken(caller: Caller): string {
    const token = randomBytes(24).toString("hex");
    this.tokens.set(token, caller);
    return token;
  }

  async handleTool(caller: Caller, tool: string, args: Record<string, unknown>): Promise<unknown> {
    if (caller.role === "worker") {
      if (tool !== "report") throw new Error(`workers cannot call "${tool}"`);
      const worker = this.worker(caller.workerId);
      const status = args.status === "progress" || args.status === "blocked" ? args.status : "done";
      this.recordReport(worker, {
        status,
        summary: asString(args.summary, "summary"),
        structured: true,
        at: new Date().toISOString(),
      });
      return { received: true };
    }

    switch (tool) {
      case "worker_start": {
        const worker = await this.startWorker({
          taskId: asString(args.task, "task"),
          brief: asString(args.brief, "brief"),
          profile: typeof args.profile === "string" && args.profile ? args.profile : undefined,
        });
        return { worker_id: worker.id, state: worker.state, agent: worker.agent, branch: worker.branch ?? null };
      }
      case "worker_send":
        await this.sendToWorker(asString(args.worker_id, "worker_id"), asString(args.message, "message"));
        return { delivered: true };
      case "worker_read":
        return this.readWorker(asString(args.worker_id, "worker_id"));
      case "worker_stop":
        await this.stopWorker(asString(args.worker_id, "worker_id"));
        return { stopped: true };
      case "worker_list":
        return {
          profiles: this.options.profiles.map((p) => p.name),
          workers: (await this.listWorkers()).map((w) => ({
            worker_id: w.id,
            task: w.taskId,
            agent: w.agent,
            state: w.state,
            turns: w.turns,
            branch: w.branch ?? null,
            error: w.error ?? null,
            latest_report: w.lastReport ? `${w.lastReport.status}: ${w.lastReport.summary}` : null,
          })),
        };
      default:
        throw new Error(`unknown tool "${tool}"`);
    }
  }

  // ---- internals ----------------------------------------------------------

  private profile(name: string): AgentProfile {
    const profile = this.options.profiles.find((p) => p.name === name);
    if (!profile) {
      const known = this.options.profiles.map((p) => p.name).join(", ");
      throw new Error(`unknown agent profile "${name}" (known: ${known})`);
    }
    return profile;
  }

  private worker(workerId: string): LiveWorker {
    const worker = this.live.get(workerId);
    if (!worker) throw new Error(`no worker with id "${workerId}"`);
    return worker;
  }

  private emit(body: GatewayEventBody): void {
    this.eventChain = this.eventChain
      .then(() => this.options.storage.appendEvent(body))
      .then((event) => {
        for (const listener of this.listeners) listener(event);
      })
      .catch((error) => console.error("tacet: failed to record event", error));
  }

  private mcpServer(caller: Caller): McpServerSpec[] {
    if (!this.toolServer) return [];
    return [
      {
        name: caller.role === "conductor" ? "tacet-conductor" : "tacet-worker",
        ...nodeScript("src/mcp/server.ts"),
        env: { TACET_URL: this.toolServer.url, TACET_TOKEN: this.issueToken(caller), TACET_ROLE: caller.role },
      },
    ];
  }

  private onWorkerUpdate(worker: LiveWorker, update: WorkerUpdate): void {
    if (update.kind === "text") {
      worker.turnText += update.text;
      worker.transcript = (worker.transcript + update.text).slice(-TRANSCRIPT_LIMIT);
    } else if (update.kind === "tool") {
      const known = worker.tools.get(update.toolCallId);
      worker.tools.set(update.toolCallId, {
        title: update.title ?? known?.title ?? update.toolCallId.slice(0, 8),
        status: update.status ?? known?.status,
      });
    }
    this.emit({ type: "worker.update", workerId: worker.info.id, update });
  }

  private async openWorker(worker: LiveWorker, profile: AgentProfile): Promise<void> {
    const { info } = worker;
    try {
      const session = await this.options.adapter.start({
        profile,
        cwd: info.cwd,
        runner: this.options.runner,
        mcpServers: this.mcpServer({ role: "worker", workerId: info.id }),
        hooks: {
          onUpdate: (update) => this.onWorkerUpdate(worker, update),
          onLog: (line) => this.emit({ type: "worker.log", workerId: info.id, line }),
          onPermission: async (request) => {
            const decision = decidePermission(this.trustMode, request);
            this.emit({ type: "worker.permission", workerId: info.id, request, decision });
            return decision;
          },
        },
      });
      if (info.state === "stopped") {
        await session.close().catch(() => {});
        return;
      }
      worker.session = session;
      info.sessionId = session.sessionId;
      await this.options.storage.saveWorker(info);
      this.emit({ type: "worker.started", worker: { ...info } });
      await this.pumpWorker(worker);
    } catch (error) {
      await this.failWorker(worker, error);
    }
  }

  /** Runs queued messages one turn at a time. Safe to call repeatedly. */
  private async pumpWorker(worker: LiveWorker): Promise<void> {
    const { info } = worker;
    const session = worker.session;
    if (!session || worker.pumping) return;
    worker.pumping = true;
    try {
      // A process that dies mid-turn would otherwise leave the prompt pending forever.
      const died = session.exited.then(({ code, error }) => {
        throw error ?? new Error(`agent process exited with code ${code} before finishing its turn`);
      });
      died.catch(() => {});

      while (worker.queue.length > 0 && (info.state === "starting" || info.state === "idle")) {
        const message = worker.queue.shift()!;
        info.state = "running";
        info.turns += 1;
        worker.turnText = "";
        worker.reportedThisTurn = false;
        await this.options.storage.saveWorker(info);

        const { stopReason } = await Promise.race([session.prompt(message), died]);
        if ((info.state as string) === "stopped") return;
        info.stopReason = stopReason;

        if (!worker.reportedThisTurn) {
          const said = worker.turnText.trim();
          this.recordReport(worker, {
            status: stopReason === "end_turn" ? "done" : "blocked",
            summary: said ? said.slice(-1500) : `The turn ended with stop reason "${stopReason}" and no output.`,
            structured: false,
            at: new Date().toISOString(),
          });
        }
        info.state = "idle";
        await this.options.storage.saveWorker(info);
        this.emit({ type: "worker.turn_ended", worker: { ...info } });
      }
    } catch (error) {
      if (info.state !== "stopped") await this.failWorker(worker, error);
    } finally {
      worker.pumping = false;
    }
  }

  private recordReport(worker: LiveWorker, report: WorkerReport): void {
    worker.info.lastReport = report;
    this.emit({ type: "worker.report", workerId: worker.info.id, report });
    // Progress notes are kept for worker_read but do not wake the conductor.
    if (report.status === "progress") return;
    worker.reportedThisTurn = true;
    this.toConductor({ from: "worker", worker: { ...worker.info }, report });
  }

  private async failWorker(worker: LiveWorker, error: unknown): Promise<void> {
    const { info } = worker;
    info.state = "failed";
    info.error = error instanceof Error ? error.message : String(error);
    // If the process is gone, say so: "connection closed" alone hides the cause.
    const exit = await Promise.race([
      worker.session?.exited,
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 500)),
    ]);
    if (exit && exit.code !== null && exit.code !== 0) {
      info.error = `agent process exited with code ${exit.code} mid-turn`;
    } else if (/authentication required/i.test(info.error)) {
      info.error = `${info.agent} is not logged in; log in to the agent, then retry`;
    }
    await this.closeWorker(worker);
    this.toConductor({
      from: "worker",
      worker: { ...info },
      report: { status: "blocked", summary: `The worker failed: ${info.error}`, structured: false, at: new Date().toISOString() },
    });
  }

  private async closeWorker(worker: LiveWorker): Promise<void> {
    await worker.session?.close().catch(() => {});
    worker.session = undefined;
    worker.info.endedAt = new Date().toISOString();
    await this.options.storage.saveWorker(worker.info);
    this.emit({ type: "worker.ended", worker: { ...worker.info } });
  }

  // ---- conductor ----------------------------------------------------------

  private toConductor(item: Inbound): void {
    if (!this.options.conductorProfile) return;
    this.conductor.queue.push(item);
    void this.pumpConductor();
  }

  private setConductorState(state: ConductorState, error?: string): void {
    this.conductor.state = state;
    this.emit({ type: "conductor.state", state, error });
  }

  private async openConductor(): Promise<AgentSession> {
    this.setConductorState("starting");
    const session = await this.options.adapter.start({
      profile: this.profile(this.options.conductorProfile!),
      cwd: this.options.projectRoot,
      runner: this.options.runner,
      mcpServers: this.mcpServer({ role: "conductor" }),
      hooks: {
        onUpdate: (update) => {
          if (update.kind === "text") {
            this.conductor.text += update.text;
            this.emit({ type: "chat.delta", text: update.text });
          } else if (update.kind === "tool" && update.title) {
            // Text before and after a tool call are separate thoughts; keep them on separate lines.
            if (this.conductor.text && !this.conductor.text.endsWith("\n")) {
              this.conductor.text += "\n";
              this.emit({ type: "chat.delta", text: "\n" });
            }
            this.emit({ type: "conductor.tool", title: update.title, status: update.status });
          }
        },
        onLog: () => {},
        // The conductor must be able to call its own tools, so "ask" is treated as "standard" for it.
        onPermission: async (request) =>
          decidePermission(this.trustMode === "ask" ? "standard" : this.trustMode, request),
      },
    });
    this.conductor.session = session;
    this.conductor.first = true;
    return session;
  }

  /** Delivers everything queued for the conductor, one batched turn at a time. */
  private async pumpConductor(): Promise<void> {
    const conductor = this.conductor;
    if (conductor.busy) return;
    conductor.busy = true;
    try {
      while (conductor.queue.length > 0) {
        const session = conductor.session ?? (await this.openConductor());
        const died = session.exited.then(({ code, error }) => {
          throw error ?? new Error(`conductor process exited with code ${code}`);
        });
        died.catch(() => {});

        // Reports that arrived together are delivered together: one turn, not one per report.
        const items = conductor.queue.splice(0);
        const prompt = composeTurn(items, conductor.first);
        conductor.first = false;
        conductor.text = "";
        this.setConductorState("thinking");
        const { stopReason } = await Promise.race([session.prompt(prompt), died]);
        const reply = conductor.text.trim() || `(the conductor ended its turn with stop reason "${stopReason}" and no reply)`;
        this.emit({ type: "chat.message", from: "conductor", text: reply });
      }
      this.setConductorState("idle");
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      if (/authentication required/i.test(message)) message = "the conductor's agent is not logged in";
      conductor.queue.length = 0;
      await conductor.session?.close().catch(() => {});
      conductor.session = undefined;
      this.setConductorState("failed", message);
      this.emit({ type: "chat.message", from: "conductor", text: `The conductor failed: ${message}. Send a message to restart it.` });
    } finally {
      conductor.busy = false;
    }
  }
}
