import { client, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type { InitializeRequest, NewSessionRequest, SessionNotification } from "@agentclientprotocol/sdk";
import type { WorkerUpdate } from "../core/types.js";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "./adapter.js";

const CLIENT_INFO = { name: "tacet", version: "0.0.1" };

function textOf(content: unknown): string {
  if (content && typeof content === "object" && "type" in content && content.type === "text" && "text" in content) {
    return String(content.text);
  }
  return "";
}

/** Reduces an ACP `session/update` to the shapes the gateway stores and front ends render. */
export function normalizeUpdate(update: SessionNotification["update"]): WorkerUpdate {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      return { kind: "text", text: textOf(update.content) };
    case "agent_thought_chunk":
      return { kind: "thought", text: textOf(update.content) };
    case "tool_call":
    case "tool_call_update":
      return {
        kind: "tool",
        toolCallId: update.toolCallId,
        title: update.title ?? undefined,
        toolKind: update.kind ?? undefined,
        status: update.status ?? undefined,
      };
    case "plan":
      return {
        kind: "plan",
        entries: update.entries.map((entry) => ({ content: entry.content, status: entry.status })),
      };
    default:
      return { kind: "other", name: update.sessionUpdate };
  }
}

class ModelError extends Error {}

/** Drives any agent that speaks the Agent Client Protocol over stdio. */
export class AcpAdapter implements AgentAdapter {
  async start({ profile, cwd, runner, hooks, mcpServers = [], model }: StartSessionOptions): Promise<AgentSession> {
    const proc = await runner.start({
      command: profile.command,
      args: profile.args ?? [],
      cwd,
      env: profile.env,
    });
    const stderrTail: string[] = [];
    proc.onStderrLine((line) => {
      hooks.onLog(line);
      stderrTail.push(line);
      if (stderrTail.length > 5) stderrTail.shift();
    });

    const app = client({ name: "tacet" })
      .onNotification("session/update", ({ params }) => {
        hooks.onUpdate(normalizeUpdate(params.update));
      })
      .onRequest("session/request_permission", async ({ params }) => {
        const decision = await hooks.onPermission({
          toolCallId: params.toolCall.toolCallId,
          title: params.toolCall.title ?? undefined,
          toolKind: params.toolCall.kind ?? undefined,
          options: params.options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind })),
        });
        return decision.outcome === "selected"
          ? { outcome: { outcome: "selected" as const, optionId: decision.optionId } }
          : { outcome: { outcome: "cancelled" as const } };
      });

    const connection = app.connect(ndJsonStream(proc.stdin, proc.stdout));

    // If the process dies before or during the handshake, fail with its exit instead of hanging.
    const diedEarly = proc.exited.then(({ code, error }) => {
      throw new Error(
        error ? `could not start "${profile.command}": ${error.message}` : `agent exited with code ${code} during startup`,
      );
    });
    diedEarly.catch(() => {});

    let sessionId: string;
    let availableModels: string[] = [];
    let resume = false;
    let needsLogin = false;
    try {
      const initRequest: InitializeRequest = {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: CLIENT_INFO,
      };
      const init = await Promise.race([connection.agent.request("initialize", initRequest), diedEarly]);
      resume = Boolean(init.agentCapabilities?.loadSession);
      needsLogin = (init.authMethods?.length ?? 0) > 0;

      const sessionRequest: NewSessionRequest = {
        cwd,
        mcpServers: mcpServers.map((server) => ({
          name: server.name,
          command: server.command,
          args: server.args,
          env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
        })),
      };
      const session = await Promise.race([connection.agent.request("session/new", sessionRequest), diedEarly]);
      sessionId = session.sessionId;

      // Model choice is not in stable ACP yet; agents that offer one list it on the session response.
      const offered = (session as { models?: { availableModels?: Array<{ modelId: string }> } }).models;
      availableModels = offered?.availableModels?.map((m) => m.modelId) ?? [];
      if (model) {
        if (!availableModels.includes(model)) {
          const detail = availableModels.length ? `available: ${availableModels.join(", ")}` : "it offers no model choice";
          throw new ModelError(`${profile.agent} cannot run model "${model}" (${detail})`);
        }
        await Promise.race([connection.agent.request("session/set_model", { sessionId, modelId: model }), diedEarly]);
      }
    } catch (error) {
      connection.close();
      proc.kill();
      if (error instanceof ModelError) throw error;
      // The connection can report "closed" before the exit is observed; the exit says more.
      const exit = await proc.exited;
      const stderr = stderrTail.join(" ");
      let message = error instanceof Error ? error.message : String(error);
      if (exit.error || /not recognized|not found|ENOENT/i.test(stderr)) {
        message = `"${profile.command}" is not installed or not on PATH`;
      } else if (exit.code !== null && exit.code !== 0) {
        message = `agent exited with code ${exit.code} during startup${stderr ? `: ${stderr}` : ""}`;
      }
      throw new Error(needsLogin ? `${message} (the agent reports that it needs a login)` : message);
    }

    return {
      sessionId,
      capabilities: { resume, needsLogin },
      availableModels,
      exited: proc.exited,
      async prompt(text) {
        const response = await connection.agent.request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
        });
        return { stopReason: response.stopReason };
      },
      async cancel() {
        await connection.agent.notify("session/cancel", { sessionId });
      },
      async close() {
        connection.close();
        proc.kill();
        await proc.exited;
      },
    };
  }
}
