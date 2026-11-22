import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { AgentAdapter, AgentSession, McpServerSpec } from "./adapters/adapter.js";
import { detectAvailable } from "./agents/detect.js";
import { composeTurn, followUp, workerBrief, type Inbound } from "./conductor/briefs.js";
import { guiDir, nodeScript } from "./config.js";
import type {
  AgentProfile,
  Card,
  CardOption,
  ConductorState,
  GatewayEvent,
  GatewayEventBody,
  PermissionDecision,
  PermissionRequest,
  Rule,
  WorkerInfo,
  WorkerReport,
  WorkerUpdate,
} from "./core/types.js";
import { commitAll, mergeIntoIntegration } from "./git/merge.js";
import { prepareWorkspace, removeIfUntouched } from "./git/worktree.js";
import { defaultBlocklist, evaluatePermission, type TrustMode } from "./policy/trust.js";
import type { AuthProvider, Principal } from "./providers/auth.js";
import type { RunnerProvider } from "./providers/runner.js";
import type { StorageProvider } from "./providers/storage.js";
import { parseScope, RuleStore } from "./rules/store.js";
import { createApi } from "./server/api.js";
import { startToolServer, type ToolServer } from "./server/http.js";
import { describeTickets, detectTickets } from "./tickets.js";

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
  /** Profile for workers when neither the request nor a routing rule names one. Unset: detect, and ask if several. */
  defaultWorkerProfile?: string;
  /** Overrides detection of which profiles are usable on this machine. */
  availableProfiles?: string[];
  maxWorkers?: number;
  /** Question categories that always go to the human, never to the conductor. */
  alwaysHuman?: string[];
  /** How long a worker waits for an answer before it is told to carry on without one. */
  askTimeoutMs?: number;
  blocklist?: RegExp[];
  rulesFile?: string;
  /** Preferred port for the API and GUI. Default: any free port. */
  port?: number;
}

export interface StartWorkerRequest {
  taskId: string;
  brief: string;
  profile?: string;
  tags?: string[];
  phase?: string;
  /** Run here instead of in a new worktree. */
  cwd?: string;
  /** Send the brief exactly as given, without the worker contract. */
  rawBrief?: boolean;
}

type Caller = { role: "conductor" } | { role: "worker"; workerId: string };
type CardAnswer = { optionId?: string; text?: string };

interface LiveWorker {
  info: WorkerInfo;
  session?: AgentSession;
  queue: string[];
  pumping: boolean;
  /** Everything the worker has said, bounded. */
  transcript: string;
  turnText: string;
  /** The worker reported or asked this turn, so its last message is not needed as a fallback report. */
  handedOff: boolean;
  tools: Map<string, { title: string; status?: string }>;
}

interface Question {
  id: string;
  workerId: string;
  text: string;
  category: string;
  options: string[];
  recommendation?: string;
  open: boolean;
  cardId?: string;
  timer?: NodeJS.Timeout;
}

export const DEFAULT_ALWAYS_HUMAN = ["acceptance_criteria", "scope", "destructive", "spend_or_publish"];

const TRANSCRIPT_LIMIT = 20_000;
const now = () => new Date().toISOString();
const shortId = () => randomUUID().slice(0, 6);
const asString = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`"${name}" must be a non-empty string`);
  return value.trim();
};
const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()) : [];

/** Owns every agent session. Front ends only send commands here and render the event stream. */
export class Gateway {
  private readonly live = new Map<string, LiveWorker>();
  private readonly listeners = new Set<(event: GatewayEvent) => void>();
  private readonly tokens = new Map<string, Caller>();
  private readonly cards = new Map<string, Card>();
  private readonly cardHandlers = new Map<string, (answer: CardAnswer | undefined) => void | Promise<void>>();
  private readonly questions = new Map<string, Question>();
  private readonly contracts = new Map<string, string>();
  private readonly loginCodes = new Map<string, number>();
  /** Per task: the agent the human chose, or the open card and the starts waiting on it. */
  private readonly agentChoice = new Map<string, { profile?: string; cardId?: string; waiting: StartWorkerRequest[] }>();
  private readonly rules: RuleStore;
  private readonly trustMode: TrustMode;
  private readonly alwaysHuman: Set<string>;
  private available: string[] = [];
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
    this.alwaysHuman = new Set(options.alwaysHuman ?? DEFAULT_ALWAYS_HUMAN);
    this.rules = new RuleStore(options.rulesFile ?? join(options.projectRoot, ".tacet", "rules.json"));
    if (options.conductorProfile) {
      this.profile(options.conductorProfile);
      this.conductor.state = "idle";
    }
    if (options.defaultWorkerProfile) this.profile(options.defaultWorkerProfile);
  }

  /** Loads rules, detects usable agents and starts the loopback endpoint the injected MCP servers call. */
  async listen(): Promise<void> {
    await this.rules.load();
    this.available = this.options.availableProfiles ?? (await detectAvailable(this.options.profiles));
    this.toolServer ??= await startToolServer(
      (token, tool, args) => {
        const caller = this.tokens.get(token);
        if (!caller) throw new Error("unknown token");
        return this.handleTool(caller, tool, args);
      },
      { port: this.options.port, routes: createApi(this, guiDir) },
    );
  }

  /** Base URL of the API and GUI, once listening. */
  get url(): string {
    if (!this.toolServer) throw new Error("the gateway is not listening yet");
    return this.toolServer.url;
  }

  // ---- sign-in and state for front ends -----------------------------------

  authenticate(token: string | undefined): Promise<Principal | null> {
    return this.options.auth.authenticate({ token });
  }

  /** A link that signs a browser in once. It expires after five minutes. */
  loginLink(): string {
    if (!this.options.auth.sessionToken) throw new Error("this auth provider does not support sign-in links");
    const code = randomBytes(16).toString("hex");
    this.loginCodes.set(code, Date.now() + 5 * 60_000);
    return `${this.url}/auth/${code}`;
  }

  /** Trades a sign-in code for the session token. Each code works once. */
  redeemLoginCode(code: string): string | undefined {
    const expires = this.loginCodes.get(code);
    this.loginCodes.delete(code);
    if (!expires || expires < Date.now()) return undefined;
    return this.options.auth.sessionToken?.();
  }

  /** Settings and other state that does not arrive through the event stream. */
  async snapshot() {
    return {
      projectRoot: this.options.projectRoot,
      trustMode: this.trustMode,
      conductorProfile: this.options.conductorProfile ?? null,
      conductorState: this.conductor.state,
      defaultWorkerProfile: this.options.defaultWorkerProfile ?? null,
      maxWorkers: this.options.maxWorkers ?? 8,
      alwaysHuman: [...this.alwaysHuman],
      profiles: this.options.profiles.map((p) => ({ name: p.name, agent: p.agent, tags: p.tags ?? [], available: this.available.includes(p.name) })),
      rules: this.rules.list(),
    };
  }

  /** Stops the conductor's current turn. Queued messages are kept. */
  async interruptConductor(): Promise<void> {
    if (this.conductor.busy) await this.conductor.session?.cancel().catch(() => {});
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

  /** True when nothing is in flight: no turn running, nothing queued. Open cards do not count. */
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
    this.toConductor({ from: "human", text, notes: describeTickets(detectTickets(text)) });
  }

  // ---- cards --------------------------------------------------------------

  listCards(openOnly = true): Card[] {
    return [...this.cards.values()].filter((c) => !openOnly || c.status === "open").map((c) => ({ ...c }));
  }

  /** The human's answer to a card: one of its options, or their own words where the card allows it. */
  async answerCard(cardId: string, answer: CardAnswer): Promise<void> {
    const card = this.cards.get(cardId);
    if (!card) throw new Error(`no card with id "${cardId}"`);
    if (card.status !== "open") throw new Error(`card ${cardId} is already ${card.status}`);
    const text = answer.text?.trim();
    if (answer.optionId !== undefined) {
      if (!card.options.some((o) => o.id === answer.optionId)) throw new Error(`card ${cardId} has no option "${answer.optionId}"`);
    } else if (!text) {
      throw new Error("an answer needs an option or some text");
    } else if (!card.allowText) {
      throw new Error(`card ${cardId} must be answered with one of its options`);
    }
    card.status = "answered";
    card.answer = { optionId: answer.optionId, text };
    this.emit({ type: "card.resolved", card: { ...card } });
    const handler = this.cardHandlers.get(cardId);
    this.cardHandlers.delete(cardId);
    await handler?.(card.answer);
  }

  private raiseCard(
    spec: Pick<Card, "kind" | "title" | "body" | "options" | "allowText"> & Partial<Pick<Card, "recommendation" | "workerId" | "taskId">>,
    onResolved: (answer: CardAnswer | undefined) => void | Promise<void>,
  ): Card {
    const card: Card = { ...spec, id: shortId(), status: "open", createdAt: now() };
    this.cards.set(card.id, card);
    this.cardHandlers.set(card.id, onResolved);
    this.emit({ type: "card.raised", card: { ...card } });
    return card;
  }

  /** Closes cards nobody can act on any more, e.g. when their worker has gone. */
  private expireCards(match: (card: Card) => boolean): void {
    for (const card of this.cards.values()) {
      if (card.status !== "open" || !match(card)) continue;
      card.status = "expired";
      this.emit({ type: "card.resolved", card: { ...card } });
      const handler = this.cardHandlers.get(card.id);
      this.cardHandlers.delete(card.id);
      void handler?.(undefined);
    }
  }

  private answerLabel(card: Card, answer: CardAnswer): string {
    return answer.text ?? card.options.find((o) => o.id === answer.optionId)?.label ?? "";
  }

  // ---- rules --------------------------------------------------------------

  listRules(): Rule[] {
    return this.rules.list();
  }

  async removeRule(ruleId: string): Promise<boolean> {
    const removed = await this.rules.remove(ruleId);
    if (removed) this.emit({ type: "rule.changed", rules: this.rules.list() });
    return removed;
  }

  /** Adds a rule directly. The conductor cannot call this; its proposals go through a card. */
  async addRule(rule: Omit<Rule, "id" | "createdAt">): Promise<Rule> {
    const saved = await this.rules.add({ ...rule, scope: parseScope(rule.scope) });
    this.emit({ type: "rule.changed", rules: this.rules.list() });
    return saved;
  }

  private describeRule(rule: Pick<Rule, "text" | "scope" | "kind" | "agent" | "model">): string {
    const applies = rule.scope === "all" ? "every worker" : `workers matching ${rule.scope}`;
    if (rule.kind === "instruction") return `Tell ${applies}: "${rule.text}"`;
    const what = [rule.agent && `agent ${rule.agent}`, rule.model && `model ${rule.model}`].filter(Boolean).join(" and ");
    return `Use ${what} for ${applies} (${rule.text})`;
  }

  // ---- workers ------------------------------------------------------------

  /** Starts a worker and returns at once. Throws if the agent cannot be decided without asking the human. */
  async startWorker(request: StartWorkerRequest): Promise<WorkerInfo> {
    const outcome = await this.requestWorker(request);
    if ("card" in outcome) throw new Error("several agents are available; name a profile or answer the agent-choice card");
    return outcome.worker;
  }

  /** Starts a worker, or raises a card when the human must choose which agent runs it. */
  async requestWorker(request: StartWorkerRequest): Promise<{ worker: WorkerInfo } | { card: Card }> {
    const tags = request.tags ?? [];
    const routing = this.rules.matching({ tags, phase: request.phase }, "routing");
    const choice = this.agentChoice.get(request.taskId);
    const named =
      request.profile ??
      routing.find((r) => r.agent)?.agent ??
      choice?.profile ??
      this.options.defaultWorkerProfile ??
      (this.available.length === 1 ? this.available[0] : undefined);

    if (!named) {
      if (this.available.length === 0) {
        throw new Error("no usable agent was detected on this machine; install or log in to one, or name a profile");
      }
      return { card: this.askWhichAgent(request, tags) };
    }

    const profile = this.profile(named);
    const max = this.options.maxWorkers ?? 8;
    const open = [...this.live.values()].filter((w) => w.info.state !== "failed" && w.info.state !== "stopped");
    if (open.length >= max) {
      throw new Error(`worker limit reached (${max} open); stop a finished worker before starting another`);
    }

    const target = { agent: profile.agent, tags: [...new Set([...tags, ...(profile.tags ?? [])])], phase: request.phase };
    const model = this.rules.matching({ ...target, tags }, "routing").find((r) => r.model && (!r.agent || r.agent === profile.name))?.model;
    const instructions = this.rules.matching({ ...target, tags }, "instruction").map((r) => r.text);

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
      startedAt: now(),
      tags,
      phase: request.phase,
      model,
    };
    await this.options.storage.saveWorker(info);

    const brief = request.rawBrief
      ? request.brief
      : workerBrief(request.taskId, request.brief, { rules: instructions, contract: this.contracts.get(request.taskId) });
    const worker: LiveWorker = { info, queue: [brief], pumping: false, transcript: "", turnText: "", handedOff: false, tools: new Map() };
    this.live.set(id, worker);
    if (workspace.note) {
      this.emit({ type: "worker.log", workerId: id, line: `tacet: no separate worktree (${workspace.note}); working in ${workspace.cwd}` });
    }
    void this.openWorker(worker, profile);
    return { worker: { ...info } };
  }

  private askWhichAgent(request: StartWorkerRequest, tags: string[]): Card {
    const choice = this.agentChoice.get(request.taskId) ?? { waiting: [] };
    this.agentChoice.set(request.taskId, choice);
    choice.waiting.push(request);
    const open = choice.cardId ? this.cards.get(choice.cardId) : undefined;
    if (open?.status === "open") return open;

    const scope = tags[0] ? `tag:${tags[0].toLowerCase()}` : "all";
    const options: CardOption[] = this.available.flatMap((name) => [
      { id: `use:${name}`, label: `Use ${name} for this task` },
      { id: `always:${name}`, label: `Always use ${name} for ${scope === "all" ? "all work" : `work tagged ${tags[0]}`}` },
    ]);
    const card = this.raiseCard(
      {
        kind: "agent_choice",
        title: `Which agent should work on ${request.taskId}?`,
        body: `Several agents are set up and no rule decides this. Task: ${request.brief.slice(0, 200)}`,
        options,
        allowText: false,
        taskId: request.taskId,
      },
      async (answer) => {
        const waiting = choice.waiting.splice(0);
        choice.cardId = undefined;
        if (!answer?.optionId) return;
        const [mode, name] = answer.optionId.split(":") as [string, string];
        choice.profile = name;
        if (mode === "always") {
          await this.addRule({ text: `Chosen on the agent card for ${request.taskId}`, scope, kind: "routing", agent: name });
        }
        for (const pending of waiting) {
          try {
            await this.requestWorker({ ...pending, profile: name });
          } catch (error) {
            this.toConductor({ from: "system", text: `Could not start the worker for ${pending.taskId}: ${(error as Error).message}` });
          }
        }
        this.toConductor({ from: "system", text: `The human chose ${name} for task ${request.taskId}; ${waiting.length} worker(s) started.` });
      },
    );
    choice.cardId = card.id;
    return card;
  }

  /** Delivers a message to a worker as its next turn. A message from the human is also noted to the conductor. */
  async sendToWorker(workerId: string, message: string, from: "conductor" | "human" = "conductor"): Promise<void> {
    const worker = this.worker(workerId);
    if (from === "conductor") return this.enqueue(worker, followUp(message));
    this.enqueue(worker, `Message from the human:\n${message}`);
    this.toConductor({ from: "system", text: `The human sent worker ${workerId} (task ${worker.info.taskId}) a message directly: ${message}` });
  }

  private enqueue(worker: LiveWorker, message: string): void {
    if (worker.info.state === "failed" || worker.info.state === "stopped") {
      throw new Error(`worker ${worker.info.id} is ${worker.info.state} and cannot take messages`);
    }
    worker.queue.push(message);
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
    for (const question of this.questions.values()) clearTimeout(question.timer);
    await this.conductor.session?.close().catch(() => {});
    this.conductor.session = undefined;
    await this.toolServer?.close();
    this.toolServer = undefined;
    await this.eventChain;
  }

  // ---- questions ----------------------------------------------------------

  private askQuestion(worker: LiveWorker, args: Record<string, unknown>): { question_id: string; message: string } {
    const question: Question = {
      id: `q-${shortId()}`,
      workerId: worker.info.id,
      text: asString(args.question, "question"),
      category: (optionalString(args.category) ?? "other").toLowerCase().replace(/[^a-z]+/g, "_"),
      options: stringList(args.options),
      recommendation: optionalString(args.recommendation),
      open: true,
    };
    this.questions.set(question.id, question);
    worker.handedOff = true;
    worker.info.waitingOn = question.id;

    // Categories the human reserved for themselves skip the conductor entirely.
    const toHuman = this.alwaysHuman.has(question.category) || !this.options.conductorProfile;
    this.emit({
      type: "question.asked",
      workerId: worker.info.id,
      questionId: question.id,
      text: question.text,
      category: question.category,
      route: toHuman ? "card" : "conductor",
    });
    if (toHuman) this.questionCard(question);
    else {
      this.toConductor({
        from: "question",
        worker: { ...worker.info },
        questionId: question.id,
        text: question.text,
        category: question.category,
        options: question.options,
        recommendation: question.recommendation,
      });
    }

    question.timer = setTimeout(() => {
      if (!question.open) return;
      const waiting = this.live.get(question.workerId);
      if (!waiting || waiting.info.state === "failed" || waiting.info.state === "stopped") return;
      this.enqueue(
        waiting,
        `Tacet: there is no answer yet to your question "${question.text}". Continue with whatever does not depend on it. If nothing is left, report with status "blocked". The answer will still be delivered if it comes.`,
      );
    }, this.options.askTimeoutMs ?? 30 * 60_000);
    question.timer.unref();

    return { question_id: question.id, message: "Question recorded. End your turn now; the answer will arrive as your next message." };
  }

  private questionCard(question: Question): Card {
    const worker = this.live.get(question.workerId);
    const card = this.raiseCard(
      {
        kind: "question",
        title: `Worker ${question.workerId} on ${worker?.info.taskId ?? "?"} asks (${question.category.replace(/_/g, " ")})`,
        body: question.text,
        options: question.options.map((label, index) => ({ id: `o${index + 1}`, label })),
        allowText: true,
        recommendation: question.recommendation,
        workerId: question.workerId,
        taskId: worker?.info.taskId,
      },
      (answer) => {
        if (answer) this.resolveQuestion(question, this.answerLabel(card, answer), "human");
      },
    );
    question.cardId = card.id;
    return card;
  }

  private resolveQuestion(question: Question, answer: string, by: "human" | "conductor"): void {
    if (!question.open) throw new Error(`question ${question.id} has already been answered`);
    question.open = false;
    clearTimeout(question.timer);
    const worker = this.live.get(question.workerId);
    this.emit({ type: "question.answered", workerId: question.workerId, questionId: question.id, by, answer });
    if (worker && worker.info.state !== "failed" && worker.info.state !== "stopped") {
      if (worker.info.waitingOn === question.id) worker.info.waitingOn = undefined;
      this.enqueue(worker, `Answer to your question "${question.text}" (from ${by === "human" ? "the human" : "the conductor"}):\n${answer}`);
    }
    if (by === "human") {
      this.toConductor({
        from: "system",
        text: `The human answered worker ${question.workerId}'s question "${question.text}": ${answer}. It has been passed to the worker. If this should apply from now on, propose it with rule_set.`,
      });
    }
  }

  private question(id: string): Question {
    const question = this.questions.get(id);
    if (!question) throw new Error(`no question with id "${id}"`);
    return question;
  }

  // ---- permissions --------------------------------------------------------

  private decidePermission(worker: LiveWorker, request: PermissionRequest): Promise<PermissionDecision> {
    const record = (decision: PermissionDecision) => {
      this.emit({ type: "worker.permission", workerId: worker.info.id, request, decision });
      return decision;
    };
    const verdict = evaluatePermission(this.trustMode, request, this.options.blocklist ?? defaultBlocklist);
    if (verdict !== "card") return Promise.resolve(record(verdict));

    return new Promise((resolve) => {
      this.raiseCard(
        {
          kind: "permission",
          title: `Worker ${worker.info.id} on ${worker.info.taskId} wants permission`,
          body: request.title ?? request.toolKind ?? "a tool call",
          options: request.options.map((o) => ({ id: o.optionId, label: o.name })),
          allowText: false,
          workerId: worker.info.id,
          taskId: worker.info.taskId,
        },
        (answer) =>
          resolve(
            record(
              answer?.optionId
                ? { outcome: "selected", optionId: answer.optionId, reason: "answered by the human" }
                : { outcome: "cancelled", reason: "the card expired" },
            ),
          ),
      );
    });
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
      const worker = this.worker(caller.workerId);
      if (tool === "ask") return this.askQuestion(worker, args);
      if (tool !== "report") throw new Error(`workers cannot call "${tool}"`);
      const status = args.status === "progress" || args.status === "blocked" ? args.status : "done";
      this.recordReport(worker, { status, summary: asString(args.summary, "summary"), structured: true, at: now() });
      return { received: true };
    }

    switch (tool) {
      case "worker_start": {
        const outcome = await this.requestWorker({
          taskId: asString(args.task, "task"),
          brief: asString(args.brief, "brief"),
          profile: optionalString(args.profile),
          tags: stringList(args.tags),
          phase: optionalString(args.phase)?.toLowerCase(),
        });
        if ("card" in outcome) {
          return { pending_card: outcome.card.id, message: "The human is being asked which agent to use. The worker starts when they answer." };
        }
        const { worker } = outcome;
        return { worker_id: worker.id, state: worker.state, agent: worker.agent, model: worker.model ?? null, branch: worker.branch ?? null };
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
          profiles: this.options.profiles
            .filter((p) => this.available.includes(p.name) || p.name === this.options.defaultWorkerProfile)
            .map((p) => ({ name: p.name, tags: p.tags ?? [] })),
          workers: (await this.listWorkers()).map((w) => ({
            worker_id: w.id,
            task: w.taskId,
            agent: w.agent,
            model: w.model ?? null,
            state: w.waitingOn ? `${w.state}, waiting for an answer to ${w.waitingOn}` : w.state,
            turns: w.turns,
            branch: w.branch ?? null,
            error: w.error ?? null,
            latest_report: w.lastReport ? `${w.lastReport.status}: ${w.lastReport.summary}` : null,
          })),
        };

      case "rule_set": {
        const kind = args.kind === "routing" ? "routing" : "instruction";
        const rule = {
          text: asString(args.text, "text"),
          scope: parseScope(asString(args.scope, "scope")),
          kind,
          agent: optionalString(args.agent),
          model: optionalString(args.model),
        } satisfies Omit<Rule, "id" | "createdAt">;
        if (kind === "routing" && !rule.agent && !rule.model) throw new Error("a routing rule needs an agent, a model, or both");
        if (rule.agent) this.profile(rule.agent);
        // A rule is a standing instruction, so only the human can make one active.
        const card = this.raiseCard(
          {
            kind: "rule",
            title: "Save this standing rule?",
            body: this.describeRule(rule),
            options: [{ id: "accept", label: "Save rule" }, { id: "reject", label: "Don't save" }],
            allowText: false,
          },
          async (answer) => {
            if (answer?.optionId === "accept") await this.addRule(rule);
          },
        );
        return { pending_card: card.id, message: "The human has been asked to confirm this rule. It is not active until they accept." };
      }
      case "rule_list":
        return { rules: this.rules.list() };
      case "rule_remove": {
        const id = asString(args.rule_id, "rule_id");
        const rule = this.rules.list().find((r) => r.id === id);
        if (!rule) throw new Error(`no rule with id "${id}"`);
        const card = this.raiseCard(
          {
            kind: "rule",
            title: "Remove this standing rule?",
            body: this.describeRule(rule),
            options: [{ id: "accept", label: "Remove rule" }, { id: "reject", label: "Keep it" }],
            allowText: false,
          },
          async (answer) => {
            if (answer?.optionId === "accept") await this.removeRule(id);
          },
        );
        return { pending_card: card.id, message: "The human has been asked to confirm the removal." };
      }

      case "question_answer": {
        const question = this.question(asString(args.question_id, "question_id"));
        if (this.alwaysHuman.has(question.category)) throw new Error(`questions in category "${question.category}" can only be answered by the human`);
        this.resolveQuestion(question, asString(args.answer, "answer"), "conductor");
        return { delivered: true };
      }
      case "question_escalate": {
        const question = this.question(asString(args.question_id, "question_id"));
        if (!question.open) throw new Error(`question ${question.id} has already been answered`);
        if (question.cardId) return { card: question.cardId, message: "This question is already with the human." };
        return { card: this.questionCard(question).id, message: "The human has been asked. Their answer goes straight to the worker." };
      }
      case "card_raise": {
        const title = asString(args.title, "title");
        const card = this.raiseCard(
          {
            kind: "conductor",
            title,
            body: optionalString(args.body) ?? "",
            options: stringList(args.options).map((label, index) => ({ id: `o${index + 1}`, label })),
            allowText: true,
          },
          (answer) => {
            if (answer) this.toConductor({ from: "system", text: `The human answered your card "${title}": ${this.answerLabel(card, answer)}` });
          },
        );
        return { card: card.id, message: "The human has been asked. Their answer arrives as a new message." };
      }

      case "task_contract_set": {
        const task = asString(args.task, "task");
        this.contracts.set(task, asString(args.contract, "contract"));
        return { saved: true, note: "Workers started on this task from now on get the contract in their brief. Send it to running workers with worker_send." };
      }
      case "task_merge": {
        const worker = this.worker(asString(args.worker_id, "worker_id"));
        if (!worker.info.isolated || !worker.info.branch) throw new Error(`worker ${worker.info.id} has no branch of its own to merge`);
        if (worker.info.state === "running" || worker.info.state === "starting") throw new Error(`worker ${worker.info.id} is still working; merge when it is idle`);
        const committed = await commitAll(worker.info.cwd, `${worker.info.taskId}: work by ${worker.info.agent} worker ${worker.info.id}`);
        return { committed_new_changes: committed, ...(await mergeIntoIntegration(this.options.projectRoot, worker.info.taskId, worker.info.branch)) };
      }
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
        model: info.model,
        mcpServers: this.mcpServer({ role: "worker", workerId: info.id }),
        hooks: {
          onUpdate: (update) => this.onWorkerUpdate(worker, update),
          onLog: (line) => this.emit({ type: "worker.log", workerId: info.id, line }),
          onPermission: (request) => this.decidePermission(worker, request),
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
        worker.handedOff = false;
        await this.options.storage.saveWorker(info);
        this.emit({ type: "worker.turn_started", worker: { ...info } });

        const { stopReason } = await Promise.race([session.prompt(message), died]);
        if ((info.state as string) === "stopped") return;
        info.stopReason = stopReason;

        if (!worker.handedOff) {
          const said = worker.turnText.trim();
          this.recordReport(worker, {
            status: stopReason === "end_turn" ? "done" : "blocked",
            summary: said ? said.slice(-1500) : `The turn ended with stop reason "${stopReason}" and no output.`,
            structured: false,
            at: now(),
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
    worker.handedOff = true;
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
      report: { status: "blocked", summary: `The worker failed: ${info.error}`, structured: false, at: now() },
    });
  }

  private async closeWorker(worker: LiveWorker): Promise<void> {
    await worker.session?.close().catch(() => {});
    worker.session = undefined;
    worker.info.endedAt = now();
    worker.info.waitingOn = undefined;
    for (const question of this.questions.values()) {
      if (question.workerId === worker.info.id && question.open) {
        question.open = false;
        clearTimeout(question.timer);
      }
    }
    this.expireCards((card) => card.workerId === worker.info.id);
    // Empty worktrees would otherwise pile up; ones with work in them are always kept.
    if (worker.info.isolated && worker.info.branch) {
      if (await removeIfUntouched(this.options.projectRoot, worker.info.cwd, worker.info.branch)) {
        worker.info.workspaceRemoved = true;
      }
    }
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
        onPermission: async (request) => {
          const mode = this.trustMode === "ask" ? "standard" : this.trustMode;
          const verdict = evaluatePermission(mode, request, this.options.blocklist ?? defaultBlocklist);
          return verdict === "card" ? { outcome: "cancelled", reason: "not available to the conductor" } : verdict;
        },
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
