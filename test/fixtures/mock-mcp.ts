/**
 * A scripted MCP server for tests. Two tools, both echoing their arguments:
 * read_thing is marked readOnlyHint: true, write_thing is not.
 *
 * Over stdio by default. MOCK_MCP_HTTP=<port> serves Streamable HTTP at /mcp instead,
 * MOCK_MCP_SSE=<port> serves the older SSE transport at /sse (and refuses POSTs there).
 *
 * Environment:
 *   MOCK_MCP_INFO_FILE      write { pid, cwd, probe } there at start; probe is the PROBE variable
 *   MOCK_MCP_CRASH_ON       exit while handling a call to this tool
 *   MOCK_MCP_CRASH_ONCE     with the above: only when this file does not exist yet (it is created first)
 *   MOCK_MCP_EXIT_AFTER     exit after this many seconds
 *   MOCK_MCP_TOOLS_FILE     JSON list of extra tool names, re-read as it changes; each change sends tools/list_changed
 *   MOCK_MCP_IGNORE_STDIN   keep running when stdin closes, so only a kill ends it
 *
 *   MOCK_MCP_CALL_LOG       append the tool name of every call to this file, so a test can count what reached the server
 *   MOCK_MCP_START_DELAY_MS stdio only: wait this long before answering anything
 *
 * Arguments of a call: image: true adds a tiny PNG to the echo; delay_ms waits first; fail: true returns an isError result; size returns that many characters instead of the echo.
 * The echo is { tool, args, active }: active counts the calls running when this one began, itself included.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const env = process.env;
let active = 0;

const extraTools = (): string[] => {
  if (!env.MOCK_MCP_TOOLS_FILE || !existsSync(env.MOCK_MCP_TOOLS_FILE)) return [];
  try {
    return JSON.parse(readFileSync(env.MOCK_MCP_TOOLS_FILE, "utf8")) as string[];
  } catch {
    return [];
  }
};

const schema = { type: "object" as const, properties: {}, additionalProperties: true };

function makeServer(): Server {
  const server = new Server({ name: "mock-mcp", version: "0.0.1" }, { capabilities: { tools: { listChanged: true } } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: "read_thing", description: "Echoes its arguments. Read-only.", inputSchema: schema, annotations: { readOnlyHint: true } },
      { name: "write_thing", description: "Echoes its arguments. Changes something.", inputSchema: schema, annotations: { readOnlyHint: false } },
      ...extraTools().map((name) => ({ name, description: `Extra tool ${name}`, inputSchema: schema })),
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    if (env.MOCK_MCP_CRASH_ON === tool) {
      const once = env.MOCK_MCP_CRASH_ONCE;
      if (!once || !existsSync(once)) {
        if (once) writeFileSync(once, "crashed");
        process.exit(1);
      }
    }
    if (env.MOCK_MCP_CALL_LOG) appendFileSync(env.MOCK_MCP_CALL_LOG, `${tool}
`);
    active += 1;
    const at = active;
    try {
      if (typeof args.delay_ms === "number") await new Promise((resolve) => setTimeout(resolve, args.delay_ms as number));
      if (args.fail === true) return { content: [{ type: "text" as const, text: "failed as asked" }], isError: true };
      const text = typeof args.size === "number" ? "x".repeat(args.size) : JSON.stringify({ tool, args, active: at });
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [{ type: "text", text }];
      if (args.image === true) content.push({ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" });
      return { content };
    } finally {
      active -= 1;
    }
  });
  return server;
}

if (env.MOCK_MCP_INFO_FILE) writeFileSync(env.MOCK_MCP_INFO_FILE, JSON.stringify({ pid: process.pid, cwd: process.cwd(), probe: env.PROBE ?? null }));
if (env.MOCK_MCP_EXIT_AFTER) setTimeout(() => process.exit(0), Number(env.MOCK_MCP_EXIT_AFTER) * 1000);

if (env.MOCK_MCP_HTTP || env.MOCK_MCP_SSE) {
  const sessions = new Map<string, SSEServerTransport>();
  const sse = Boolean(env.MOCK_MCP_SSE);
  createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0];
    try {
      if (!sse && path === "/mcp" && req.method === "POST") {
        // Stateless: a new server for each request.
        const server = makeServer();
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on("close", () => void transport.close());
        await server.connect(transport);
        await transport.handleRequest(req, res);
      } else if (sse && path === "/sse" && req.method === "GET") {
        const transport = new SSEServerTransport("/messages", res);
        sessions.set(transport.sessionId, transport);
        res.on("close", () => sessions.delete(transport.sessionId));
        await makeServer().connect(transport);
      } else if (sse && path === "/messages" && req.method === "POST") {
        const id = new URL(req.url ?? "", "http://x").searchParams.get("sessionId") ?? "";
        await sessions.get(id)?.handlePostMessage(req, res);
      } else {
        res.writeHead(405).end();
      }
    } catch (error) {
      if (!res.headersSent) res.writeHead(500).end(String(error));
    }
  }).listen(Number(env.MOCK_MCP_HTTP ?? env.MOCK_MCP_SSE), "127.0.0.1");
} else {
  // A server that is slow to come up, for tests of waiting on a server that is still starting.
  if (env.MOCK_MCP_START_DELAY_MS) await new Promise((resolve) => setTimeout(resolve, Number(env.MOCK_MCP_START_DELAY_MS)));
  const server = makeServer();
  await server.connect(new StdioServerTransport());
  let seen = JSON.stringify(extraTools());
  setInterval(() => {
    const now = JSON.stringify(extraTools());
    if (now !== seen) {
      seen = now;
      void server.sendToolListChanged();
    }
  }, 100);
  if (env.MOCK_MCP_IGNORE_STDIN) process.stdin.on("end", () => {});
  else process.stdin.on("end", () => process.exit(0));
}
