import type { StorageProvider } from "../providers/storage.js";

export type InboxKind = "worker_report" | "worker_question" | "overlap" | "card_opened" | "card_resolved" | "pr_update" | "land" | "system";

/** What a headless conductor is told, in the order it happened. `seq` only ever grows, across restarts too. */
export interface InboxItem {
  seq: number;
  at: string;
  kind: InboxKind;
  workerId?: string;
  taskId?: string;
  questionId?: string;
  cardId?: string;
  text: string;
  data?: Record<string, unknown>;
}

export type NewInboxItem = Omit<InboxItem, "seq" | "at">;

export const INBOX_CAP = 500;
const COLLECTION = "inbox";
const CURSOR_COLLECTION = "conductor";
const CURSOR_ID = "headlessCursor";

export interface Filter {
  workerIds?: ReadonlySet<string>;
}

export interface WaitResult {
  items: InboxItem[];
  /** The wait ended because the time ran out or the caller went away, not because something arrived. */
  timedOut: boolean;
}

interface Waiter {
  after: number;
  filter: Filter;
  resolve: (result: WaitResult) => void;
  coalesce?: NodeJS.Timeout;
  timer: NodeJS.Timeout;
  cleanup: () => void;
}

const matches = (item: InboxItem, filter: Filter): boolean => !filter.workerIds || (item.workerId !== undefined && filter.workerIds.has(item.workerId));

/**
 * The conductor's mailbox. Items are kept in memory and written through to storage; the delivery cursor is
 * the gateway's record of what the host has proven it received, and is written before an acknowledgement returns.
 */
export class ConductorInbox {
  private items: InboxItem[] = [];
  private seq = 0;
  private delivered = 0;
  private waiters = new Set<Waiter>();
  /** Writes in arrival order, so a restart finds the items and their numbers as they were. */
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: StorageProvider,
    private readonly options: { cap?: number; coalesceMs?: number } = {},
  ) {}

  private get cap(): number {
    return this.options.cap ?? INBOX_CAP;
  }

  async load(): Promise<void> {
    const stored = await this.storage.list<InboxItem>(COLLECTION);
    this.items = stored.sort((a, b) => a.seq - b.seq).slice(-this.cap);
    const cursor = await this.storage.get<{ lastDeliveredSeq: number }>(CURSOR_COLLECTION, CURSOR_ID);
    this.delivered = cursor?.lastDeliveredSeq ?? 0;
    // A cursor past the newest item (storage was trimmed by hand) must not make later items invisible.
    this.seq = Math.max(this.items.at(-1)?.seq ?? 0, this.delivered);
  }

  get latestSeq(): number {
    return this.seq;
  }

  /** The newest seq the host has acknowledged. */
  get cursor(): number {
    return this.delivered;
  }

  append(item: NewInboxItem): InboxItem {
    const stored: InboxItem = { ...item, seq: ++this.seq, at: new Date().toISOString() };
    this.items.push(stored);
    const dropped = this.items.length > this.cap ? this.items.splice(0, this.items.length - this.cap) : [];
    this.writes = this.writes
      .then(() => this.storage.put(COLLECTION, String(stored.seq), stored))
      .then(() => Promise.all(dropped.map((old) => this.storage.remove(COLLECTION, String(old.seq)))))
      .catch((error) => console.error("tacet: failed to store an inbox item", error));
    this.wake(stored);
    return stored;
  }

  /** Resolves when everything appended so far is in storage. */
  flush(): Promise<unknown> {
    return this.writes;
  }

  since(after: number, filter: Filter = {}, limit = Infinity): InboxItem[] {
    return this.items.filter((item) => item.seq > after && matches(item, filter)).slice(0, limit);
  }

  /** Records that the host received everything up to `seq`. Never moves back, never goes past the newest item. */
  async ack(seq: number): Promise<number> {
    const next = Math.min(Math.max(this.delivered, seq), this.seq);
    if (next > this.delivered) {
      this.delivered = next;
      await this.flush();
      await this.storage.put(CURSOR_COLLECTION, CURSOR_ID, { lastDeliveredSeq: next });
    }
    return this.delivered;
  }

  /**
   * Items after `after` that match, at once if there are any. Otherwise waits for the first one, then a short
   * moment more so reports that land together arrive together. Ends empty on timeout or when `signal` aborts.
   */
  wait(after: number, filter: Filter, timeoutMs: number, signal?: AbortSignal): Promise<WaitResult> {
    const ready = this.since(after, filter);
    if (ready.length > 0) return Promise.resolve({ items: ready, timedOut: false });
    if (signal?.aborted) return Promise.resolve({ items: [], timedOut: true });
    return new Promise((resolve) => {
      const waiter: Waiter = {
        after,
        filter,
        resolve,
        timer: setTimeout(() => this.finish(waiter, true), timeoutMs),
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      };
      const onAbort = () => this.finish(waiter, true);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.add(waiter);
    });
  }

  private wake(item: InboxItem): void {
    for (const waiter of this.waiters) {
      if (waiter.coalesce || item.seq <= waiter.after || !matches(item, waiter.filter)) continue;
      waiter.coalesce = setTimeout(() => this.finish(waiter, false), this.options.coalesceMs ?? 250);
    }
  }

  private finish(waiter: Waiter, timedOut: boolean): void {
    if (!this.waiters.delete(waiter)) return;
    clearTimeout(waiter.timer);
    clearTimeout(waiter.coalesce);
    waiter.cleanup();
    const items = this.since(waiter.after, waiter.filter);
    waiter.resolve({ items, timedOut: timedOut && items.length === 0 });
  }

  /** Ends every wait, for shutdown. */
  close(): void {
    for (const waiter of [...this.waiters]) this.finish(waiter, true);
  }
}
