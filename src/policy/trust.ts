import type { PermissionDecision, PermissionRequest } from "../core/types.js";

/**
 * How tool-permission requests are answered without a human.
 * - ask: reads are approved; everything else becomes a card.
 * - standard: approve, but never grant a standing "always" permission.
 * - trust: approve, and accept "always" grants.
 * The blocklist is refused in every mode.
 */
export type TrustMode = "ask" | "standard" | "trust";

/** Commands that are never auto-approved and never offered as a card. */
export const defaultBlocklist: RegExp[] = [
  /\bgit\s+push\b.*(--force\b|--force-with-lease\b|\s-f\b)/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i,
  /\bgh\s+release\s+create\b/i,
  /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~)(\s|$)/i,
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

const CONDUCTOR_FORBIDDEN_KINDS = new Set(["edit", "delete", "move"]);

/**
 * The conductor's brief says it does not edit the project; this makes the gateway hold it to that. Only the
 * kinds that change files are refused, since the conductor's own tools and read-only commands arrive as
 * "other" or "execute". Refused as the blocklist is: the request's reject option if it has one.
 */
export function conductorMayNot(request: PermissionRequest): PermissionDecision | undefined {
  if (!request.toolKind || !CONDUCTOR_FORBIDDEN_KINDS.has(request.toolKind)) return undefined;
  const reject = request.options.find((o) => o.kind === "reject_once");
  const reason = "the conductor does not change files; start a worker for it";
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
