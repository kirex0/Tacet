import type { PermissionDecision, PermissionRequest } from "../core/types.js";

/**
 * How tool-permission requests are answered without a human.
 * - ask: reads are approved; everything else becomes a card.
 * - standard: approve, but never grant a standing "always" permission.
 * - trust: approve, and accept "always" grants.
 * The blocklist is refused in every mode.
 */
export type TrustMode = "ask" | "standard" | "trust";

/**
 * Commands that are never auto-approved and never offered as a card.
 * Note: regex blocklists are a seatbelt, not a sandbox.
 */
export const defaultBlocklist: RegExp[] = [
  /\bgit\b[^;&|\n]*\bpush\b.*(--force\b|--force-with-lease\b|\s-f\b|\s\+\S)/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i,
  /\bgh\s+release\s+create\b/i,
  /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/\*?|\~(\/\*?)?)(\s|$)/i,
  /\bRemove-Item\b(?=[^;&|\n]*-Recurse\b)(?=[^;&|\n]*-Force\b)[^;&|\n]*(\s|["'])([a-z]:[\\/]\*?|\/\*?)(\s|["']|$)/i,
  /\bformat\s+[a-z]:/i,
  /\bgit\s+reset\s+--hard\s+origin\b/i,
];

/**
 * The exact titles agents give a permission request for an MCP tool. Matched against the WHOLE title only:
 * a shell command's title is its text, so a substring match would let `echo figma: x` skip its card.
 */
export const forwardedTitleForms: Array<(server: string, tool: string) => string> = [
  // Claude Code: observed with a real worker; tool kind is "other". It sends no permission request for these in ask mode.
  (server, tool) => `${server}: ${tool}`,
  (server, tool) => `${server}:${tool}`,
  // Kiro is believed to use this form. Unverified: no Kiro worker has been run against it.
  (server, tool) => `@${server}/${tool}`,
  // The names agents use internally; no agent has been seen to put them in a title.
  (server, tool) => `mcp__${server}__${tool}`,
  (server, tool) => `${server}__${tool}`,
  (server, tool) => `${server}/${tool}`,
  (server, tool) => `${tool} (${server} MCP)`,
];

/** The forwarded tool a permission title names, if the whole trimmed title is exactly one of the known forms. */
export function forwardedToolTitle(title: string | undefined, servers: Array<{ name: string; tools: string[] }>): { server: string; tool: string } | undefined {
  const subject = title?.trim();
  if (!subject) return undefined;
  for (const server of servers) {
    for (const tool of server.tools) {
      if (forwardedTitleForms.some((form) => form(server.name, tool) === subject)) return { server: server.name, tool };
    }
  }
  return undefined;
}

const READ_KINDS = new Set(["read", "search", "think", "fetch"]);

const CONDUCTOR_FORBIDDEN_KINDS = new Set(["edit", "delete", "move", "execute"]);

/**
 * How a permission title names an MCP tool, each reading the server and the tool out of a whole title. Whole title only,
 * as for `forwardedTitleForms`, so a shell command cannot pass as one. `mcp.<server>.<tool>` is what codex titles its
 * calls with (seen with a real conductor); the permission request itself carries no title, see the gateway's remembered titles.
 */
const MCP_TITLE_SHAPES: Array<{ shape: RegExp; read: (m: RegExpExecArray) => { server: string; tool: string } | undefined }> = [
  { shape: /^@([\w.-]+)\/([\w.-]+)$/, read: (m) => pair(m[1], m[2]) },
  { shape: /^([\w.-]+): ?([\w.-]+)$/, read: (m) => pair(m[1], m[2]) },
  { shape: /^mcp__([A-Za-z0-9.-]+)__([\w.-]+)$/, read: (m) => pair(m[1], m[2]) },
  { shape: /^([\w.-]+) \(([\w.-]+) MCP\)$/, read: (m) => pair(m[2], m[1]) },
  // Server names have no dots and the tool is one segment, so a title with more segments is not this shape.
  { shape: /^mcp\.([\w-]+)\.([\w-]+)$/, read: (m) => pair(m[1], m[2]) },
];

function pair(server: string | undefined, tool: string | undefined): { server: string; tool: string } | undefined {
  return server && tool ? { server, tool } : undefined;
}

/** The server and tool a permission title names, if the whole trimmed title is exactly one of the known MCP shapes. */
export function mcpToolOfTitle(title: string | undefined): { server: string; tool: string } | undefined {
  const subject = title?.trim();
  if (!subject) return undefined;
  for (const { shape, read } of MCP_TITLE_SHAPES) {
    const match = shape.exec(subject);
    const found = match && read(match);
    if (found) return found;
  }
  return undefined;
}

/**
 * Whether the whole title names one of Tacet's own tools: `tools` on `server`, the reserved server name no configured
 * MCP server may take. A shell command or another server's tool never reads as one (see `mcpToolOfTitle`).
 */
export function isOwnToolTitle(title: string | undefined, server: string, tools: readonly string[]): boolean {
  const named = mcpToolOfTitle(title);
  return Boolean(named && named.server === server && tools.includes(named.tool));
}

/**
 * The conductor's brief says it does not edit the project or run commands; this makes the gateway hold it to that.
 * Refused: a request whose kind changes files or runs a command, and any request with no kind at all unless its title
 * names a tool on one of `servers`. Kiro sends its shell commands with no kind and the command as the title (seen with
 * a real conductor), so a missing kind cannot be read as harmless. Refused as the blocklist is: the reject option if
 * there is one.
 *
 * One exception, whatever the kind: a title that names a tool on one of `servers`, the MCP servers the conductor was given.
 * Codex calls its MCP tools "execute", so the kind cannot tell them from a shell command; the title can, because it must
 * be exactly an MCP shape naming a server the conductor holds. A command, or a title naming another server, is refused as before.
 */
export function conductorMayNot(request: PermissionRequest, servers: string[] = []): PermissionDecision | undefined {
  const named = mcpToolOfTitle(request.title);
  if (named && servers.includes(named.server)) return undefined;
  const refused = request.toolKind ? CONDUCTOR_FORBIDDEN_KINDS.has(request.toolKind) : true;
  if (!refused) return undefined;
  const reject = request.options.find((o) => o.kind === "reject_once");
  const reason = "the conductor does not change files or run commands; start a worker for it";
  return reject ? { outcome: "selected", optionId: reject.optionId, reason } : { outcome: "cancelled", reason };
}

/** Either a decision the gateway can give at once, or "card": a human must decide. */
export function evaluatePermission(
  mode: TrustMode,
  request: PermissionRequest,
  blocklist: RegExp[] = defaultBlocklist,
): PermissionDecision | "card" {
  const subject = request.title ?? "";
  const blocked = blocklist.find((pattern) => pattern.test(subject));
  if (blocked) {
    const reject = request.options.find((o) => o.kind === "reject_once");
    const reason = `blocklist: ${blocked.source}`;
    return reject ? { outcome: "selected", optionId: reject.optionId, reason } : { outcome: "cancelled", reason };
  }

  const once = request.options.find((o) => o.kind === "allow_once");
  const always = request.options.find((o) => o.kind === "allow_always");
  if (mode === "ask") {
    if (once && request.toolKind && READ_KINDS.has(request.toolKind)) {
      return { outcome: "selected", optionId: once.optionId, reason: "ask mode: reads are allowed" };
    }
    return "card";
  }
  const chosen = mode === "trust" ? (always ?? once) : once;
  if (!chosen) return { outcome: "cancelled", reason: `no option that ${mode} mode may select` };
  return { outcome: "selected", optionId: chosen.optionId, reason: `${mode} mode: ${chosen.kind}` };
}
