/**
 * The MCP server the gateway injects into every agent session.
 * It holds no state: each tool call is forwarded to the gateway's loopback endpoint,
 * and the token decides who the caller is and what it may do.
 *
 * TACET_URL, TACET_TOKEN  where and how to reach the gateway
 * TACET_ROLE              "conductor" or "worker": which tools to offer
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const url = process.env.TACET_URL;
const token = process.env.TACET_TOKEN;
const role = process.env.TACET_ROLE;
if (!url || !token || (role !== "conductor" && role !== "worker")) {
  console.error("tacet mcp server: TACET_URL, TACET_TOKEN and TACET_ROLE must be set");
  process.exit(2);
}

async function call(tool: string, args: Record<string, unknown>) {
  let text: string;
  let isError = false;
  try {
    const response = await fetch(`${url}/internal/tool`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ tool, args }),
    });
    const body = (await response.json()) as { ok: boolean; result?: unknown; error?: string };
    isError = !body.ok;
    text = body.ok ? JSON.stringify(body.result, null, 2) : `Error: ${body.error}`;
  } catch (error) {
    isError = true;
    text = `Error: could not reach the Tacet gateway (${error instanceof Error ? error.message : String(error)})`;
  }
  return { content: [{ type: "text" as const, text }], isError };
}

const server = new McpServer({ name: `tacet-${role}`, version: "0.0.1" });

if (role === "conductor") {
  server.registerTool(
    "worker_start",
    {
      description:
        "Start a worker agent on a task. Returns at once with a worker_id; the worker's report arrives later as a new message. The brief must stand alone: the worker sees nothing of the chat.",
      inputSchema: {
        task: z.string().describe("Short task id or title, e.g. a ticket key"),
        brief: z.string().describe("Complete instructions for the worker"),
        profile: z.string().optional().describe("Agent profile to use; omit for the default"),
      },
    },
    (args) => call("worker_start", args),
  );
  server.registerTool(
    "worker_list",
    { description: "List every worker with its task, state and latest report, plus the available agent profiles.", inputSchema: {} },
    () => call("worker_list", {}),
  );
  server.registerTool(
    "worker_read",
    {
      description: "Read one worker's state, latest report, recent output and recent tool calls.",
      inputSchema: { worker_id: z.string() },
    },
    (args) => call("worker_read", args),
  );
  server.registerTool(
    "worker_send",
    {
      description: "Send a follow-up message to a worker. It is delivered as the worker's next turn.",
      inputSchema: { worker_id: z.string(), message: z.string() },
    },
    (args) => call("worker_send", args),
  );
  server.registerTool(
    "worker_stop",
    {
      description: "Stop a worker and close its session. Use this when its task is finished or no longer wanted.",
      inputSchema: { worker_id: z.string() },
    },
    (args) => call("worker_stop", args),
  );
} else {
  server.registerTool(
    "report",
    {
      description:
        'Report to the conductor. Call once with status "done" or "blocked" when you finish or cannot continue, then end your turn. Status "progress" is for interim notes.',
      inputSchema: {
        summary: z.string().describe("What you did and found, in a few sentences"),
        status: z.enum(["done", "blocked", "progress"]).optional(),
      },
    },
    (args) => call("report", args),
  );
}

await server.connect(new StdioServerTransport());
