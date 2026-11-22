import type { GatewayEvent, GatewayEventBody } from "../core/types.js";

/**
 * Persists the event log and the gateway's documents (workers, cards, questions, ledger, ...).
 * Local and cloud deployments plug in different ones.
 */
export interface StorageProvider {
  /** Assigns the next sequence number and stores the event. */
  appendEvent(body: GatewayEventBody): Promise<GatewayEvent>;
  listEvents(afterSeq?: number): Promise<GatewayEvent[]>;
  put(collection: string, id: string, value: unknown): Promise<void>;
  get<T>(collection: string, id: string): Promise<T | undefined>;
  list<T>(collection: string): Promise<T[]>;
  remove(collection: string, id: string): Promise<void>;
  close?(): Promise<void>;
}

/** In-memory storage for tests and throwaway runs. Nothing survives the process. */
export class MemoryStorage implements StorageProvider {
  private events: GatewayEvent[] = [];
  private docs = new Map<string, Map<string, string>>();

  async appendEvent(body: GatewayEventBody): Promise<GatewayEvent> {
    const event = { ...body, seq: this.events.length + 1, at: new Date().toISOString() } as GatewayEvent;
    this.events.push(event);
    return event;
  }

  async listEvents(afterSeq = 0): Promise<GatewayEvent[]> {
    return this.events.filter((e) => e.seq > afterSeq);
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
