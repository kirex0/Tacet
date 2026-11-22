import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type ToolHandler = (token: string, tool: string, args: Record<string, unknown>) => Promise<unknown>;

export interface ToolServer {
  url: string;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 1_000_000;

/**
 * Loopback-only endpoint that the injected MCP servers call back into.
 * The bearer token identifies the caller; the request body never does.
 */
export async function startToolServer(handle: ToolHandler): Promise<ToolServer> {
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      // Browsers always send Origin on cross-site requests; nothing legitimate here does.
      if (req.headers.origin) return reply(403, { ok: false, error: "browser requests are not accepted" });
      if (req.method !== "POST" || req.url !== "/internal/tool") return reply(404, { ok: false, error: "not found" });
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (!token) return reply(401, { ok: false, error: "missing token" });

      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) return reply(413, { ok: false, error: "request too large" });
        chunks.push(chunk as Buffer);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { tool?: unknown; args?: unknown };
      if (typeof body.tool !== "string") return reply(400, { ok: false, error: "tool must be a string" });
      const args = body.args && typeof body.args === "object" ? (body.args as Record<string, unknown>) : {};

      reply(200, { ok: true, result: await handle(token, body.tool, args) });
    } catch (error) {
      reply(200, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
