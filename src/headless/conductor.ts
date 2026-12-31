import type { Inbound } from "../conductor/briefs.js";
import type { Card, WorkerInfo } from "../core/types.js";
import type { StorageProvider } from "../providers/storage.js";
import { ConductorInbox, type InboxItem, type NewInboxItem } from "./inbox.js";
import { LeaseTracker, type Lease } from "./leases.js";

/** Tools only a headless gateway offers its conductor. */
export const HEADLESS_TOOLS = new Set(["tacet_status", "worker_wait", "inbox_read"]);

/** Conductor tools that make no sense without Tacet's own conductor, or that would let the host answer for the human. */
export const OMITTED_TOOLS = new Set([
  "chat_block",
  "card_raise",
  "card_withdraw",
  "ledger_record",
  "ledger_read",
  "schedule_set",
  "schedule_list",
  "schedule_runs",
  "schedule_pause",
  "schedule_resume",
  "schedule_remove",
]);

export const WAIT_DEFAULT_SECONDS = 45;
export const WAIT_MAX_SECONDS = 180;
const EVENT_LIMIT = 100;

/** What the controller needs to see of the gateway. Read at call time, never cached. */
export interface HeadlessHost {
  storage: StorageProvider;
  /** The bare loopback URL. Never a sign-in link. */
  guiUrl(): string;
  workers(): Array<{ info: WorkerInfo; queued: number }>;
  openCards(): Card[];
  profiles(): unknown[];
  workerMode(): string;
  /** The conductor's standing rules written out, or undefined when there are none. */
  conductorRules?(): Promise<string | undefined>;
  projectRoot: string;
  subscribers(): number;
  issueToken(): string;
  revokeToken(token: string): void;
  /** The last bridge went away: whatever was routed to it should go to the human. */
  noConductor(): void;
  requestShutdown(): void;
}

export interface HeadlessOptions {
  idleMinutes?: number;
  idleCheckMs?: number;
  leaseTtlMs?: number;
  coalesceMs?: number;
  questionFallbackSeconds?: number;
}

const isActive = (info: WorkerInfo) => info.state === "starting" || info.state === "running";

function wholeNumber(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Error(`"${name}" must be a whole number from ${min} to ${max}`);
  return value;
}

function workerIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !v)) throw new Error('"worker_ids" must be a list of worker id strings');
  return value as string[];
}

export class HeadlessConductor {
  readonly inbox: ConductorInbox;
  private readonly leases: LeaseTracker;
  private readonly fallbacks = new Map<string, NodeJS.Timeout>();
  private idleTimer?: NodeJS.Timeout;
  private idleSince?: number;

  constructor(
    private readonly host: HeadlessHost,
    private readonly options: HeadlessOptions = {},
  ) {
    this.inbox = new ConductorInbox(host.storage, { coalesceMs: options.coalesceMs });
    this.leases = new LeaseTracker((lease, why) => this.gone(lease, why), options.leaseTtlMs);
  }

  async load(): Promise<void> {
    await this.inbox.load();
  }

  get activeConductors(): number {
    return this.leases.count;
  }

  // ---- leases ---------------------------------------------------------------

  register(): { token: string; leaseId: string; cursor: number } {
    const token = this.host.issueToken();
    const lease = this.leases.register(token);
    return { token, leaseId: lease.id, cursor: this.inbox.cursor };
  }

  heartbeat(token: string, leaseId: string): "ok" | "bad_token" | "unknown_lease" {
    if (!this.leases.byToken(token)) return "bad_token";
    return this.leases.heartbeat(leaseId, token) ? "ok" : "unknown_lease";
  }

  release(token: string): boolean {
    return this.leases.release(token);
  }

  private gone(lease: Lease, _why: "released" | "expired"): void {
    this.host.revokeToken(lease.token);
    if (this.leases.count === 0) this.host.noConductor();
  }

  // ---- question fallback ----------------------------------------------------

  /** Escalates the question if nobody has dealt with it in time. The timer is dropped when the question is settled. */
  armFallback(questionId: string, escalate: () => void): void {
    this.clearFallback(questionId);
    const timer = setTimeout(() => {
      this.fallbacks.delete(questionId);
      escalate();
    }, (this.options.questionFallbackSeconds ?? 120) * 1000);
    timer.unref();
    this.fallbacks.set(questionId, timer);
  }

  clearFallback(questionId: string): void {
    clearTimeout(this.fallbacks.get(questionId));
    this.fallbacks.delete(questionId);
  }

  // ---- idle shutdown ----------------------------------------------------------

  startIdleWatch(): void {
    const minutes = this.options.idleMinutes ?? 0;
    if (!(minutes > 0) || this.idleTimer) return;
    this.idleTimer = setInterval(() => this.checkIdle(minutes * 60_000), this.options.idleCheckMs ?? 60_000);
    this.idleTimer.unref();
  }

  /** Idle workers do not count: they wait for the next message and resume from storage. */
  private busy(): boolean {
    return this.leases.count > 0 || this.host.subscribers() > 0 || this.host.openCards().length > 0 || this.host.workers().some((w) => isActive(w.info));
  }

  private checkIdle(limitMs: number): void {
    if (this.busy()) {
      this.idleSince = undefined;
      return;
    }
    this.idleSince ??= Date.now();
    if (Date.now() - this.idleSince < limitMs) return;
    clearInterval(this.idleTimer);
    this.idleTimer = undefined;
    this.host.requestShutdown();
  }

  close(): void {
    clearInterval(this.idleTimer);
    this.idleTimer = undefined;
    for (const timer of this.fallbacks.values()) clearTimeout(timer);
    this.fallbacks.clear();
    this.leases.close();
    this.inbox.close();
  }

  // ---- tools ------------------------------------------------------------------

  append(item: NewInboxItem): InboxItem {
    return this.inbox.append(item);
  }

  private workersView() {
    return this.host.workers().map(({ info }) => ({
      worker_id: info.id,
      label: info.label ?? null,
      task: info.taskId,
      agent: info.agent,
      state: info.state,
      waiting_on: info.waitingOn ?? null,
      latest_report: info.lastReport ? `${info.lastReport.status}: ${info.lastReport.summary.slice(0, 300)}` : null,
    }));
  }

  private cardsView() {
    return this.host.openCards().map((card) => ({
      card_id: card.id,
      kind: card.kind,
      title: card.title,
      worker_id: card.workerId ?? null,
      task: card.taskId ?? null,
      options: card.options.map((o) => o.label),
    }));
  }

  private common() {
    const active = this.leases.count;
    return {
      gui_url: this.host.guiUrl(),
      active_conductors: active,
      ...(active > 1 ? { note: `${active} MCP hosts are attached to this project. Another window may be driving the same workers; tell the user.` } : {}),
    };
  }

  async status() {
    const rules = await this.host.conductorRules?.();
    return {
      mode: "headless",
      project_root: this.host.projectRoot,
      ...this.common(),
      cursor: this.inbox.cursor,
      unread: this.inbox.since(this.inbox.cursor).length,
      worker_mode: this.host.workerMode(),
      profiles: this.host.profiles(),
      workers: this.workersView(),
      open_cards: this.cardsView(),
      ...(this.host.openCards().length ? { open_cards_note: "Open cards are answered by the human in the web GUI at gui_url (run `tacet open` for a sign-in). Do not try to answer them." } : {}),
      ...(rules ? { rules } : {}),
    };
  }

  async read(args: Record<string, unknown>) {
    const explicit = wholeNumber(args.after_seq, "after_seq", 0, Number.MAX_SAFE_INTEGER);
    const limit = wholeNumber(args.limit, "limit", 1, 200) ?? 50;
    const ids = workerIds(args.worker_ids);
    // Presenting a position is the proof that everything up to it arrived; reading from the cursor proves nothing.
    if (explicit !== undefined) await this.inbox.ack(explicit);
    const from = Math.min(explicit ?? this.inbox.cursor, this.inbox.latestSeq);
    const filter = { workerIds: ids ? new Set(ids) : undefined };
    await this.inbox.flush();
    const events = this.inbox.since(from, filter, limit + 1);
    return {
      cursor: this.inbox.cursor,
      latest_seq: this.inbox.latestSeq,
      events: events.slice(0, limit),
      has_more: events.length > limit,
      ...this.common(),
    };
  }

  async wait(args: Record<string, unknown>, signal?: AbortSignal) {
    const ids = workerIds(args.worker_ids);
    const explicit = wholeNumber(args.after_seq, "after_seq", 0, Number.MAX_SAFE_INTEGER);
    const seconds = wholeNumber(args.timeout_seconds, "timeout_seconds", 1, WAIT_MAX_SECONDS) ?? WAIT_DEFAULT_SECONDS;
    if (ids) for (const id of ids) if (!this.host.workers().some((w) => w.info.id === id)) throw new Error(`"worker_ids" names "${id}", which is not a worker`);
    // A call that presents a position has received what came before it, so that is where the cursor goes.
    if (explicit !== undefined) await this.inbox.ack(explicit);
    const from = Math.min(explicit ?? this.inbox.cursor, this.inbox.latestSeq);
    const filter = { workerIds: ids ? new Set(ids) : undefined };
    await this.inbox.flush();

    let events = this.inbox.since(from, filter);
    let timedOut = false;
    let note: string | undefined;
    if (events.length === 0 && ids && this.allSettled(ids)) {
      note = "Every worker named is stopped, failed, or idle with nothing queued and no open card, so nothing more will arrive from them. Check worker_read for their last reports.";
    } else if (events.length === 0) {
      const result = await this.inbox.wait(from, filter, seconds * 1000, signal);
      events = result.items;
      timedOut = result.timedOut;
    }
    await this.inbox.flush();
    return {
      cursor: this.inbox.cursor,
      latest_seq: this.inbox.latestSeq,
      timed_out: timedOut,
      events: events.slice(0, EVENT_LIMIT),
      has_more: events.length > EVENT_LIMIT,
      open_cards: this.cardsView(),
      workers: this.workersView(),
      ...this.common(),
      ...(note ? { note } : {}),
    };
  }

  private allSettled(ids: string[]): boolean {
    const cards = this.host.openCards();
    return ids.every((id) => {
      const entry = this.host.workers().find((w) => w.info.id === id);
      if (!entry) return true;
      const { info, queued } = entry;
      if (info.state === "stopped" || info.state === "failed") return true;
      return info.state === "idle" && queued === 0 && !info.waitingOn && !cards.some((c) => c.workerId === id);
    });
  }
}

/** What a message for the conductor is in the inbox. The human's own chat has no inbox: there is no chat here. */
export function toInboxItem(item: Inbound): NewInboxItem | undefined {
  switch (item.from) {
    case "worker":
      return {
        kind: "worker_report",
        workerId: item.worker.id,
        taskId: item.worker.taskId,
        text: item.report.summary,
        data: { status: item.report.status, agent: item.worker.agent, label: item.worker.label ?? null, structured: item.report.structured },
      };
    case "question":
      return {
        kind: "worker_question",
        workerId: item.worker.id,
        taskId: item.worker.taskId,
        questionId: item.questionId,
        text: item.text,
        data: { category: item.category, options: item.options, recommendation: item.recommendation ?? null },
      };
    case "system":
      return { kind: item.kind ?? "system", ...(item.workerId ? { workerId: item.workerId } : {}), ...(item.taskId ? { taskId: item.taskId } : {}), text: item.text };
    case "human":
      return undefined;
  }
}
