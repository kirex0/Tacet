/**
 * Which MCP tool calls are allowed, need the human, or are refused. Pure: no I/O.
 *
 * Rules are name globs; `*` is the only wildcard, matching any run of characters, and the whole name must match.
 * With no matching rule, a tool is trusted only as far as it says it is read-only (design amendment A4).
 */
import type { TrustMode } from "../policy/trust.js";
import type { McpToolRules } from "./registry.js";

export type McpVerdict = "allow" | "card" | "deny";

export interface RuledTool {
  name: string;
  annotations?: Record<string, unknown>;
}

/** Case-sensitive, whole-name match. Everything but `*` is literal, so a name with dots or brackets is safe. */
export function globMatches(glob: string, name: string): boolean {
  const parts = glob.split("*");
  if (parts.length === 1) return glob === name;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (name.length < first.length + last.length || !name.startsWith(first) || !name.endsWith(last)) return false;
  // Each middle piece must appear in order, between the fixed start and end.
  let at = first.length;
  const end = name.length - last.length;
  for (const piece of parts.slice(1, -1)) {
    const found = name.indexOf(piece, at);
    if (found < 0 || found + piece.length > end) return false;
    at = found + piece.length;
  }
  return true;
}

const anyMatches = (globs: string[] | undefined, name: string) => (globs ?? []).some((g) => globMatches(g, name));

/** True for a tool the server marks `readOnlyHint: true`, or one the human listed under `readOnly`. */
export function isReadOnly(rules: McpToolRules | undefined, tool: RuledTool): boolean {
  return tool.annotations?.readOnlyHint === true || anyMatches(rules?.readOnly, tool.name);
}

/** The first list with a matching glob wins, in the order deny, allow, card. Otherwise read-only tools pass and the rest follow the trust mode. */
export function decide(rules: McpToolRules | undefined, tool: RuledTool, trustMode: TrustMode): McpVerdict {
  if (anyMatches(rules?.deny, tool.name)) return "deny";
  if (anyMatches(rules?.allow, tool.name)) return "allow";
  if (anyMatches(rules?.card, tool.name)) return "card";
  if (isReadOnly(rules, tool)) return "allow";
  return trustMode === "trust" ? "allow" : "card";
}
