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
 * Scripted turns, for playing a worker, a reviewer or the conductor. A directive may name the role it is for, as
 * [mock@worker:...], [mock@reviewer:...] or [mock@conductor:...]; one without a role is for every session. A session is the
 * conductor when it was given a tacet-conductor server, a reviewer when its first prompt starts with "You are a reviewer",
 * else a worker. The role matters because a brief is passed on: a reviewer's brief quotes the worker's.
 * [mock:tool <server> <tool> <json object>]  call <tool> on the session's MCP server <server> with those arguments.
 *                                           Directives inside the JSON (in a brief, say) are its text, not this turn's.
 * [mock:write <path> <json string>]         write that text to <path> in the session's working directory.
 * [mock:next]                               the directives after it are kept for later: a later prompt with no
 *                                           directive for this session runs them instead of the usual turn.
 * A prompt with directives for this session runs them in order and ends the turn; directives come from the latest prompt.
 * With MOCK_LOG_DIR set, a conductor runs each directive once across all its sessions: the snapshot a new session is given
 * after a rollover or a restart quotes the human's earlier messages, and those must not be acted on again.
 *
 * MOCK_DELAY_MS  pause between steps (default 150)
 * MOCK_FAIL=1    exit mid-turn, to exercise crash handling
 * MOCK_MODES     "config" or "modes": announce session modes (default and auto) that way, and say on stderr which one is chosen
 * MOCK_COMMANDS  comma-separated workflow commands to announce when a session opens, such as "ai-sdlc"
 * MOCK_LOG_DIR   append one JSON line per prompt and per scripted step to <dir>/<pid>.jsonl, so a test can read what it was told
 * MOCK_PROFILE   a name written into each log line, to tell profiles apart
 * MOCK_RESUME=1  say it can load an earlier session; a loaded session remembers nothing of it, not even what [mock:next] kept
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { agent, ndJsonStream, PROTOCOL_VERSION, type McpServer } from "@agentclientprotocol/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const delay = Number(process.env.MOCK_DELAY_MS ?? 150);
const cancelled = new Set<string>();
type Role = "conductor" | "worker" | "reviewer";
type Step = { role?: Role; source: string } & ({ verb: "tool"; server: string; tool: string; args: Record<string, unknown> } | { verb: "write"; path: string; content: string } | { verb: "next" } | { verb: "bad"; error: string });
interface MockSession {
  cwd: string;
  mcpServers: McpServer[];
  role?: Role;
  turn: number;
  /** What [mock:next] kept for a later prompt with no directives. */
  later?: Step[];
}
const sessions = new Map<string, MockSession>();

const logDir = process.env.MOCK_LOG_DIR;
if (logDir) mkdirSync(logDir, { recursive: true });
function log(session: MockSession | undefined, entry: Record<string, unknown>): void {
  if (!logDir) return;
  const line = { at: new Date().toISOString(), pid: process.pid, profile: process.env.MOCK_PROFILE ?? null, cwd: session?.cwd, role: session?.role, turn: session?.turn, ...entry };
  appendFileSync(join(logDir, `${process.pid}.jsonl`), `${JSON.stringify(line)}\n`);
}

/** Calls a tool on one of the session's MCP servers and returns the result text, or the error. */
async function callTool(servers: McpServer[], name: string, tool: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const server = servers.find((s) => s.name === name);
  if (!server || !("command" in server)) return { text: `Error: this session was given no ${name} MCP server.`, isError: true };
  const client = new Client({ name: "tacet-mock-agent", version: "0.0.1" });
  const env = { ...(process.env as Record<string, string>), ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) };
  try {
    await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env, stderr: "ignore" }));
    const result = await client.callTool({ name: tool, arguments: args });
    const text = (result.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("");
    return { text, isError: result.isError === true };
  } catch (error) {
    return { text: `Error: ${error instanceof Error ? error.message : String(error)}`, isError: true };
  } finally {
    await client.close().catch(() => {});
  }
}

/** Calls worker_start on the session's tacet-conductor server and returns the result text, or the error. */
async function startWorker(servers: McpServer[], task: string, brief: string): Promise<string> {
  return (await callTool(servers, "tacet-conductor", "worker_start", { task, brief })).text;
}

/** The index just past the JSON value (object, array or string) that starts at `i`, or -1. */
function jsonEnd(text: string, i: number): number {
  let depth = 0;
  let inString = false;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (inString) {
      if (c === "\\") j++;
      else if (c === '"') {
        inString = false;
        if (depth === 0) return j + 1;
      }
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return -1;
}

/** Whether a conductor already ran this directive, in this session or an earlier one; marks it as run. Only with MOCK_LOG_DIR. */
function ranBefore(step: Step): boolean {
  if (!logDir) return false;
  const file = join(logDir, "conductor-ran.txt");
  const key = createHash("sha256").update(step.source).digest("hex");
  if (existsSync(file) && readFileSync(file, "utf8").split("\n").includes(key)) return true;
  appendFileSync(file, `${key}\n`);
  return false;
}

/** The scripted directives in a prompt, in order. A malformed one is a "bad" step that says what is wrong. */
function parseSteps(text: string): Step[] {
  const head = /\[mock(?:@(conductor|worker|reviewer))?:(tool|write|next)(?=[\s\]])/g;
  const steps: Step[] = [];
  for (let found = head.exec(text); found; found = head.exec(text)) {
    const role = found[1] as Role | undefined;
    let at = head.lastIndex;
    const token = (): string => {
      while (/\s/.test(text[at] ?? "")) at++;
      const start = at;
      while (at < text.length && !/[\s\]]/.test(text[at]!)) at++;
      return text.slice(start, at);
    };
    const json = (): unknown => {
      while (/\s/.test(text[at] ?? "")) at++;
      const end = jsonEnd(text, at);
      if (end < 0) throw new Error("its JSON does not end");
      const value: unknown = JSON.parse(text.slice(at, end));
      at = end;
      return value;
    };
    try {
      let step: Step;
      if (found[2] === "next") step = { role, source: "", verb: "next" };
      else if (found[2] === "write") {
        const path = token();
        const content = json();
        if (!path || typeof content !== "string") throw new Error("it needs a path and a JSON string");
        step = { role, source: "", verb: "write", path, content };
      } else {
        const server = token();
        const tool = token();
        const args = json();
        if (!server || !tool || typeof args !== "object" || args === null || Array.isArray(args)) throw new Error("it needs a server, a tool and a JSON object");
        step = { role, source: "", verb: "tool", server, tool, args: args as Record<string, unknown> };
      }
      while (/\s/.test(text[at] ?? "")) at++;
      if (text[at] !== "]") throw new Error('it does not end with "]"');
      steps.push({ ...step, source: text.slice(found.index, at + 1) });
      head.lastIndex = at + 1;
    } catch (error) {
      steps.push({ role, source: found[0], verb: "bad", error: `${found[0]}: ${(error as Error).message}` });
    }
  }
  return steps;
}

const app = agent({ name: "tacet-mock-agent" })
  .onRequest("initialize", () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: process.env.MOCK_RESUME === "1" },
    agentInfo: { name: "tacet-mock-agent", version: "0.0.1" },
  }))
  .onRequest("session/new", ({ params, client }) => {
    const sessionId = randomUUID();
    sessions.set(sessionId, { cwd: params.cwd, mcpServers: params.mcpServers ?? [], turn: 0 });
    const commands = (process.env.MOCK_COMMANDS ?? "").split(",").map((c) => c.trim()).filter(Boolean);
    if (commands.length > 0) {
      // After the answer, as an agent announces them once the session is open.
      setTimeout(() => {
        void client.notify("session/update", {
          sessionId,
          update: { sessionUpdate: "available_commands_update", availableCommands: commands.map((name) => ({ name, description: `The ${name} workflow` })) },
        });
      }, 20);
    }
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
  .onRequest("session/load", ({ params }) => {
    sessions.set(params.sessionId, { cwd: params.cwd, mcpServers: params.mcpServers ?? [], turn: 0 });
    return {};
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

    if (session) {
      session.turn++;
      session.role ??= session.mcpServers.some((s) => s.name === "tacet-conductor") ? "conductor" : all.startsWith("You are a reviewer") ? "reviewer" : "worker";
      log(session, { event: "prompt", sessionId, text: all });
      const mine = parseSteps(all).filter((step) => (!step.role || step.role === session.role) && !(session.role === "conductor" && step.verb !== "next" && ranBefore(step)));
      const split = mine.findIndex((step) => step.verb === "next");
      if (split >= 0) session.later = mine.slice(split + 1);
      const now = split >= 0 ? mine.slice(0, split) : mine;
      // A prompt with no directive for this session runs what an earlier one kept, if anything was kept.
      const script = mine.length > 0 ? now : !/\[mock:start-worker /.test(all) ? session.later : undefined;
      if (script) {
        for (const step of script) {
          if (stopped()) return { stopReason: "cancelled" as const };
          await sleep(delay);
          if (step.verb === "bad") {
            log(session, { event: "bad", error: step.error });
            await say(`Could not read a directive (${step.error}). `);
          } else if (step.verb === "write") {
            const file = join(session.cwd, step.path);
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, step.content);
            const toolCallId = randomUUID();
            await client.notify("session/update", {
              sessionId,
              update: { sessionUpdate: "tool_call", toolCallId, title: `Write ${step.path}`, kind: "edit", status: "completed", locations: [{ path: file }] },
            });
            log(session, { event: "write", path: step.path });
            await say(`Wrote ${step.path}. `);
          } else if (step.verb === "tool") {
            const result = await callTool(session.mcpServers, step.server, step.tool, step.args);
            log(session, { event: "tool", server: step.server, tool: step.tool, args: step.args, result: result.text, isError: result.isError });
            await say(`Called ${step.tool}${result.isError ? ", which failed" : ""}. `);
          }
        }
        return { stopReason: "end_turn" as const };
      }
    }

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
