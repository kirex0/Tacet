/** Turns a verification into words. Pure and free of Node imports, so the web GUI can use it too. */
import type { Verification } from "./types.js";

/** Why a verification failed: the failed check names, then `not met: ` and the unmet conditions; empty when nothing failed. */
export function verificationReason(v: Pick<Verification, "checks" | "acceptance">): string {
  const checks = v.checks.filter((c) => !c.passed).map((c) => c.name);
  const unmet = (v.acceptance ?? []).filter((a) => !a.passed).map((a) => a.condition);
  const parts: string[] = [];
  if (checks.length) parts.push(checks.join(", "));
  if (unmet.length) parts.push(`not met: ${unmet.join("; ")}`);
  return parts.join("; ");
}

/** The line for a failed verification. Only conditions unmet reads as that, not as a failed check. */
export function failedLine(workerId: string, v: Pick<Verification, "checks" | "acceptance">): string {
  const reason = verificationReason(v);
  const onlyConditions = v.checks.every((c) => c.passed);
  if (onlyConditions && reason) return `Worker ${workerId}'s branch does not meet its conditions: ${reason.replace(/^not met: /, "")}`;
  return reason ? `Checks failed on worker ${workerId}'s branch: ${reason}` : `Checks failed on worker ${workerId}'s branch`;
}
