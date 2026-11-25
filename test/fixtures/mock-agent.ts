/**
 * A scripted ACP agent for tests and for running the gateway without a real coding agent.
 * It streams text, makes one tool call that needs permission, and finishes.
 *
 * MOCK_DELAY_MS  pause between steps (default 150)
 * MOCK_FAIL=1    exit mid-turn, to exercise crash handling
 * MOCK_MODES     "config" or "modes": announce session modes (default and auto) that way, and say on stderr which one is chosen
 */
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { agent, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";

const delay = Number(process.env.MOCK_DELAY_MS ?? 150);
const cancelled = new Set<string>();

const app = agent({ name: "tacet-mock-agent" })
  .onRequest("initialize", () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: false },
    agentInfo: { name: "tacet-mock-agent", version: "0.0.1" },
  }))
  .onRequest("session/new", () => {
    const sessionId = randomUUID();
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
    const say = (text: string) =>
      client.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      });
    const stopped = () => cancelled.has(sessionId);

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
