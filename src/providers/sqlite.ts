import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { mkdirLocal } from "../git/local-dir.js";
import type { GatewayEvent, GatewayEventBody } from "../core/types.js";
import type { ListEventsPageOptions, ListRecentEventsOptions, StorageProvider } from "./storage.js";

/**
 * The local default: one SQLite file per project, using Node's built-in driver.
 * Every write is committed before the call returns, so an acknowledged change survives a crash.
 */
export class SqliteStorage implements StorageProvider {
  private readonly db: DatabaseSync;
  private readonly insertEvent: StatementSync;
  private readonly selectEvents: StatementSync;
  private readonly deleteOldDeltas: StatementSync;
  private readonly upsert: StatementSync;
  private readonly selectOne: StatementSync;
  private readonly selectAll: StatementSync;
  private readonly deleteOne: StatementSync;

  constructor(readonly file: string) {
    mkdirLocal(dirname(file));
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, type TEXT, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS docs (collection TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (collection, id));
    `);
    this.migrateEventsTypeColumn();
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_events_type_seq ON events (type, seq)");

    this.insertEvent = this.db.prepare("INSERT INTO events (at, type, body) VALUES (?, ?, ?)");
    this.selectEvents = this.db.prepare("SELECT seq, at, body FROM events WHERE seq > ? ORDER BY seq");
    this.deleteOldDeltas = this.db.prepare(`
      DELETE FROM events
      WHERE type = 'worker.update'
        AND json_extract(body, '$.update.kind') IN ('text', 'thought')
        AND seq NOT IN (
          SELECT seq FROM events
          WHERE type = 'worker.update'
            AND json_extract(body, '$.update.kind') IN ('text', 'thought')
          ORDER BY seq DESC
          LIMIT ?
        )
    `);
    this.upsert = this.db.prepare(
      "INSERT INTO docs (collection, id, value) VALUES (?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET value = excluded.value",
    );
    this.selectOne = this.db.prepare("SELECT value FROM docs WHERE collection = ? AND id = ?");
    this.selectAll = this.db.prepare("SELECT value FROM docs WHERE collection = ? ORDER BY rowid");
    this.deleteOne = this.db.prepare("DELETE FROM docs WHERE collection = ? AND id = ?");
  }

  private migrateEventsTypeColumn(): void {
    const columns = this.db.prepare("PRAGMA table_info(events)").all() as Array<{ name: string }>;
    if (columns.some((col) => col.name === "type")) return;
    this.db.exec("BEGIN");
    try {
      this.db.exec("ALTER TABLE events ADD COLUMN type TEXT");
      this.db.exec("UPDATE events SET type = json_extract(body, '$.type') WHERE type IS NULL");
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async appendEvent(body: GatewayEventBody): Promise<GatewayEvent> {
    const at = new Date().toISOString();
    const { lastInsertRowid } = this.insertEvent.run(at, body.type, JSON.stringify(body));
    return { ...body, seq: Number(lastInsertRowid), at } as GatewayEvent;
  }

  async listEvents(afterSeq = 0): Promise<GatewayEvent[]> {
    return this.mapRows(this.selectEvents.all(afterSeq));
  }

  async listRecentEvents(limit: number, options?: ListRecentEventsOptions): Promise<GatewayEvent[]> {
    if (limit <= 0) return [];
    if (options?.types && options.types.length === 0) return [];

    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (options?.afterSeq !== undefined) {
      conditions.push("seq > ?");
      params.push(options.afterSeq);
    }
    if (options?.types && options.types.length > 0) {
      conditions.push(`type IN (${options.types.map(() => "?").join(", ")})`);
      params.push(...options.types);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT seq, at, body FROM events ${where} ORDER BY seq DESC LIMIT ?`;
    params.push(limit);
    const rows = this.db.prepare(sql).all(...params);
    rows.reverse();
    return this.mapRows(rows);
  }

  async listEventsPage(afterSeq: number, limit: number, options?: ListEventsPageOptions): Promise<GatewayEvent[]> {
    if (limit <= 0) return [];
    if (options?.types && options.types.length === 0) return [];

    const conditions = ["seq > ?"];
    const params: Array<string | number> = [afterSeq];
    if (options?.types && options.types.length > 0) {
      conditions.push(`type IN (${options.types.map(() => "?").join(", ")})`);
      params.push(...options.types);
    }

    const sql = `SELECT seq, at, body FROM events WHERE ${conditions.join(" AND ")} ORDER BY seq ASC LIMIT ?`;
    params.push(limit);
    return this.mapRows(this.db.prepare(sql).all(...params));
  }

  async pruneStreamingDeltas(keepLastDeltas: number): Promise<number> {
    const keep = Math.max(0, Math.floor(keepLastDeltas));
    const { changes } = this.deleteOldDeltas.run(keep);
    return Number(changes);
  }

  private mapRows(rows: Array<Record<string, unknown>>): GatewayEvent[] {
    return rows.map((row) => ({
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
