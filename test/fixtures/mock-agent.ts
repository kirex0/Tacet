/**
 * A scripted ACP agent for tests and for running the gateway without a real coding agent.
 * It streams text, makes one tool call that needs permission, and finishes.
 *
 * Two opt-in directives, found anywhere in the prompt text:
 * [mock:start-worker <task>]  instead of the usual turn, call worker_start on the "tacet-conductor"
 *                             MCP server from session/new, with the rest of that line as the brief,
 *                             and say the result (or the error).
 * [mock:write-notes]          when the "Write notes.md" permission is allowed, really write notes.md
 *                             in the session's working directory.
 *
 * MOCK_DELAY_MS  pause between steps (default 150)
 * MOCK_FAIL=1    exit mid-turn, to exercise crash handling
 * MOCK_MODES     "config" or "modes": announce session modes (default and auto) that way, and say on stderr which one is chosen
 */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { agent, ndJsonStream, PROTOCOL_VERSION, type McpServer } from "@agentclientprotocol/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const delay = Number(process.env.MOCK_DELAY_MS ?? 150);
const cancelled = new Set<string>();
const sessions = new Map<string, { cwd: string; mcpServers: McpServer[] }>();

/** Calls worker_start on the session's tacet-conductor server and returns the result text, or the error. */
async function startWorker(servers: McpServer[], task: string, brief: string): Promise<string> {
  const server = servers.find((s) => s.name === "tacet-conductor");
  if (!server || !("command" in server)) return "Error: this session was given no tacet-conductor MCP server.";
  const client = new Client({ name: "tacet-mock-agent", version: "0.0.1" });
  const env = { ...(process.env as Record<string, string>), ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) };
  try {
    await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env, stderr: "ignore" }));
    const result = await client.callTool({ name: "worker_start", arguments: { task, brief } });
    const text = (result.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("");
    return text;
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    await client.close().catch(() => {});
  }
}

const app = agent({ name: "tacet-mock-agent" })
  .onRequest("initialize", () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: false },
    agentInfo: { name: "tacet-mock-agent", version: "0.0.1" },
  }))
  .onRequest("session/new", ({ params }) => {
    const sessionId = randomUUID();
    sessions.set(sessionId, { cwd: params.cwd, mcpServers: params.mcpServers ?? [] });
    if (process.env.MOCK_MODES === "config") {
      return {
        sessionId,
        configOptions: [
          {
            id: "mode",
            name: "Mode",
            category: "mode",
            type: "select" as const,
            currentValue: "auto",
            options: [
              { value: "default", name: "Manual" },
              { value: "auto", name: "Auto" },
            ],
          },
        ],
      };
    }
    if (process.env.MOCK_MODES === "modes") {
      return {
        sessionId,
        modes: {
          currentModeId: "auto",
          availableModes: [
            { id: "default", name: "Manual" },
            { id: "auto", name: "Auto" },
          ],
        },
      };
    }
    return { sessionId };
  })
  .onRequest("session/set_config_option", ({ params }) => {
    console.error(`mock: config option ${params.configId} set to ${params.value}`);
    return { configOptions: [] };
  })
  .onRequest("session/set_mode", ({ params }) => {
    console.error(`mock: mode set to ${params.modeId}`);
    return {};
  })
  .onNotification("session/cancel", ({ params }) => {
    cancelled.add(params.sessionId);
  })
  .onRequest("session/prompt", async ({ params, client }) => {
    const { sessionId } = params;
    const first = params.prompt[0];
    const brief = first && first.type === "text" ? first.text : "";
    const all = params.prompt.map((block) => (block.type === "text" ? block.text : "")).join("\n");
    const session = sessions.get(sessionId);
    const say = (text: string) =>
      client.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      });
    const stopped = () => cancelled.has(sessionId);

    const start = /\[mock:start-worker ([^\s\[\]]+)\]([^\n]*)/.exec(all);
    if (start) {
      await say(`Starting a worker on ${start[1]}. `);
      await say(await startWorker(session?.mcpServers ?? [], start[1]!, start[2]!.trim()));
      return { stopReason: "end_turn" as const };
    }

    await say("Reading the brief. ");
    await sleep(delay);
    if (stopped()) return { stopReason: "cancelled" as const };

    await client.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "plan",
        entries: [
          { content: "Understand the task", priority: "high", status: "completed" },
          { content: "Write notes.md", priority: "medium", status: "in_progress" },
        ],
      },
    });
    await sleep(delay);

    if (process.env.MOCK_FAIL === "1") process.exit(3);

    const toolCallId = randomUUID();
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "tool_call", toolCallId, title: "Write notes.md", kind: "edit", status: "pending" },
    });
    const permission = await client.request("session/request_permission", {
      sessionId,
      toolCall: { toolCallId, title: "Write notes.md", kind: "edit" },
      options: [
        { optionId: "allow", name: "Allow once", kind: "allow_once" },
        { optionId: "always", name: "Always allow", kind: "allow_always" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });
    const allowed = permission.outcome.outcome === "selected" && permission.outcome.optionId !== "reject";
    if (allowed && session && all.includes("[mock:write-notes]")) {
      await writeFile(join(session.cwd, "notes.md"), "# Notes\n\nWritten by the mock agent.\n");
    }
    await sleep(delay);
    if (stopped()) return { stopReason: "cancelled" as const };

    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "tool_call_update", toolCallId, status: allowed ? "completed" : "failed" },
    });
    await say(allowed ? "Wrote the notes. " : "The write was not permitted. ");
    await sleep(delay);
    await say(`Done with: ${brief.slice(0, 60)}`);
    return { stopReason: "end_turn" as const };
  });

const connection = app.connect(
  ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
  ),
);
await connection.closed;
