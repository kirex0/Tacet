import type { PermissionDecision, PermissionRequest } from "../core/types.js";

/**
 * How tool-permission requests are answered without a human.
 * - ask: nothing is auto-approved (cards arrive in M2; until then the request is declined).
 * - standard: approve, but never grant a standing "always" permission.
 * - trust: approve, and accept "always" grants.
 */
export type TrustMode = "ask" | "standard" | "trust";

export function decidePermission(mode: TrustMode, request: PermissionRequest): PermissionDecision {
  if (mode === "ask") {
    return { outcome: "cancelled", reason: "trust mode is ask and cards are not built yet" };
  }
  const once = request.options.find((o) => o.kind === "allow_once");
  const always = request.options.find((o) => o.kind === "allow_always");
  const chosen = mode === "trust" ? (always ?? once) : (once ?? undefined);
  if (!chosen) {
    return { outcome: "cancelled", reason: `no option that ${mode} mode may select` };
  }
  return { outcome: "selected", optionId: chosen.optionId, reason: `${mode} mode: ${chosen.kind}` };
}
