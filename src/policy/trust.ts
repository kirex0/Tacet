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

const READ_KINDS = new Set(["read", "search", "think", "fetch"]);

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
