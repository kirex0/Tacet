import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { AcpAdapter } from "../adapters/acp.js";
import type { AgentAdapter } from "../adapters/adapter.js";
import { hasClaudeLogin } from "../agents/detect.js";
import type { AgentProfile } from "../core/types.js";
import { LocalProcessRunner } from "../providers/runner.js";
import { checkMcpServers, type McpCommandOptions } from "./mcp.js";

export interface AgentCheck {
  profile: string;
  status: "ok" | "not-installed" | "needs-login" | "error";
  detail: string;
  canResume?: boolean;
  models?: number;
}

function installed(profile: AgentProfile): Promise<boolean> {
  // An agent run by Node itself is installed when the script it points at exists.
  if (profile.command === process.execPath) {
    const scripts = (profile.args ?? []).filter((arg) => /\.(c|m)?[jt]s$/.test(arg) && !arg.startsWith("file:"));
    return Promise.resolve(scripts.every((script) => existsSync(script)));
  }
  return new Promise((resolve) => {
    execFile(process.platform === "win32" ? "where" : "which", [profile.command], { windowsHide: true }, (error) => resolve(!error));
  });
}

/**
 * Starts the agent, does the ACP handshake and opens a session, then closes it.
 * No prompt is sent, so this does not spend the user's quota.
 */
export async function checkAgent(profile: AgentProfile, timeoutMs = 30_000): Promise<AgentCheck> {
  if (!(await installed(profile))) {
    return { profile: profile.name, status: "not-installed", detail: profile.installHint ?? `"${profile.command}" was not found on PATH` };
  }
  let stderr = "";
  const attempt = (async (): Promise<AgentCheck> => {
    const session = await new AcpAdapter().start({
      profile,
      cwd: tmpdir(),
      runner: new LocalProcessRunner(),
      hooks: {
        onUpdate: () => {},
        onLog: (line) => (stderr = `${stderr}\n${line}`.slice(-600)),
        onPermission: async () => ({ outcome: "cancelled", reason: "doctor" }),
        onQuestion: async () => ({ action: "cancel" }),
      },
    });
    // Most agents refuse a session without a login. Claude Code does not, so its login is checked separately.
    const needsLogin = session.capabilities.needsLogin || (profile.agent === "claude-code" && !hasClaudeLogin());
    const check: AgentCheck = {
      profile: profile.name,
      status: needsLogin ? "needs-login" : "ok",
      detail: needsLogin ? `it starts, but no login was found. ${profile.installHint ?? ""}`.trim() : "handshake and session OK",
      canResume: session.capabilities.resume,
      models: session.availableModels.length,
    };
    await session.close();
    return check;
  })();
  const timeout = new Promise<AgentCheck>((resolve) =>
    setTimeout(() => resolve({ profile: profile.name, status: "error", detail: `no answer within ${timeoutMs / 1000}s` }), timeoutMs).unref(),
  );
  try {
    return await Promise.race([attempt, timeout]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const needsLogin = /login|logged in|auth/i.test(`${message} ${stderr}`);
    return {
      profile: profile.name,
      status: needsLogin ? "needs-login" : "error",
      detail: needsLogin && profile.installHint ? `${message}. ${profile.installHint}` : message,
    };
  }
}

/** What a prompted agent is asked. Fixed and tiny, so one check spends next to nothing. */
export const PROBE_PROMPT = "Reply with the single word: ready";

export interface ProbeResult {
  profile: string;
  answered: boolean;
  ms: number;
  /** The start of the reply, when there was one. */
  reply?: string;
  /** The error it failed with, or that it did not answer in time. */
  error?: string;
}

const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 3)}...` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Sends one agent the probe prompt and reports whether an answer came back and how long it took, or what it failed with.
 * The adapter is a parameter so a test can stand in for the agent. The session is closed whether it answered or not.
 */
export async function probeAgent(adapter: AgentAdapter, profile: AgentProfile, timeoutMs = 60_000): Promise<ProbeResult> {
  const began = Date.now();
  let reply = "";
  let timer: NodeJS.Timeout | undefined;
  let session: { cancel(): Promise<void>; close(): Promise<void> } | undefined;
  try {
    const turn = (async () => {
      session = await adapter.start({
        profile,
        cwd: tmpdir(),
        runner: new LocalProcessRunner(),
        hooks: {
          onUpdate: (update) => {
            if (update.kind === "text") reply += update.text;
          },
          onLog: () => {},
          onPermission: async () => ({ outcome: "cancelled", reason: "doctor" }),
          onQuestion: async () => ({ action: "cancel" }),
        },
      });
      await (session as unknown as { prompt(text: string): Promise<unknown> }).prompt(PROBE_PROMPT);
    })();
    // Whichever of the two loses must not end as an unhandled rejection.
    turn.catch(() => {});
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs / 1000}s`)), timeoutMs);
    });
    limit.catch(() => {});
    await Promise.race([turn, limit]);
    return { profile: profile.name, answered: true, ms: Date.now() - began, ...(reply.trim() ? { reply: clip(oneLine(reply), 60) } : {}) };
  } catch (error) {
    return { profile: profile.name, answered: false, ms: Date.now() - began, error: clip(oneLine(error instanceof Error ? error.message : String(error)), 300) };
  } finally {
    clearTimeout(timer);
    await session?.cancel().catch(() => {});
    await session?.close().catch(() => {});
  }
}

export async function checkAgents(profiles: AgentProfile[]): Promise<AgentCheck[]> {
  return Promise.all(profiles.filter((p) => p.agent !== "mock").map((profile) => checkAgent(profile)));
}

export function noAgentsFoundMessage(profiles: AgentProfile[]): string {
  const names = profiles.filter((p) => p.agent !== "mock").map((p) => p.name);
  const guidance = names.length > 0
    ? ` Supported agents: ${names.join(", ")}. Run \`tacet doctor <agent>\` for install instructions.`
    : "";
  return `No supported coding agents were found.${guidance}`;
}

const LABEL: Record<AgentCheck["status"], string> = {
  ok: "OK",
  "not-installed": "not installed",
  "needs-login": "needs login",
  error: "error",
};

/** Prints the report and returns 0 when at least one agent is ready and the requested checks pass. */
export async function doctor(
  profiles: AgentProfile[],
  needed: string[],
  mcp?: Pick<McpCommandOptions, "projectRoot" | "project" | "userFile" | "approvalsFile" | "company">,
  /** Set for `--prompt`: the agents to send a prompt, or none named for all of them. */
  prompt?: { agents: string[]; adapter?: AgentAdapter; timeoutMs?: number },
  requested: string[] = prompt?.agents ?? [],
): Promise<number> {
  const prompted = prompt?.agents ?? [];
  const unknown = requested.filter((name) => !profiles.some((p) => p.name === name && p.agent !== "mock"));
  if (unknown.length > 0) {
    console.error(`tacet doctor: no agent named ${unknown.join(", ")}. The agents are: ${profiles.filter((p) => p.agent !== "mock").map((p) => p.name).join(", ")}`);
    return 1;
  }
  console.log(prompt ? "Checking agents...\n" : "Checking agents (no prompts are sent)...\n");
  const checks = await checkAgents(profiles);
  const found = checks.filter((c) => c.status !== "not-installed");
  const shown = checks.filter((c) => c.status !== "not-installed" || needed.includes(c.profile) || requested.includes(c.profile));
  const width = Math.max(...shown.map((c) => c.profile.length), 7);
  for (const check of shown) {
    const extras = check.status === "ok" ? `  resume: ${check.canResume ? "yes" : "no"}, models: ${check.models || "no choice offered"}` : "";
    console.log(`${check.profile.padEnd(width)}  ${LABEL[check.status].padEnd(13)}  ${check.detail}${extras}`);
  }
  if (found.length === 0) console.log(noAgentsFoundMessage(profiles));
  // A broken MCP server fails the run too: an agent that is given it would find it missing.
  const mcpChecks = mcp ? await checkMcpServers(mcp) : [];
  if (mcpChecks.length > 0) {
    console.log("\nChecking MCP servers...\n");
    const nameWidth = Math.max(...mcpChecks.map((c) => c.name.length));
    for (const check of mcpChecks) console.log(`${check.name.padEnd(nameWidth)}  ${check.ok ? "OK   " : "error"}  ${check.detail}`);
  }
  const mcpBroken = mcpChecks.filter((c) => !c.ok).length;
  let probeFailed = 0;
  if (prompt) {
    // An agent whose handshake failed is already reported above; asking it a question would only repeat that.
    const targets = checks.filter((c) => c.status === "ok" && (prompted.length === 0 || prompted.includes(c.profile)));
    const skipped = prompted.filter((name) => !targets.some((c) => c.profile === name));
    if (targets.length > 0 || skipped.length > 0) console.log("\nAsking each agent to answer one small prompt...\n");
    const results = await Promise.all(targets.map((c) => probeAgent(prompt.adapter ?? new AcpAdapter(), profiles.find((p) => p.name === c.profile)!, prompt.timeoutMs)));
    for (const result of results) {
      const seconds = (result.ms / 1000).toFixed(1);
      console.log(`${result.profile.padEnd(width)}  ${result.answered ? "answered" : "no answer"}  ${result.answered ? `in ${seconds}s${result.reply ? `: ${result.reply}` : " (no text)"}` : `after ${seconds}s: ${result.error}`}`);
    }
    for (const name of skipped) console.log(`${name.padEnd(width)}  not asked   its handshake did not pass`);
    probeFailed = results.filter((r) => !r.answered).length + skipped.length;
  }
  const missing = [...new Set(needed)].filter((name) => checks.find((c) => c.profile === name)?.status !== "ok");
  const ready = checks.filter((c) => c.status === "ok").map((c) => c.profile);
  if (found.length > 0) {
    const count = ready.length === found.length
      ? (ready.length === 1 ? "1 agent is ready" : `${ready.length} agents are ready`)
      : `${ready.length} of ${found.length} found agents are ready`;
    console.log(`\n${count}${ready.length ? `: ${ready.join(", ")}` : ""}.`);
    if (!prompt) console.log("No prompts were sent, so this does not show that an agent can answer. `tacet doctor --prompt` checks that; it spends one small request per agent.");
  }
  if (missing.length > 0) {
    console.log(`This project is set to use ${missing.join(" and ")}, which ${missing.length === 1 ? "is" : "are"} not ready.`);
    return 1;
  }
  if (needed.length > 0) console.log("The agents this project uses are ready.");
  if (probeFailed > 0) {
    console.log(`${probeFailed} agent${probeFailed === 1 ? "" : "s"} did not answer.`);
    return 1;
  }
  if (mcpBroken > 0) {
    console.log(`${mcpBroken} MCP server${mcpBroken === 1 ? " is" : "s are"} not working.`);
    return 1;
  }
  return ready.length === 0 || requested.some((name) => !ready.includes(name)) ? 1 : 0;
}
