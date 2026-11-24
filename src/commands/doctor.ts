import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { AcpAdapter } from "../adapters/acp.js";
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

export async function checkAgents(profiles: AgentProfile[]): Promise<AgentCheck[]> {
  return Promise.all(profiles.filter((p) => p.agent !== "mock").map((profile) => checkAgent(profile)));
}

const LABEL: Record<AgentCheck["status"], string> = {
  ok: "OK",
  "not-installed": "not installed",
  "needs-login": "needs login",
  error: "error",
};

/** Prints the report and returns the process exit code: 0 when the agents this project uses are ready. */
export async function doctor(profiles: AgentProfile[], needed: string[], mcp?: Pick<McpCommandOptions, "projectRoot" | "project" | "userFile" | "approvalsFile" | "company">): Promise<number> {
  console.log("Checking agents (no prompts are sent)...\n");
  const checks = await checkAgents(profiles);
  const width = Math.max(...checks.map((c) => c.profile.length), 7);
  for (const check of checks) {
    const extras = check.status === "ok" ? `  resume: ${check.canResume ? "yes" : "no"}, models: ${check.models || "no choice offered"}` : "";
    console.log(`${check.profile.padEnd(width)}  ${LABEL[check.status].padEnd(13)}  ${check.detail}${extras}`);
  }
  // A broken MCP server fails the run too: an agent that is given it would find it missing.
  const mcpChecks = mcp ? await checkMcpServers(mcp) : [];
  if (mcpChecks.length > 0) {
    console.log("\nChecking MCP servers...\n");
    const nameWidth = Math.max(...mcpChecks.map((c) => c.name.length));
    for (const check of mcpChecks) console.log(`${check.name.padEnd(nameWidth)}  ${check.ok ? "OK   " : "error"}  ${check.detail}`);
  }
  const mcpBroken = mcpChecks.filter((c) => !c.ok).length;
  const missing = [...new Set(needed)].filter((name) => checks.find((c) => c.profile === name)?.status !== "ok");
  const ready = checks.filter((c) => c.status === "ok").map((c) => c.profile);
  console.log(`\n${ready.length} of ${checks.length} agents are ready${ready.length ? `: ${ready.join(", ")}` : ""}.`);
  if (missing.length > 0) {
    console.log(`This project is set to use ${missing.join(" and ")}, which ${missing.length === 1 ? "is" : "are"} not ready.`);
    return 1;
  }
  console.log("The agents this project uses are ready.");
  if (mcpBroken > 0) {
    console.log(`${mcpBroken} MCP server${mcpBroken === 1 ? " is" : "s are"} not working.`);
    return 1;
  }
  return 0;
}
