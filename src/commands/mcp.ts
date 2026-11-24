/**
 * `tacet mcp list` and `tacet mcp test <name>`, and the MCP part of `tacet doctor`.
 * They read the same files and use the same connection code as the gateway, without starting one.
 */
import { createInterface } from "node:readline/promises";
import type { McpServerInfo } from "../core/types.js";
import { approvalHash, BLOCKED_REASONS, defaultApprovalsFile, defaultUserMcpFile, describeForApproval, expandLaunch, loadMcpDeclarations, McpApprovals, missingEnv, type McpDeclaration, type McpSources } from "../mcp/registry.js";
import { McpHub, probeUpstream } from "../mcp/upstream.js";

export interface McpCommandOptions {
  projectRoot: string;
  /** The `mcp` object of the project's config, as written. */
  project: unknown;
  userFile?: string;
  approvalsFile?: string;
  /** The company layer of a hosted deployment, when a server settings file is named. */
  company?: { entries: Record<string, unknown>; sources: McpSources };
  env?: NodeJS.ProcessEnv;
  /** Whether a person can be asked. Default: stdin is a terminal. */
  interactive?: boolean;
  /** Where the output goes. Default: the console. */
  out?: (line: string) => void;
  /** How long `test` waits for a server. */
  startTimeoutMs?: number;
}

const say = (options: McpCommandOptions) => options.out ?? ((line: string) => console.log(line));

/** What a server's row says when nothing has been started: the status it would have, or why it could not start. */
function shown(info: McpServerInfo, declarations: Map<string, McpDeclaration>, env: NodeJS.ProcessEnv): string {
  if (info.status === "needs_approval") return "needs approval";
  if (info.status === "disabled") return "disabled";
  if (info.status === "unavailable") return `unavailable: ${info.reason}`;
  const config = declarations.get(info.name)?.config;
  const missing = config ? missingEnv(config, env) : [];
  return missing.length > 0 ? `unavailable: ${missing.length === 1 ? `${missing[0]} is not set` : `${missing.join(", ")} are not set`}` : "ready to start";
}

function list(options: McpCommandOptions): number {
  const out = say(options);
  const hub = new McpHub({ projectRoot: options.projectRoot, project: options.project, userFile: options.userFile ?? defaultUserMcpFile(), approvalsFile: options.approvalsFile ?? defaultApprovalsFile(), ...(options.company ? { company: options.company } : {}) });
  hub.load();
  for (const problem of hub.fileProblems) out(`warning: ${problem}`);
  const servers = hub.list();
  if (servers.length === 0) {
    out("No MCP servers are declared. Add an \"mcp\" object to .tacet/config.json, or servers to ~/.tacet/mcp.json.");
    return 0;
  }
  const declarations = new Map([...hub.slots].map(([name, slot]) => [name, slot.declaration]));
  const rows = servers.map((s) => [s.name, s.runs, s.source, shown(s, declarations, options.env ?? process.env), s.description]);
  const head = ["NAME", "RUNS", "DECLARED IN", "STATUS", "DESCRIPTION"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  for (const row of [head, ...rows]) out(row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]!))).join("  ").trimEnd());
  const personal = servers.filter((s) => s.personalSecrets?.length);
  if (personal.length > 0) out("");
  for (const s of personal) out(`${s.name}: personal secrets ${s.personalSecrets!.join(", ")}: each person supplies their own; they are never shared`);
  return 0;
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

async function test(name: string | undefined, options: McpCommandOptions): Promise<number> {
  const out = say(options);
  const { declarations } = loadMcpDeclarations(options.project, options.userFile ?? defaultUserMcpFile(), options.company);
  // A name can be declared more than once; the declaration that would run comes before any blocked one.
  const declaration = declarations.find((d) => d.name === name && !d.blocked) ?? declarations.find((d) => d.name === name);
  if (!name || !declaration) {
    const names = [...new Set(declarations.map((d) => d.name))];
    out(`${name ? `There is no MCP server named "${name}".` : "Name the server to test: tacet mcp test <name>."} ${names.length > 0 ? `Declared: ${names.join(", ")}.` : "None are declared."}`);
    return 1;
  }
  if (declaration.blocked) {
    out(`${name} is unavailable: ${BLOCKED_REASONS[declaration.blocked]}`);
    return 1;
  }
  const config = declaration.config;
  if (!config) {
    out(`${name} is not valid: ${declaration.problem}`);
    return 1;
  }
  if (config.enabled === false) {
    out(`${name} is disabled in its entry. Set "enabled": true to use it.`);
    return 1;
  }
  if ((config.runs ?? "gateway") === "agent") {
    out(`${name} asks to be run by the agent, and agent placement is not built yet.`);
    return 1;
  }
  if (declaration.source === "project") {
    const approvals = new McpApprovals(options.approvalsFile);
    const hash = approvalHash(config);
    if (!approvals.isApproved(options.projectRoot, name, hash)) {
      const card = describeForApproval(declaration);
      out(`${name} is declared in this project and has not been approved. It would run on this machine:\n${card.body}`);
      if (!(options.interactive ?? Boolean(process.stdin.isTTY))) {
        out(`Not started. Approve it by running "tacet mcp test ${name}" in a terminal, or start Tacet and answer its card.`);
        return 1;
      }
      if (!(await ask(`Allow "${name}" to run? [y/N] `))) {
        out("Not approved; nothing was started.");
        return 1;
      }
      approvals.approve(options.projectRoot, name, hash);
    }
  }
  const expanded = expandLaunch(config, options.env ?? process.env);
  if (!expanded.ok) {
    out(`${name} is unavailable: ${expanded.reason}`);
    return 1;
  }
  out(`Starting ${name}...`);
  const result = await probeUpstream(expanded.launch, options.projectRoot, expanded.scrub, { startTimeoutMs: options.startTimeoutMs });
  if (!result.ok) {
    out(`${name} did not start: ${result.reason}`);
    return 1;
  }
  out(`${name} is working: ${result.tools.length} tool${result.tools.length === 1 ? "" : "s"}.`);
  for (const tool of result.tools) out(`  ${tool.name}${tool.annotations?.readOnlyHint === true ? "  (read-only)" : ""}`);
  return 0;
}

export async function mcpCommand(args: string[], options: McpCommandOptions): Promise<number> {
  switch (args[0]) {
    case "list":
      return list(options);
    case "test":
      return test(args[1], options);
    default:
      say(options)("Usage: tacet mcp list\n       tacet mcp test <name>");
      return args[0] === undefined ? 0 : 2;
  }
}

export interface McpCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Connects once to every enabled, approved, gateway-placed server. Servers waiting for approval are not started. */
export async function checkMcpServers(options: McpCommandOptions): Promise<McpCheck[]> {
  const { declarations } = loadMcpDeclarations(options.project, options.userFile ?? defaultUserMcpFile(), options.company);
  const approvals = new McpApprovals(options.approvalsFile);
  const checks = declarations.map(async (declaration): Promise<McpCheck | undefined> => {
    const config = declaration.config;
    const name = declaration.name;
    if (declaration.blocked) return undefined;
    if (!config) return { name, ok: false, detail: declaration.problem! };
    if (config.enabled === false || (config.runs ?? "gateway") === "agent") return undefined;
    if (declaration.source === "project" && !approvals.isApproved(options.projectRoot, name, approvalHash(config))) return undefined;
    const expanded = expandLaunch(config, options.env ?? process.env);
    if (!expanded.ok) return { name, ok: false, detail: expanded.reason };
    const result = await probeUpstream(expanded.launch, options.projectRoot, expanded.scrub, { startTimeoutMs: options.startTimeoutMs ?? 30_000 });
    return result.ok ? { name, ok: true, detail: `${result.tools.length} tool${result.tools.length === 1 ? "" : "s"}` } : { name, ok: false, detail: result.reason };
  });
  return (await Promise.all(checks)).filter((c): c is McpCheck => c !== undefined);
}
