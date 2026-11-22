/**
 * Offers one of the human's MCP servers to an agent, with the server's own tool names.
 * It holds no state: the tool list is fetched once at startup and every call is forwarded to the
 * gateway's loopback endpoint, where the token decides who is asking.
 *
 * TACET_URL, TACET_TOKEN  where and how to reach the gateway
 * TACET_MCP_SERVER        which server's tools to offer
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";

const url = process.env.TACET_URL;
const token = process.env.TACET_TOKEN;
const name = process.env.TACET_MCP_SERVER;
if (!url || !token || !name) {
  console.error("tacet mcp forward: TACET_URL, TACET_TOKEN and TACET_MCP_SERVER must be set");
  process.exit(2);
}
const headers = { authorization: `Bearer ${token}` };

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

/** A server that cannot be reached or is not ready offers no tools; the gateway tells the agent why in its next message. */
async function fetchTools(): Promise<Tool[]> {
  try {
    const response = await fetch(`${url}/internal/tools?server=${encodeURIComponent(name!)}`, { headers });
    const body = (await response.json()) as { ok: boolean; tools?: Tool[]; error?: string };
    if (!body.ok) {
      console.error(`tacet mcp forward: ${name}: ${body.error}`);
      return [];
    }
    return body.tools ?? [];
  } catch (error) {
    console.error(`tacet mcp forward: could not reach the Tacet gateway (${error instanceof Error ? error.message : String(error)})`);
    return [];
  }
}

async function forward(tool: string, args: Record<string, unknown>): Promise<CallToolResult> {
  try {
    const response = await fetch(`${url}/internal/tool`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ tool: "mcp.call", args: { server: name, name: tool, arguments: args } }),
    });
    const body = (await response.json()) as { ok: boolean; result?: CallToolResult; error?: string };
    // The gateway answers with the server's own result; it is passed on as it came.
    return body.ok && body.result ? body.result : errorResult(`Error: ${body.error ?? "the Tacet gateway gave no result"}`);
  } catch (error) {
    return errorResult(`Error: could not reach the Tacet gateway (${error instanceof Error ? error.message : String(error)})`);
  }
}

const tools = await fetchTools();
const server = new Server({ name: name!, version: "0.0.1" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (request) => forward(request.params.name, (request.params.arguments ?? {}) as Record<string, unknown>));
await server.connect(new StdioServerTransport());
