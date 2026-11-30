import type { ChatBlock } from "../core/types.js";

type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A block before the gateway gives it an id. */
export type BlockBody = Without<ChatBlock, "id">;

/**
 * A validated `chat_block` call. Blocks the conductor writes itself are complete here;
 * `workers` and `changes` still name things only the gateway can check or look up.
 */
export type BlockRequest = Exclude<BlockBody, { type: "changes" | "artifact" }> | { type: "changes"; workerId?: string; task?: string } | { type: "artifact"; workerId: string; fileId: string };

export const BLOCK_TYPES = ["workers", "plan", "changes", "link", "table", "artifact", "mockup"] as const;
export const MAX_BLOCKS_PER_TURN = 4;

const MOCKUP_DEVICES = ["desktop", "tablet", "phone"] as const;

const PLAN_STATUSES = ["done", "doing", "todo"] as const;

/** Trims a string and holds it to its limit. Too long is an error, never a cut. */
function text(value: unknown, field: string, max?: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`"${field}" must be a string`);
  const trimmed = value.trim();
  if (max !== undefined && trimmed.length > max) throw new Error(`"${field}" must be at most ${max} characters (it has ${trimmed.length})`);
  return trimmed;
}

function required(value: unknown, field: string, max?: number): string {
  const trimmed = text(value, field, max);
  if (!trimmed) throw new Error(`"${field}" is required and must be a non-empty string`);
  return trimmed;
}

const optional = (value: unknown, field: string, max?: number): string | undefined => text(value, field, max) || undefined;

function list(value: unknown, field: string, min: number, max: number, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`"${field}" is required and must be an array`);
  if (value.length < min || value.length > max) throw new Error(`"${field}" must have ${min} to ${max} ${what} (it has ${value.length})`);
  return value;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks a `chat_block` call against the rules for its type. Every error names the field and the rule it broke. */
export function parseBlock(type: unknown, data: unknown): BlockRequest {
  if (typeof type !== "string" || !(BLOCK_TYPES as readonly string[]).includes(type)) {
    throw new Error(`"type" must be one of ${BLOCK_TYPES.map((t) => `"${t}"`).join(", ")}`);
  }
  if (!isObject(data)) throw new Error('"data" must be an object');

  switch (type as (typeof BLOCK_TYPES)[number]) {
    case "workers": {
      const task = required(data.task, "task");
      return { type: "workers", task, title: optional(data.title, "title", 80) ?? `Workers on ${task}` };
    }
    case "changes": {
      const workerId = optional(data.worker_id, "worker_id");
      const task = optional(data.task, "task");
      if (!workerId && !task) throw new Error('one of "worker_id" or "task" is required');
      if (workerId && task) throw new Error('give either "worker_id" or "task", not both');
      return { type: "changes", workerId, task };
    }
    case "artifact":
      // The title, path and kind are the gateway's to fill in from the worker's file list.
      return { type: "artifact", workerId: required(data.worker_id, "worker_id"), fileId: required(data.file_id, "file_id") };
    case "mockup": {
      const device = data.device === undefined || data.device === null ? "desktop" : data.device;
      if (typeof device !== "string" || !(MOCKUP_DEVICES as readonly string[]).includes(device)) {
        throw new Error('"device" must be one of "desktop", "tablet", "phone"');
      }
      return {
        type: "mockup",
        workerId: required(data.worker_id, "worker_id"),
        title: required(data.title, "title", 80),
        device: device as (typeof MOCKUP_DEVICES)[number],
      };
    }
    case "plan": {
      const title = optional(data.title, "title", 80) ?? "Plan";
      const items = list(data.items, "items", 1, 12, "entries").map((item, index) => {
        if (!isObject(item)) throw new Error(`"items[${index}]" must be an object with "text" and "status"`);
        const status = item.status;
        if (typeof status !== "string" || !(PLAN_STATUSES as readonly string[]).includes(status)) {
          throw new Error(`"items[${index}].status" is required and must be one of "done", "doing", "todo"`);
        }
        return { text: required(item.text, `items[${index}].text`, 120), status: status as (typeof PLAN_STATUSES)[number] };
      });
      return { type: "plan", title, items };
    }
    case "link": {
      const title = required(data.title, "title", 120);
      const url = required(data.url, "url");
      let protocol: string | undefined;
      try {
        protocol = new URL(url).protocol;
      } catch {
        // not a URL at all
      }
      if (protocol !== "http:" && protocol !== "https:") throw new Error('"url" must be an http: or https: URL');
      const source = optional(data.source, "source", 30);
      const state = optional(data.state, "state", 30);
      return { type: "link", title, url, ...(source ? { source } : {}), ...(state ? { state } : {}) };
    }
    case "table": {
      const title = optional(data.title, "title", 80);
      const columns = list(data.columns, "columns", 2, 6, "entries").map((column, index) => required(column, `columns[${index}]`, 30));
      const rows = list(data.rows, "rows", 1, 20, "rows").map((row, r) => {
        if (!Array.isArray(row) || row.length !== columns.length) {
          throw new Error(`"rows[${r}]" must have exactly ${columns.length} cells, one per column${Array.isArray(row) ? ` (it has ${row.length})` : ""}`);
        }
        return row.map((cell, c) => {
          const value = text(cell, `rows[${r}][${c}]`, 120);
          if (value === undefined) throw new Error(`"rows[${r}][${c}]" must be a string`);
          return value;
        });
      });
      return { type: "table", ...(title ? { title } : {}), columns, rows };
    }
  }
}
