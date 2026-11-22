import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { GatewayEvent, GatewayEventBody } from "../core/types.js";
import type { StorageProvider } from "./storage.js";

/**
 * The local default: one SQLite file per project, using Node's built-in driver.
 * Every write is committed before the call returns, so an acknowledged change survives a crash.
 */
export class SqliteStorage implements StorageProvider {
  private readonly db: DatabaseSync;
  private readonly insertEvent: StatementSync;
  private readonly selectEvents: StatementSync;
  private readonly upsert: StatementSync;
  private readonly selectOne: StatementSync;
  private readonly selectAll: StatementSync;
  private readonly deleteOne: StatementSync;

  constructor(readonly file: string) {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS docs (collection TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (collection, id));
    `);
    this.insertEvent = this.db.prepare("INSERT INTO events (at, body) VALUES (?, ?)");
    this.selectEvents = this.db.prepare("SELECT seq, at, body FROM events WHERE seq > ? ORDER BY seq");
    this.upsert = this.db.prepare(
      "INSERT INTO docs (collection, id, value) VALUES (?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET value = excluded.value",
    );
    this.selectOne = this.db.prepare("SELECT value FROM docs WHERE collection = ? AND id = ?");
    this.selectAll = this.db.prepare("SELECT value FROM docs WHERE collection = ? ORDER BY rowid");
    this.deleteOne = this.db.prepare("DELETE FROM docs WHERE collection = ? AND id = ?");
  }

  async appendEvent(body: GatewayEventBody): Promise<GatewayEvent> {
    const at = new Date().toISOString();
    const { lastInsertRowid } = this.insertEvent.run(at, JSON.stringify(body));
    return { ...body, seq: Number(lastInsertRowid), at } as GatewayEvent;
  }

  async listEvents(afterSeq = 0): Promise<GatewayEvent[]> {
    return this.selectEvents.all(afterSeq).map((row) => ({
      ...(JSON.parse(row.body as string) as GatewayEventBody),
      seq: Number(row.seq),
      at: row.at as string,
    })) as GatewayEvent[];
  }

  async put(collection: string, id: string, value: unknown): Promise<void> {
    this.upsert.run(collection, id, JSON.stringify(value));
  }

  async get<T>(collection: string, id: string): Promise<T | undefined> {
    const row = this.selectOne.get(collection, id);
    return row ? (JSON.parse(row.value as string) as T) : undefined;
  }

  async list<T>(collection: string): Promise<T[]> {
    return this.selectAll.all(collection).map((row) => JSON.parse(row.value as string) as T);
  }

  async remove(collection: string, id: string): Promise<void> {
    this.deleteOne.run(collection, id);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
