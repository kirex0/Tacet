/**
 * `tacet mcp serve`: a stdio MCP server through which the host's own agent conducts Tacet's workers.
 *
 * It holds no workers and no state worth keeping. The gateway runs in the background (started quietly when it is
 * not running), so closing the IDE or reloading this process never stops a worker. stdout carries MCP JSON-RPC and
 * nothing else; every diagnostic goes to stderr.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ensureBackground, findRunning, type Running } from "../commands/background.js";
import type { Flags } from "../settings.js";

const HEARTBEAT_MS = 30_000;
const DEFAULT_IDLE_MINUTES = "30";

const log = (message: string) => process.stderr.write(`tacet: ${message}\n`);

/** One-time sign-in links give whoever holds them the human's seat. They never go through the host's context. */
const scrub = (text: string) => text.replace(/https?:\/\/[^\s"']*\/auth\/[A-Za-z0-9_-]+/g, "[sign-in link removed: run `tacet open`]").replace(/\/auth\/[A-Za-z0-9_-]{6,}/g, "[sign-in link removed]");

interface ToolBody {
  ok: boolean;
  result?: unknown;
  error?: string;
}

class Bridge {
  running!: Running;
  private token = "";
  private leaseId = "";
  /** The newest inbox position this bridge knows the host has received. Sent back as `after_seq` so the gateway can record it. */
  cursor = 0;
  private registeredCursor = 0;
  private attaching?: Promise<void>;

  constructor(
    private readonly projectRoot: string,
    private readonly startFlags: string[],
  ) {}

  async register(): Promise<void> {
    const response = await fetch(`${this.running.url}/v1/conductor/token`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.running.token}` },
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; result?: { token: string; leaseId: string; cursor: number }; error?: string };
    if (!response.ok || !body.result) throw new Error(`the gateway refused a conductor lease (${response.status}${body.error ? `: ${body.error}` : ""})`);
    this.token = body.result.token;
    this.leaseId = body.result.leaseId;
    this.cursor = Math.max(this.cursor, body.result.cursor);
    this.registeredCursor = this.cursor;
  }

  /** Finds the gateway again (starting one when `start` allows) and takes a new lease. One at a time. */
  attach(start: boolean): Promise<void> {
    this.attaching ??= (async () => {
      let running = await findRunning(this.projectRoot);
      if (!running && start) {
        const ensured = await ensureBackground(this.projectRoot, this.startFlags);
        if (!ensured.ok) throw new Error(ensured.reason);
        running = ensured.running;
      }
      if (!running) throw new Error("the Tacet gateway for this project is not running");
      if (running.mode !== "headless") throw new Error("the Tacet gateway for this project now has its own conductor; stop it with \"tacet stop\" to use headless MCP mode");
      this.running = running;
      await this.register();
    })().finally(() => (this.attaching = undefined));
    return this.attaching;
  }

  async heartbeat(): Promise<void> {
    try {
      const response = await fetch(`${this.running.url}/internal/conductor/heartbeat`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        body: JSON.stringify({ leaseId: this.leaseId }),
        signal: AbortSignal.timeout(10_000),
      });
      await response.text();
      // The lease is gone (the machine slept, say). A new one, not a new gateway: nobody asked for that.
      if (response.status === 401 || response.status === 404) await this.attach(false);
    } catch (error) {
      log(`lease heartbeat failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolBody> {
    for (let attempt = 0; ; attempt++) {
      let body: ToolBody;
      try {
        const response = await fetch(`${this.running.url}/internal/tool`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
          body: JSON.stringify({ tool, args }),
          ...(signal ? { signal } : {}),
        });
        body = (await response.json()) as ToolBody;
      } catch (error) {
        if (signal?.aborted) throw error;
        // Not retried: the call may have gone through. The next one finds, or starts, the gateway.
        await this.attach(true).catch(() => {});
        throw new Error(`could not reach the Tacet gateway (${error instanceof Error ? error.message : String(error)}); it has been looked for again, so call this tool again`);
      }
      if (!body.ok && body.error === "unknown token" && attempt === 0) {
        await this.attach(false);
        continue;
      }
      return body;
    }
  }

  /** Remembers how far the host has read, from what a response carried. */
  advance(result: unknown, filtered: boolean): void {
    if (!result || typeof result !== "object") return;
    const { cursor, events } = result as { cursor?: unknown; events?: Array<{ seq?: unknown }> };
    if (typeof cursor === "number") this.cursor = Math.max(this.cursor, cursor);
    // Events come in order from the position asked for, so the last one is a position the host has now seen.
    // With a worker filter that is not so: items of other workers may sit before it, still unseen.
    const last = filtered ? undefined : events?.at(-1)?.seq;
    if (typeof last === "number") this.cursor = Math.max(this.cursor, last);
  }

  /** Tells the gateway what the host has received, so the next bridge does not hear it again. */
  async acknowledge(): Promise<void> {
    if (this.cursor <= this.registeredCursor) return;
    await this.call("inbox_read", { after_seq: this.cursor, limit: 1 }, AbortSignal.timeout(5000)).catch(() => {});
  }

  async release(): Promise<void> {
    await fetch(`${this.running.url}/internal/conductor/lease`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(5000),
    })
      .then((response) => response.text())
      .catch(() => {});
  }
}

const mcpField = (who: string) => `MCP servers this ${who} needs, by name from mcp_list. Give only what the task needs; each one adds tools to the ${who}'s context.`;
const profile = z.string().optional().describe("Agent profile; omit for the default worker agent");

interface Def {
  description: string;
  inputSchema: z.ZodRawShape;
  /** Offered only with --extended-tools. */
  extended?: true;
}

/** Names, wording and argument rules of the conductor tools, as src/mcp/server.ts has them, reworded where the answer now comes through worker_wait. */
const TOOLS: Record<string, Def> = {
  tacet_status: {
    description:
      "Where Tacet stands for this project: its web GUI address, how many MCP hosts are attached, the agent profiles, every worker, the open cards, how many inbox items you have not read, and the human's standing rules for you as rules, which you follow. Cheap; call it when you start, and when you have lost track.",
    inputSchema: {},
  },
  worker_wait: {
    description:
      "Wait for something to happen: a worker's report, a worker's question, a file overlap, a card opening or closing. Call it right after starting workers and whenever you have nothing else to do while they run. It returns at once if something is already waiting, otherwise after at most timeout_seconds (default 45). timed_out: true with no events is normal, not a failure: call it again. Each call returns events, open_cards, workers and a cursor. Cards in open_cards are answered by the human in the Tacet web GUI (gui_url; they run `tacet open`); tell them, do not try to answer them. A worker_question event is yours to answer with question_answer, or pass to the human with question_escalate. Leave after_seq out and this bridge keeps your place for you; with worker_ids set, pass after_seq as the last seq you have seen or you will see those events again.",
    inputSchema: {
      worker_ids: z.array(z.string()).optional().describe("Only events about these workers. Omit to wait for anything."),
      after_seq: z.number().int().min(0).optional().describe("Return events after this seq, and treat everything up to it as received. Omit to continue from where you were."),
      timeout_seconds: z.number().int().min(1).max(180).optional().describe("How long to wait for something to happen. Default 45, at most 180. Some hosts give up on a tool call after 60 seconds, so keep it below that."),
    },
  },
  inbox_read: {
    description:
      "Read inbox events (worker reports, questions, overlaps, card changes, pull request news, landings) without waiting. Omit after_seq to read what you have not seen; give after_seq: 0 to read the history Tacet still holds. Use worker_wait to wait for new ones.",
    inputSchema: {
      after_seq: z.number().int().min(0).optional().describe("Return events after this seq, and treat everything up to it as received"),
      limit: z.number().int().min(1).max(200).optional().describe("How many events. Default 50, at most 200."),
      worker_ids: z.array(z.string()).optional().describe("Only events about these workers"),
    },
  },
  worker_start: {
    description:
      "Start a worker agent on a task in its own git worktree. Returns at once with a worker_id; its report arrives in the inbox, so call worker_wait next. The brief must stand alone: the worker sees nothing of your chat. When the human has rules for you tied to the workflow it runs, they come back as rules_for_this_workflow: follow them.",
    inputSchema: {
      task: z.string().describe("Short task id or title, e.g. a ticket key"),
      brief: z.string().describe("Complete instructions for the worker"),
      profile: z.string().optional().describe("The agent the human named for this work. Only for that: your own choice goes in pick. Omit to let rules, the human's default or Tacet decide"),
      tags: z.array(z.string()).optional().describe('Words for what the work involves, e.g. ["frontend", "angular"]'),
      kind: z.string().optional().describe('What kind of work this is: "frontend", "backend", "tests", "docs", "bugfix" or "refactor". Tacet keeps each agent\'s record by kind and uses it to choose. Omit when none fits.'),
      pick: z
        .object({ profile: z.string(), reason: z.string().optional().describe("A few words, shown to the human") })
        .optional()
        .describe("Your own choice of agent, used only in auto mode and only until Tacet has enough results to compare agents on this kind of work. Choose from what you know of the task, among profiles worker_list does not mark offered: false for the kind."),
      label: z.string().optional().describe('A few words for what this worker builds, such as "Notes API" or "Empty-title check"; at most 40 characters. It is how the human tells workers apart. Omit and Tacet takes the first words of the brief.'),
      phase: z.string().optional().describe('"analysis", "implementation" or "review"'),
      command: z.string().optional().describe('A workflow command of the agent to run, such as "/review". The brief becomes its arguments. See workflow_list.'),
      model: z.string().optional().describe('The model to run, as the human said it, such as "fable" or "sonnet". Tacet works out the exact id. Omit unless the human named one.'),
      mcp: z.array(z.string()).optional().describe(mcpField("worker")),
      accept: z
        .array(
          z.object({
            file: z.string().optional().describe('A path, relative to the worker\'s directory, that must exist as a file, such as "docs/plan.md"'),
            changed: z.string().optional().describe('A glob; at least one file the worker changed must match it, such as "src/auth/**"'),
            only: z.array(z.string()).optional().describe("1 to 20 globs; every file the worker changed must match one of them"),
          }),
        )
        .min(1)
        .max(10)
        .optional()
        .describe("What must be true for this task to count as done, checked by Tacet itself when the worker reports done. Each item has exactly one of file, changed or only. Omit unless the project's checks cannot judge the result."),
    },
  },
  worker_list: { description: "List every worker with its task, state and latest report, plus the available agent profiles.", inputSchema: {} },
  worker_read: {
    description: "Read one worker's state, latest report, recent output and recent tool calls.",
    inputSchema: { worker_id: z.string() },
  },
  worker_send: {
    description: "Send a follow-up message to a worker. It is delivered as the worker's next turn; its answer arrives in the inbox.",
    inputSchema: { worker_id: z.string(), message: z.string() },
  },
  worker_stop: {
    description:
      "Stop a worker and close its session. If it is part-way through a task it first summarises where it got to; that summary and the files it changed arrive in the inbox as a report with status \"stopped\".",
    inputSchema: {
      worker_id: z.string(),
      now: z.boolean().optional().describe("Stop at once without asking for a summary. Only when the human asks for that."),
    },
  },
  worker_handoff: {
    description:
      "Continue a failed or stopped worker's task on another agent. The new worker gets the same task, brief and tools, works in the old worker's worktree and branch when it still exists, and is told to finish and not start over. Stop an open worker first. Returns the new worker_id.",
    inputSchema: {
      worker_id: z.string().describe("The worker that failed or was stopped"),
      profile: z.string().optional().describe("The agent to continue on. It may be the same agent, to retry after the human logged in again. Omit to let Tacet pick another one."),
      note: z.string().optional().describe("Anything the next agent should know, added to the handover"),
    },
  },
  task_contract_set: {
    description: "Set the shared contract for a task (API shapes, file ownership, naming). It is added to the brief of every worker started on that task afterwards.",
    inputSchema: { task: z.string(), contract: z.string() },
  },
  task_merge: {
    description:
      "Commit the changes of an idle worker and merge its branch into the integration branch of its task. Reports conflicting files instead of merging when there is a conflict. The result says which branch holds the work and whether it is in the human's branch yet; it is not until task_land or a pull request puts it there.",
    inputSchema: { worker_id: z.string() },
  },
  task_land: {
    description:
      "Merge a task's integration branch into the branch the human has checked out in their project folder. The human is asked on a card in the web GUI first (it shows in open_cards), and the folder changes only if they agree. Tacet refuses, in words, when it cannot be done cleanly: the folder is not on a branch, is mid-merge, has uncommitted changes to tracked files, or a worker on the task still holds unmerged changes. It never pushes. The outcome arrives in the inbox as a land event.",
    inputSchema: { task: z.string() },
  },
  checks_run: {
    description: "Run the project's checks on a worker's branch now and get the real results. Use it to confirm a fix, or before merging work that was changed after it last reported.",
    inputSchema: { worker_id: z.string() },
  },
  review_start: {
    description:
      "Start an independent review of a worker's finished changes. A second agent with none of the worker's context reads the changes and reports a verdict (approve or request changes) with findings. Returns at once; the review arrives in the inbox as a report, so call worker_wait.",
    inputSchema: {
      worker_id: z.string().describe("The worker whose changes are reviewed. It must be idle or stopped."),
      focus: z.string().optional().describe("Anything the reviewer should look at especially"),
      profile: z.string().optional().describe("Agent profile for the reviewer. Default: the project's review agent, else the same agent as the worker."),
      model: z.string().optional().describe('The model the reviewer runs, as the human said it, such as "sonnet". Omit unless the human named one.'),
      mcp: z.array(z.string()).optional().describe(mcpField("reviewer")),
    },
  },
  question_answer: {
    description: "Answer a question a worker asked that was routed to you (a worker_question event). Only when the answer is clearly established; otherwise escalate.",
    inputSchema: { question_id: z.string(), answer: z.string() },
  },
  question_escalate: {
    description: "Pass a worker question to the human as a card in the web GUI. Their answer goes straight to the worker.",
    inputSchema: { question_id: z.string() },
  },
  model_list: {
    description: "List the models an agent profile offers, with the model aliases. Use it when the human asks what is available.",
    inputSchema: { profile },
  },
  workflow_list: {
    description: "List the workflow commands (slash commands, skills) an agent profile offers, so one can be passed to worker_start as command.",
    inputSchema: { profile },
  },

  mcp_list: {
    extended: true,
    description:
      "List the MCP servers the human has set up: name, one-line description, where it runs, status (with the reason when it is not usable), when it is attached on its own, and how many tools it has. Never the tools themselves. Use it to choose what to pass as mcp.",
    inputSchema: {},
  },
  rule_list: { extended: true, description: "List the active standing rules.", inputSchema: {} },
  rule_set: {
    extended: true,
    description:
      "Propose a standing rule. The human confirms it on a card in the web GUI before it is active. Instruction rules are added to the briefs of matching workers; routing rules choose the agent and/or model for matching workers. A rule can be for workers, reviewers or you (when.roles), for work under a workflow command (when.commands), and for files (when.paths).",
    inputSchema: {
      text: z.string().describe("The rule, in the words the human used"),
      when: z
          .object({
            roles: z.array(z.enum(["worker", "reviewer", "conductor"])).optional(),
            tags: z.array(z.string()).optional(),
            phases: z.array(z.string()).optional(),
            agents: z.array(z.string()).optional(),
            paths: z.array(z.string()).optional().describe("Globs matched against the files a worker changed"),
            commands: z.array(z.string()).optional().describe("Workflow commands, such as review"),
          })
          .optional()
          .describe("When the rule applies; every field given must fit. Leave out for every worker and reviewer."),
      title: z.string().optional().describe("A short name for the rule, up to 80 characters"),
      doc: z.string().optional().describe("A file in the project, as a relative path, read as the rule's full text"),
      scope: z.string().optional().describe('Older form of when: "all", "tag:<name>", "agent:<name>" or "phase:<name>"'),
      kind: z.enum(["instruction", "routing", "lesson"]),
      agent: z.string().optional().describe("Routing only: agent profile to use"),
      model: z.string().optional().describe("Routing only: model id to use"),
    },
  },
  rule_remove: {
    extended: true,
    description: "Propose removing a standing rule. The human confirms on a card in the web GUI.",
    inputSchema: { rule_id: z.string() },
  },
  pr_open: {
    extended: true,
    description:
      "Open a pull request for a task's integration branch. The human is asked on a card in the web GUI first; it is opened when they agree. Afterwards Tacet watches its checks and comments and tells you through the inbox what happens.",
    inputSchema: {
      task: z.string(),
      title: z.string(),
      body: z.string().optional().describe("What changed and why, and how it was checked, for a reviewer who has not seen this chat"),
      base: z.string().optional().describe("Branch to merge into. Default: the repository's default branch."),
    },
  },
  pr_update: {
    extended: true,
    description: "Push a task's integration branch again, so fixes merged since the pull request was opened appear in it.",
    inputSchema: { task: z.string() },
  },
  pr_status: {
    extended: true,
    description: "Read where a task's pull request stands now: open or merged, each check, and comments.",
    inputSchema: { task: z.string() },
  },
};

/** Names of the tools offered, for tests and for anything that must agree with the table above. */
export const headlessToolNames = (extended: boolean): string[] => Object.entries(TOOLS).filter(([, def]) => extended || !def.extended).map(([name]) => name);

const FORWARDED = ["--worker", "--trust", "--port"] as const;

/** Startup flags the user gave that the gateway already running did not start with. They cannot change it now. */
async function ignoredFlags(running: Running, flags: Flags): Promise<string[]> {
  const differs: string[] = [];
  let state: { trustMode?: string; workerMode?: string; defaultWorkerProfile?: string | null } = {};
  try {
    const response = await fetch(`${running.url}/v1/state`, { headers: { authorization: `Bearer ${running.token}` }, signal: AbortSignal.timeout(5000) });
    state = ((await response.json()) as { result: typeof state }).result;
  } catch {
    // Without its state nothing can be compared; say nothing rather than guess.
    return differs;
  }
  if (flags.worker !== undefined) {
    const same = flags.worker === "auto" || flags.worker === "ask" ? state.workerMode === flags.worker : state.defaultWorkerProfile === flags.worker;
    if (!same) differs.push(`--worker ${flags.worker}`);
  }
  if (flags.trust !== undefined && state.trustMode !== flags.trust) differs.push(`--trust ${flags.trust}`);
  // Port 0 means any free port, so it cannot differ.
  if (flags.port !== undefined && Number(flags.port) !== 0 && Number(new URL(running.url).port) !== Number(flags.port)) differs.push(`--port ${flags.port}`);
  if (flags.idleMinutes !== undefined && running.idleMinutes !== undefined && running.idleMinutes !== Number(flags.idleMinutes)) differs.push(`--idle-minutes ${flags.idleMinutes}`);
  return differs;
}

export async function serveHeadless(flags: Flags, args: string[]): Promise<number> {
  const unknown = args.filter((arg) => arg !== "--extended-tools");
  if (unknown.length > 0) {
    log(`unknown argument for "mcp serve": ${unknown[0]}. Flags: --cwd --worker --trust --port --idle-minutes --extended-tools`);
    return 2;
  }
  const idle = flags.idleMinutes ?? DEFAULT_IDLE_MINUTES;
  if (!(Number(idle) >= 0)) {
    log("--idle-minutes must be a number of minutes, 0 or more");
    return 2;
  }
  const projectRoot = flags.cwd ?? process.cwd();
  const extended = args.includes("--extended-tools");
  const startFlags = ["--headless", "--idle-minutes", idle, ...FORWARDED.flatMap((flag) => (flags[flag.slice(2) as "worker" | "trust" | "port"] !== undefined ? [flag, flags[flag.slice(2) as "worker" | "trust" | "port"]!] : []))];

  const bridge = new Bridge(projectRoot, startFlags);
  const existing = await findRunning(projectRoot);
  if (existing && existing.mode !== "headless") {
    log(`Tacet is already running for this project with its own conductor (pid ${existing.pid}). Stop it with "tacet stop" before using headless MCP mode.`);
    return 1;
  }
  if (existing) {
    const ignored = await ignoredFlags(existing, flags);
    if (ignored.length > 0) log(`attached to the headless Tacet gateway already running for this project (pid ${existing.pid}). Ignored, because it is already running: ${ignored.join(", ")}. Run "tacet stop" to have it start again with new flags.`);
    bridge.running = existing;
  } else {
    const ensured = await ensureBackground(projectRoot, startFlags);
    if (!ensured.ok) {
      log(ensured.reason);
      return 1;
    }
    // Losing a race to a native start is possible too; the lease route would answer 409, and this says why first.
    if (ensured.running.mode !== "headless") {
      log(`Tacet is already running for this project with its own conductor (pid ${ensured.running.pid}). Stop it with "tacet stop" before using headless MCP mode.`);
      return 1;
    }
    bridge.running = ensured.running;
    if (ensured.started) log(`started a background Tacet gateway at ${ensured.running.url} (pid ${ensured.running.pid}); it stops itself after ${idle === "0" ? "never" : `${idle} idle minutes`}`);
  }
  try {
    await bridge.register();
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const server = new McpServer({ name: "tacet", version: "0.0.1" });
  for (const [name, def] of Object.entries(TOOLS)) {
    if (def.extended && !extended) continue;
    server.registerTool(name, { description: def.description, inputSchema: def.inputSchema }, async (input: Record<string, unknown>, extra) => {
      let sent = input;
      // The host did not say where to read from, so the bridge does: that is how the gateway learns what has arrived.
      if (name === "worker_wait" && input.after_seq === undefined) sent = { ...input, after_seq: bridge.cursor };
      let text: string;
      let isError = false;
      try {
        const body = await bridge.call(name, sent, extra.signal);
        isError = !body.ok;
        if (body.ok && (name === "worker_wait" || name === "inbox_read")) bridge.advance(body.result, Array.isArray(input.worker_ids));
        text = body.ok ? JSON.stringify(body.result, null, 2) : `Error: ${body.error}`;
      } catch (error) {
        isError = true;
        text = `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
      return { content: [{ type: "text" as const, text: scrub(text) }], isError };
    });
  }

  const heartbeat = setInterval(() => void bridge.heartbeat(), HEARTBEAT_MS);
  heartbeat.unref();

  const closed = new Promise<void>((resolve) => {
    // The stdio transport does not notice the host going away; stdin ending is how that shows.
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
    server.server.onclose = resolve;
  });
  await server.connect(new StdioServerTransport());
  await closed;

  clearInterval(heartbeat);
  // What it started stays running: workers outlive this window.
  await bridge.acknowledge();
  await bridge.release();
  await server.close().catch(() => {});
  process.stdin.destroy();
  return 0;
}
