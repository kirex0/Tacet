import type { GatewayEvent, GatewayEventBody } from "../core/types.js";

export interface ListRecentEventsOptions {
  types?: string[];
  afterSeq?: number;
}

export interface ListEventsPageOptions {
  types?: string[];
}

/**
 * Persists the event log and the gateway's documents (workers, cards, questions, ledger, ...).
 * Local and cloud deployments plug in different ones.
 */
export interface StorageProvider {
  /** Assigns the next sequence number and stores the event. */
  appendEvent(body: GatewayEventBody): Promise<GatewayEvent>;
  listEvents(afterSeq?: number): Promise<GatewayEvent[]>;
  /** Returns up to `limit` most recent matching events, in ascending `seq` order. */
  listRecentEvents(limit: number, options?: ListRecentEventsOptions): Promise<GatewayEvent[]>;
  /** Returns up to `limit` matching events after `afterSeq`, in ascending `seq` order. */
  listEventsPage(afterSeq: number, limit: number, options?: ListEventsPageOptions): Promise<GatewayEvent[]>;
  /** Opt-in: deletes old high-volume streaming delta events, never chat or usage. Returns deleted count. */
  pruneStreamingDeltas?(keepLastDeltas: number): Promise<number>;
  put(collection: string, id: string, value: unknown): Promise<void>;
  get<T>(collection: string, id: string): Promise<T | undefined>;
  list<T>(collection: string): Promise<T[]>;
  remove(collection: string, id: string): Promise<void>;
  close?(): Promise<void>;
}

/** In-memory storage for tests and throwaway runs. Nothing survives the process. */
export class MemoryStorage implements StorageProvider {
  private events: GatewayEvent[] = [];
  private nextSeq = 1;
  private docs = new Map<string, Map<string, string>>();

  async appendEvent(body: GatewayEventBody): Promise<GatewayEvent> {
    const event = { ...body, seq: this.nextSeq++, at: new Date().toISOString() } as GatewayEvent;
    this.events.push(event);
    return event;
  }

  async listEvents(afterSeq = 0): Promise<GatewayEvent[]> {
    return this.events.filter((e) => e.seq > afterSeq);
  }

  async listRecentEvents(limit: number, options?: ListRecentEventsOptions): Promise<GatewayEvent[]> {
    if (limit <= 0) return [];
    const matched = this.filterEvents(options?.afterSeq, options?.types);
    return matched.slice(-limit);
  }

  async listEventsPage(afterSeq: number, limit: number, options?: ListEventsPageOptions): Promise<GatewayEvent[]> {
    if (limit <= 0) return [];
    return this.filterEvents(afterSeq, options?.types).slice(0, limit);
  }

  async pruneStreamingDeltas(keepLastDeltas: number): Promise<number> {
    const keep = Math.max(0, Math.floor(keepLastDeltas));
    const deltaSeqs: number[] = [];
    for (const event of this.events) {
      if (event.type === "worker.update" && (event.update.kind === "text" || event.update.kind === "thought")) {
        deltaSeqs.push(event.seq);
      }
    }
    const deleteCount = deltaSeqs.length - keep;
    if (deleteCount <= 0) return 0;
    const toDelete = new Set(deltaSeqs.slice(0, deleteCount));
    this.events = this.events.filter((e) => !toDelete.has(e.seq));
    return deleteCount;
  }

  private filterEvents(afterSeq?: number, types?: string[]): GatewayEvent[] {
    if (types && types.length === 0) return [];
    const typeSet = types ? new Set(types) : undefined;
    return this.events.filter((e) => {
      if (afterSeq !== undefined && e.seq <= afterSeq) return false;
      if (typeSet && !typeSet.has(e.type)) return false;
      return true;
    });
  }

  async put(collection: string, id: string, value: unknown): Promise<void> {
    if (!this.docs.has(collection)) this.docs.set(collection, new Map());
    // Stored as JSON so callers cannot share and mutate an object held here.
    this.docs.get(collection)!.set(id, JSON.stringify(value));
  }

  async get<T>(collection: string, id: string): Promise<T | undefined> {
    const raw = this.docs.get(collection)?.get(id);
    return raw === undefined ? undefined : (JSON.parse(raw) as T);
  }

  async list<T>(collection: string): Promise<T[]> {
    return [...(this.docs.get(collection)?.values() ?? [])].map((raw) => JSON.parse(raw) as T);
  }

  async remove(collection: string, id: string): Promise<void> {
    this.docs.get(collection)?.delete(id);
  }
}
