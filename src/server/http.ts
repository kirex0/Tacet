import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** `signal` aborts when the caller hangs up, so a long wait does not outlive its request. */
export type ToolHandler = (token: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;

/** What a headless gateway does with a bridge's lease. `heartbeat` says whether the token and lease are known. */
export interface LeaseHandler {
  heartbeat(token: string, leaseId: string): "ok" | "bad_token" | "unknown_lease";
  release(token: string): boolean;
}
/** Handles a request and returns true, or returns false to let it fall through to a 404. */
export type RouteHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;

export interface ToolServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

export interface ServerOptions {
  /** Preferred port. If it is taken, a free one is used instead. Default: any free port. */
  port?: number;
  /** Everything other than the internal tool endpoint: the public API and the GUI. */
  routes?: RouteHandler;
  /** Answers `GET /internal/tools?server=<name>`: the tools one MCP server offers this caller. */
  tools?: (token: string, server: string) => Promise<unknown>;
  /** Answers `POST /internal/conductor/heartbeat` and `DELETE /internal/conductor/lease`. Absent: both are not found. */
  lease?: LeaseHandler;
}

const MAX_BODY_BYTES = 1_000_000;

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error("request too large");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("the request body must be a JSON object");
  return parsed as Record<string, unknown>;
}

/**
 * The gateway's one HTTP server, bound to loopback only.
 * `/internal/tool` and `/internal/tools` are what the injected MCP servers call back into: the bearer token
 * identifies the caller; the request body never does. Other paths go to `routes`.
 */
export async function startToolServer(handle: ToolHandler, options: ServerOptions = {}): Promise<ToolServer> {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/internal/tool") {
        // Browsers always send Origin on cross-site requests; nothing legitimate here does.
        if (req.headers.origin) return sendJson(res, 403, { ok: false, error: "browser requests are not accepted" });
        if (req.method !== "POST") return sendJson(res, 404, { ok: false, error: "not found" });
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
        if (!token) return sendJson(res, 401, { ok: false, error: "missing token" });
        try {
          const body = await readJson(req);
          if (typeof body.tool !== "string") return sendJson(res, 400, { ok: false, error: "tool must be a string" });
          const args = body.args && typeof body.args === "object" ? (body.args as Record<string, unknown>) : {};
          // Closed before the answer was sent: the caller is gone, so whatever it was waiting for stops.
          const gone = new AbortController();
          res.once("close", () => {
            if (!res.writableFinished) gone.abort();
          });
          return sendJson(res, 200, { ok: true, result: await handle(token, body.tool, args, gone.signal) });
        } catch (error) {
          return sendJson(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (url.pathname === "/internal/conductor/heartbeat" || url.pathname === "/internal/conductor/lease") {
        // Refused before the body is read; draining it keeps the caller from seeing the connection reset.
        const refuse = (status: number, error: string) => {
          req.resume();
          return sendJson(res, status, { ok: false, error });
        };
        if (req.headers.origin) return refuse(403, "browser requests are not accepted");
        const heartbeat = url.pathname.endsWith("/heartbeat");
        if (!options.lease || req.method !== (heartbeat ? "POST" : "DELETE")) return refuse(404, "not found");
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
        if (!token) return refuse(401, "missing token");
        try {
          if (!heartbeat) {
            req.resume();
            return options.lease.release(token) ? sendJson(res, 200, { ok: true, result: { released: true } }) : sendJson(res, 401, { ok: false, error: "unknown token" });
          }
          const body = await readJson(req);
          if (typeof body.leaseId !== "string" || !body.leaseId) return sendJson(res, 400, { ok: false, error: "leaseId must be a non-empty string" });
          const verdict = options.lease.heartbeat(token, body.leaseId);
          if (verdict === "bad_token") return sendJson(res, 401, { ok: false, error: "unknown token" });
          return verdict === "ok" ? sendJson(res, 200, { ok: true, result: {} }) : sendJson(res, 404, { ok: false, error: "unknown lease" });
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (url.pathname === "/internal/tools") {
        if (req.headers.origin) return sendJson(res, 403, { ok: false, error: "browser requests are not accepted" });
        if (req.method !== "GET" || !options.tools) return sendJson(res, 404, { ok: false, error: "not found" });
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
        if (!token) return sendJson(res, 401, { ok: false, error: "missing token" });
        const server = url.searchParams.get("server");
        if (!server) return sendJson(res, 400, { ok: false, error: "server must be given" });
        try {
          return sendJson(res, 200, { ok: true, tools: await options.tools(token, server) });
        } catch (error) {
          return sendJson(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (options.routes && (await options.routes(req, res, url))) return;
      sendJson(res, 404, { ok: false, error: "not found" });
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      else res.end();
    }
  });

  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once("error", onError);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", onError);
        resolve();
      });
    });
  try {
    await listen(options.port ?? 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || !options.port) throw error;
    await listen(0);
  }
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The base a public request target is parsed against; a target that changes this origin is refused. */
const PLACEHOLDER = "http://127.0.0.1";

/**
 * The public listener of hosted mode. It serves `routes` and nothing else: the internal tool endpoints
 * stay on the loopback listener. A taken port is an error; there is no fallback to another one.
 */
export async function startPublicServer(routes: RouteHandler, options: { bind: string; port: number }): Promise<{ url: string; port: number; close(): Promise<void> }> {
  const server = createServer(async (req, res) => {
    try {
      // Only a path with one leading "/" and no backslash: a target starting "//" would be read as a host name, the
      // URL parser reads "\\" as "/", and an absolute-form target names its own host, so a front proxy's path rules
      // could disagree with what is served. The origin check catches any other spelling the parser reads as a host.
      const target = req.url ?? "";
      const url = /^\/(?!\/)/.test(target) && !target.includes("\\") ? new URL(target, PLACEHOLDER) : undefined;
      if (!url || url.origin !== PLACEHOLDER) {
        sendJson(res, 400, { ok: false, error: "the request target must be a path starting with a single /" });
        return;
      }
      if (await routes(req, res, url)) return;
      sendJson(res, 404, { ok: false, error: "not found" });
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      else res.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) =>
      reject(error.code === "EADDRINUSE" ? new Error(`port ${options.port} is already in use`) : error);
    server.once("error", onError);
    server.listen(options.port, options.bind, () => {
      server.off("error", onError);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  const host = options.bind.includes(":") ? `[${options.bind}]` : options.bind;

  return {
    url: `http://${host}:${port}`,
    port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
