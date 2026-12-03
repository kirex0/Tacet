import { client, ndJsonStream, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";
import type { InitializeRequest, LoadSessionRequest, NewSessionRequest, SessionNotification } from "@agentclientprotocol/sdk";
import { setTimeout as delay } from "node:timers/promises";
import { classifyFailure } from "../agents/health.js";
import type { ModelChoice, WorkerUpdate } from "../core/types.js";
import { resolveModel } from "../models.js";
import type { AgentAdapter, AgentCommand, AgentQuestion, AgentQuestionField, AgentSession, StartSessionOptions } from "./adapter.js";

const CLIENT_INFO = { name: "tacet", version: "0.0.1" };

function textOf(content: unknown): string {
  if (content && typeof content === "object" && "type" in content && content.type === "text" && "text" in content) {
    return String(content.text);
  }
  return "";
}

/**
 * The files a tool call says it touches. A diff in its content means it wrote, so those paths are the answer;
 * otherwise the locations it names, which a read has too, so the gateway decides from the call's kind.
 */
function touchedBy(update: { locations?: Array<{ path?: unknown }> | null; content?: Array<{ type?: unknown; path?: unknown }> | null }): { paths?: string[]; wrote?: true } {
  const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
  const diffs = (update.content ?? []).flatMap((entry) => (entry?.type === "diff" && text(entry.path) ? [text(entry.path)!] : []));
  if (diffs.length > 0) return { paths: [...new Set(diffs)], wrote: true };
  const located = (update.locations ?? []).flatMap((location) => (text(location?.path) ? [text(location.path)!] : []));
  return located.length > 0 ? { paths: [...new Set(located)] } : {};
}

/** How much of a command's output a tool update carries: its tail, for the worker's recent steps. Every update is stored. */
const OUTPUT_LINES = 40;
const OUTPUT_CHARS = 4000;
/** How much of a command line and its description a tool update carries: enough to read, not a whole heredoc. */
export const COMMAND_CHARS = 4000;
export const DESCRIPTION_CHARS = 300;

function tailOf(text: string): string | undefined {
  const lines = text.replace(/\s+$/, "").split("\n");
  const tail = lines.slice(-OUTPUT_LINES).join("\n");
  const cut = tail.length > OUTPUT_CHARS ? tail.slice(-OUTPUT_CHARS) : tail;
  return cut.trim() ? cut : undefined;
}

/**
 * What a shell call says about itself: the command line and the agent's description of it from its input,
 * the tail of its output and its exit code from the result. Agents shape these differently: claude-agent-acp
 * sends the output as a ```console block in the content to a client without a terminal, others in `rawOutput`.
 */
function commandOf(update: {
  kind?: string | null;
  status?: string | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: Array<{ type?: unknown; content?: unknown }> | null;
  _meta?: unknown;
}): { command?: string; commandTruncated?: true; description?: string; output?: string; exitCode?: number } {
  const input = (update.rawInput && typeof update.rawInput === "object" ? update.rawInput : {}) as Record<string, unknown>;
  const raw = input.command;
  const whole = typeof raw === "string" ? raw : Array.isArray(raw) && raw.every((part) => typeof part === "string") ? raw.join(" ") : undefined;
  // A result update often carries neither the kind nor the input, so a console block or an exit marks a shell result too.
  const exit = (update._meta as { terminal_exit?: { exit_code?: unknown } } | undefined)?.terminal_exit?.exit_code;
  const consoleBlock = (update.content ?? []).some((entry) => entry?.type === "content" && textOf(entry.content).startsWith("```console\n"));
  if (update.kind !== "execute" && whole === undefined && !consoleBlock && exit === undefined) return {};
  // Every update is stored as an event, so the command keeps its start and the description is shortened.
  const command = whole === undefined ? undefined : whole.slice(0, COMMAND_CHARS);
  const said = typeof input.description === "string" ? input.description : typeof input.command_description === "string" ? input.command_description : undefined;
  const description = said === undefined || said.length <= DESCRIPTION_CHARS ? said : `${said.slice(0, DESCRIPTION_CHARS - 1)}…`;
  const finished = update.status === "completed" || update.status === "failed";

  let output: string | undefined;
  for (const entry of update.content ?? []) {
    if (entry?.type !== "content") continue;
    const text = textOf(entry.content);
    const fenced = /^```[\w-]*\n([\s\S]*?)\n?```\s*$/.exec(text);
    // Unfenced text before the result is the agent's description, not output.
    if (fenced) output = fenced[1];
    else if (finished && text) output = text;
  }
  const rawOut = update.rawOutput;
  let exitCode: number | undefined;
  if (typeof rawOut === "string") output ??= rawOut;
  else if (rawOut && typeof rawOut === "object") {
    const fields = rawOut as Record<string, unknown>;
    const text = (key: string) => (typeof fields[key] === "string" && fields[key] ? (fields[key] as string) : undefined);
    // codex's aggregated and formatted output already hold stdout and stderr together: take the first one present.
    const streams = [text("stdout"), text("stderr")].filter(Boolean).join("\n");
    output ??= text("aggregated_output") ?? text("formatted_output") ?? text("output") ?? (streams || undefined);
    const code = fields.exit_code ?? fields.exitCode;
    if (typeof code === "number") exitCode = code;
  }
  if (typeof exit === "number") exitCode = exit;
  // Claude Code starts the text of a command that exited with a failing code with "Exit code N". In a completed call the same words are real output.
  if (exitCode === undefined && output && update.status === "failed") {
    const named = /^Exit code (\d+)(?:\n|$)/.exec(output);
    if (named) {
      exitCode = Number(named[1]);
      output = output.slice(named[0].length);
    }
  }
  const tail = output === undefined ? undefined : tailOf(output);
  return {
    ...(command !== undefined ? { command } : {}),
    ...(whole !== undefined && whole.length > COMMAND_CHARS ? { commandTruncated: true as const } : {}),
    ...(description ? { description } : {}),
    ...(tail !== undefined ? { output: tail } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
}

/** Reduces an ACP `session/update` to the shapes the gateway stores and front ends render. */
export function normalizeUpdate(update: SessionNotification["update"]): WorkerUpdate {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      return { kind: "text", text: textOf(update.content) };
    case "agent_thought_chunk":
      return { kind: "thought", text: textOf(update.content) };
    case "tool_call":
    case "tool_call_update": {
      const touched = touchedBy(update);
      const shell = commandOf(update);
      // A shell call with no command in its input is shown by its title: when that was cut, the step says so too.
      const titleCut = typeof update.title === "string" && update.title.length > COMMAND_CHARS && shell.command === undefined && update.kind === "execute";
      return {
        kind: "tool",
        toolCallId: update.toolCallId,
        // claude-agent-acp titles a shell call with its whole command line, so the title is capped like the command.
        title: update.title === undefined || update.title === null ? undefined : update.title.slice(0, COMMAND_CHARS),
        toolKind: update.kind ?? undefined,
        status: update.status ?? undefined,
        input: update.rawInput === undefined || update.rawInput === null ? undefined : JSON.stringify(update.rawInput).slice(0, 400),
        ...touched,
        ...shell,
        ...(titleCut ? { commandTruncated: true as const } : {}),
      };
    }
    case "usage_update":
      return {
        kind: "usage",
        usage: {
          contextUsed: update.used,
          contextSize: update.size,
          cost: update.cost ? { amount: update.cost.amount, currency: update.cost.currency } : undefined,
        },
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

/** How long to wait for an agent that announces its models after the session opens. */
const MODELS_WAIT_MS = 3000;

/**
 * Reads an agent's model list out of a new-session response or a later configuration update.
 * Agents expose model choice in one of two ways: a session config option in the "model" category
 * (flat, or grouped by provider), or the older `models` list with its own set_model method.
 * Returns undefined when the message says nothing about models, so a known list is not wiped by it.
 */
export function readModels(shape: unknown): { optionId?: string; models: ModelChoice[] } | undefined {
  const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const source = (shape ?? {}) as {
    models?: { availableModels?: Array<{ modelId?: unknown; name?: unknown; description?: unknown }> } | null;
    configOptions?: Array<{ id?: unknown; category?: unknown; options?: unknown }> | null;
  };
  const option = source.configOptions?.find((o) => o.category === "model" || o.id === "model");
  if (option) {
    const models: ModelChoice[] = [];
    const add = (entry: { value?: unknown; name?: unknown; description?: unknown }, group?: string) => {
      const id = text(entry.value);
      if (!id || models.some((m) => m.id === id)) return;
      const name = text(entry.name);
      // A name that only repeats the id tells the human nothing.
      models.push({ id, name: name && name !== id ? name : undefined, description: text(entry.description), group });
    };
    for (const entry of Array.isArray(option.options) ? (option.options as Array<Record<string, unknown>>) : []) {
      // A group has its own list; anything else is a single choice.
      if (Array.isArray(entry.options)) for (const inner of entry.options as Array<Record<string, unknown>>) add(inner, text(entry.name) ?? text(entry.group));
      else add(entry);
    }
    return { optionId: text(option.id) ?? "model", models };
  }
  const listed = source.models?.availableModels;
  if (Array.isArray(listed)) {
    const models: ModelChoice[] = [];
    for (const entry of listed) {
      const id = text(entry.modelId);
      if (!id || models.some((m) => m.id === id)) continue;
      const name = text(entry.name);
      models.push({ id, name: name && name !== id ? name : undefined, description: text(entry.description) });
    }
    return { models };
  }
  return undefined;
}

/**
 * Reads an agent's session modes out of a new-session response, the way readModels reads models: a config option in the
 * "mode" category (the value ids are the modes), or the older `modes` list with its own set_mode method.
 * Returns undefined when the message says nothing about modes.
 */
export function readModes(shape: unknown): { optionId?: string; current?: string; modes: string[] } | undefined {
  const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const source = (shape ?? {}) as {
    modes?: { currentModeId?: unknown; availableModes?: Array<{ id?: unknown }> } | null;
    configOptions?: Array<{ id?: unknown; category?: unknown; currentValue?: unknown; options?: unknown }> | null;
  };
  const option = source.configOptions?.find((o) => o.category === "mode" || o.id === "mode");
  if (option) {
    const modes: string[] = [];
    const add = (entry: { value?: unknown }) => {
      const id = text(entry.value);
      if (id && !modes.includes(id)) modes.push(id);
    };
    for (const entry of Array.isArray(option.options) ? (option.options as Array<Record<string, unknown>>) : []) {
      if (Array.isArray(entry.options)) for (const inner of entry.options as Array<Record<string, unknown>>) add(inner);
      else add(entry);
    }
    return { optionId: text(option.id) ?? "mode", current: text(option.currentValue), modes };
  }
  const listed = source.modes?.availableModes;
  if (Array.isArray(listed)) {
    const modes: string[] = [];
    for (const entry of listed) {
      const id = text(entry?.id);
      if (id && !modes.includes(id)) modes.push(id);
    }
    return { current: text(source.modes?.currentModeId), modes };
  }
  return undefined;
}

type SchemaOption = { const?: unknown; title?: unknown; description?: unknown };
type SchemaProperty = { type?: unknown; title?: unknown; description?: unknown; oneOf?: SchemaOption[]; enum?: unknown[]; items?: { anyOf?: SchemaOption[]; enum?: unknown[] } };

const asText = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

/**
 * Reads an ACP form elicitation into plain questions. Each property is one question;
 * a `<key>_custom` property beside it is that question's free-text box, not a question of its own.
 */
export function readFormQuestion(message: string, schema: unknown): AgentQuestion {
  const properties = ((schema as { properties?: Record<string, SchemaProperty> } | undefined)?.properties ?? {}) as Record<string, SchemaProperty>;
  const fields: AgentQuestionField[] = [];
  for (const [key, property] of Object.entries(properties)) {
    if (key.endsWith("_custom") && key.slice(0, -"_custom".length) in properties) continue;
    const multiple = property.type === "array";
    const choices: SchemaOption[] | undefined = multiple ? (property.items?.anyOf ?? property.items?.enum?.map((value) => ({ const: value }))) : (property.oneOf ?? property.enum?.map((value) => ({ const: value })));
    const options = (choices ?? []).flatMap((option) => {
      const value = asText(option.const);
      return value ? [{ value, label: asText(option.title) ?? value, description: asText(option.description) }] : [];
    });
    fields.push({
      key,
      title: asText(property.title),
      description: asText(property.description),
      options,
      multiple,
      customKey: `${key}_custom` in properties ? `${key}_custom` : undefined,
    });
  }
  return { message, fields };
}

/**
 * Whether a failed start means the command itself is missing. Only a failed spawn or the shell saying so counts:
 * a bare "not found" in stderr can be the agent's own error (a missing native binary, a missing file).
 */
export function commandMissing(spawnFailed: boolean, stderr: string): boolean {
  return spawnFailed || /is not recognized as an internal or external command|: command not found/i.test(stderr) || (/ENOENT/.test(stderr) && /spawn/i.test(stderr));
}

/**
 * An RPC error's message is often only "Internal error"; the agent's actual reason travels in `data`.
 * Used for startup and prompt failures alike, so the human sees why.
 */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof RequestError) || error.data === undefined || error.data === null) return message;
  const data: unknown = error.data;
  const details = typeof data === "string" ? data
    : typeof (data as { details?: unknown }).details === "string" && (data as { details: string }).details.trim() ? (data as { details: string }).details
    : JSON.stringify(data)?.slice(0, 500);
  return details?.trim() && !message.includes(details.trim()) ? `${message}: ${details.trim()}` : message;
}

/** Drives any agent that speaks the Agent Client Protocol over stdio. */
export class AcpAdapter implements AgentAdapter {
  async start({ profile, cwd, runner, hooks, mcpServers = [], model, modelRequest, mode, resumeSessionId, awaitModels }: StartSessionOptions): Promise<AgentSession> {
    const proc = await runner.start({
      command: profile.command,
      args: profile.args ?? [],
      cwd,
      env: profile.env,
    });
    const commands: AgentCommand[] = [];
    // These two arrays are handed to the caller and updated in place, so a list that arrives late is still seen.
    const models: ModelChoice[] = [];
    const availableModels: string[] = [];
    // Set when the agent uses a config option for its model; unset means the older set_model call.
    let modelOption: string | undefined;
    const takeModels = (shape: unknown): boolean => {
      const found = readModels(shape);
      if (!found) return false;
      modelOption = found.optionId;
      models.splice(0, models.length, ...found.models);
      availableModels.splice(0, availableModels.length, ...found.models.map((m) => m.id));
      return true;
    };
    let replaying = false;
    const stderrTail: string[] = [];
    let starting = true;
    proc.onStderrLine((line) => {
      hooks.onLog(line);
      if (!starting || /^\[session\/create\]\s+phase=/.test(line.trim())) return;
      stderrTail.push(line.slice(-OUTPUT_CHARS));
      if (stderrTail.length > OUTPUT_LINES) stderrTail.shift();
    });

    const app = client({ name: "tacet" })
      .onNotification("session/update", ({ params }) => {
        const update = params.update as { sessionUpdate: string; availableCommands?: Array<{ name?: unknown; description?: unknown }> };
        // Kiro, for one, sometimes sends its model list here a moment after the session opens, not with it.
        if (update.sessionUpdate === "config_option_update" && takeModels(update)) hooks.onModels?.(models.map((m) => ({ ...m })));
        // Loading an earlier session replays its whole history; none of that is news.
        if (replaying) return;
        if (update.sessionUpdate === "available_commands_update") {
          // Each announcement is the whole list, so it replaces what was known.
          commands.length = 0;
          for (const command of update.availableCommands ?? []) {
            const name = asText(command.name);
            if (name) commands.push({ name, description: asText(command.description) });
          }
        }
        hooks.onUpdate(normalizeUpdate(params.update));
      })
      .onRequest("elicitation/create", async ({ params }) => {
        const request = params as { mode?: string; message?: string; requestedSchema?: unknown };
        // Only forms are advertised. Anything else is declined, not guessed at.
        if (request.mode !== "form") return { action: "decline" as const };
        const answer = await hooks.onQuestion(readFormQuestion(request.message ?? "", request.requestedSchema));
        return answer.action === "accept" ? { action: "accept" as const, content: answer.content } : { action: "cancel" as const };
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
    let spontaneousExit: Awaited<typeof proc.exited> | undefined;
    const diedEarly = proc.exited.then((exit) => {
      spontaneousExit = exit;
      const { code, error } = exit;
      throw new Error(
        error ? `could not start "${profile.command}": ${error.message}` : `agent exited with code ${code} during startup`,
      );
    });
    diedEarly.catch(() => {});
    let sessionId: string;
    let resume = false;
    // What the agent is in once start is done; stays unset for an agent that announces no modes.
    let currentMode: string | undefined;
    const selectModel = (id: string): Promise<unknown> =>
      modelOption
        ? connection.agent.request("session/set_config_option", { sessionId, configId: modelOption, value: id })
        : connection.agent.request("session/set_model", { sessionId, modelId: id });
    const needsLogin = false;
    let stage = "initialization";
    try {
      const initRequest: InitializeRequest = {
        protocolVersion: PROTOCOL_VERSION,
        // Advertising form elicitation lets an agent's own question prompt reach the human through Tacet.
        clientCapabilities: { elicitation: { form: {} } },
        clientInfo: CLIENT_INFO,
      };
      const init = await Promise.race([connection.agent.request("initialize", initRequest), diedEarly]);
      resume = Boolean(init.agentCapabilities?.loadSession);
      // authMethods lists how one could sign in; agents send it when already signed in too.
      // Whether a login is actually missing only shows when a session or prompt is refused.

      const sessionRequest: NewSessionRequest = {
        cwd,
        mcpServers: mcpServers.map((server) => ({
          name: server.name,
          command: server.command,
          args: server.args,
          env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
        })),
      };
      let session: unknown;
      stage = resumeSessionId ? "session resumption" : "session creation";
      if (resumeSessionId) {
        if (!resume) throw new ModelError(`${profile.agent} cannot resume an earlier session`);
        replaying = true;
        const loadRequest: LoadSessionRequest = { ...sessionRequest, sessionId: resumeSessionId };
        session = (await Promise.race([connection.agent.request("session/load", loadRequest), diedEarly])) ?? {};
        replaying = false;
        sessionId = resumeSessionId;
      } else {
        const created = await Promise.race([connection.agent.request("session/new", sessionRequest), diedEarly]);
        session = created;
        sessionId = created.sessionId;
      }

      // Before the model: the mode is what makes the agent's permission requests reach Tacet, so it comes first.
      const modes = readModes(session);
      currentMode = modes?.current;
      stage = "mode selection";
      if (mode && mode !== modes?.current) {
        try {
          if (modes?.optionId && modes.modes.includes(mode)) {
            await Promise.race([connection.agent.request("session/set_config_option", { sessionId, configId: modes.optionId, value: mode }), diedEarly]);
            currentMode = mode;
          } else if (!modes?.optionId && modes?.modes.includes(mode)) {
            await Promise.race([connection.agent.request("session/set_mode", { sessionId, modeId: mode }), diedEarly]);
            currentMode = mode;
          } else {
            hooks.onLog(`tacet: ${profile.agent} does not offer session mode "${mode}"; its own mode stays`);
          }
        } catch (error) {
          // An agent that died is the start's failure; a refused mode is only worth a line.
          if (spontaneousExit || classifyFailure(String(error)) === "login" ||
              (error instanceof RequestError && error.code === -32000) ||
              /connection closed|EPIPE/i.test(String(error))) throw error;
          hooks.onLog(`tacet: ${profile.agent} does not offer session mode "${mode}"; its own mode stays`);
        }
      }

      takeModels(session);
      stage = "model selection";
      // The list may still be on its way. Wait for it only when it is needed: to select a model, or to read the list.
      if (availableModels.length === 0 && (model || modelRequest || awaitModels)) {
        const deadline = Date.now() + MODELS_WAIT_MS;
        while (availableModels.length === 0 && Date.now() < deadline) await Promise.race([new Promise((resolve) => setTimeout(resolve, 100)), diedEarly]);
      }
      if (model || modelRequest) {
        const id = model && availableModels.includes(model)
          ? model
          : resolveModel(
            availableModels, modelRequest?.name ?? model!, modelRequest?.aliases, profile.agent,
            Object.fromEntries(models.flatMap(({ id, name }) => name ? [[id, name]] : [])),
          );
        await Promise.race([selectModel(id), diedEarly]);
      }
    } catch (error) {
      let message = describeError(error);
      if (error instanceof RequestError && error.code === -32000 && classifyFailure(message) !== "login") {
        message = `Authentication required: ${message}`;
      }
      // The transport can observe EOF before the runner observes exit. Give that exit a chance to arrive
      // before doing anything that could terminate the process ourselves.
      if (!spontaneousExit && /connection closed|EPIPE/i.test(message) && !(error instanceof RequestError)) {
        await Promise.race([proc.exited, delay(100, undefined, { ref: false })]);
      }
      const exit = spontaneousExit;
      connection.close();
      if (!exit) {
        proc.kill();
        await proc.exited;
      } else {
        if (proc.stderrClosed) await Promise.race([proc.stderrClosed, delay(250, undefined, { ref: false })]);
        const stderr = tailOf(stderrTail.join("\n"));
        if (commandMissing(Boolean(exit.error), stderr ?? "")) {
          message += `; "${profile.command}" is not installed or not on PATH`;
        } else if (!exit.error && !message.includes("during startup")) {
          message += `; agent exited with code ${exit.code} during startup`;
        }
        if (stderr) message += `\n${stderr}`;
      }
      throw new Error(`${stage}: ${message}`, { cause: error });
    } finally {
      starting = false;
    }

    return {
      sessionId,
      mode: currentMode,
      capabilities: { resume, needsLogin },
      availableModels,
      models,
      commands,
      exited: proc.exited,
      async setModel(id) {
        if (!availableModels.includes(id)) {
          const detail = availableModels.length ? `available: ${availableModels.join(", ")}` : "it offers no model choice";
          throw new ModelError(`${profile.agent} cannot run model "${id}" (${detail})`);
        }
        await selectModel(id);
      },
      async prompt(text) {
        const response = await connection.agent.request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
        }).catch((error: unknown) => {
          const message = describeError(error);
          throw message === (error as Error | undefined)?.message ? error : new Error(message, { cause: error });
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
