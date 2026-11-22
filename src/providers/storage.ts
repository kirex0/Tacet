import type { GatewayEvent, GatewayEventBody, WorkerInfo } from "../core/types.js";

/** Persists workers and the event log. Local and cloud deployments plug in different ones. */
export interface StorageProvider {
  /** Assigns the next sequence number and stores the event. */
  appendEvent(body: GatewayEventBody): Promise<GatewayEvent>;
  listEvents(afterSeq?: number): Promise<GatewayEvent[]>;
  saveWorker(worker: WorkerInfo): Promise<void>;
  getWorker(id: string): Promise<WorkerInfo | undefined>;
  listWorkers(): Promise<WorkerInfo[]>;
}

/** In-memory storage for the M0 spike and for tests. SQLite replaces it as the local default in M4. */
export class MemoryStorage implements StorageProvider {
  private events: GatewayEvent[] = [];
  private workers = new Map<string, WorkerInfo>();

  async appendEvent(body: GatewayEventBody): Promise<GatewayEvent> {
    const event = { ...body, seq: this.events.length + 1, at: new Date().toISOString() } as GatewayEvent;
    this.events.push(event);
    return event;
  }

  async listEvents(afterSeq = 0): Promise<GatewayEvent[]> {
    return this.events.filter((e) => e.seq > afterSeq);
  }

  async saveWorker(worker: WorkerInfo): Promise<void> {
    this.workers.set(worker.id, { ...worker });
  }

  async getWorker(id: string): Promise<WorkerInfo | undefined> {
    const worker = this.workers.get(id);
    return worker ? { ...worker } : undefined;
  }

  async listWorkers(): Promise<WorkerInfo[]> {
    return [...this.workers.values()].map((w) => ({ ...w }));
  }
}
