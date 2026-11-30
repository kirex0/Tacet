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

const seconds = (s: number): string => (s < 1 ? "<1s" : `${Math.round(s)}s`);

/** The line for a verification that passed: which checks ran and how long each took, else which conditions held. */
export function passedLine(workerId: string, v: Pick<Verification, "checks" | "acceptance">): string {
  if (v.checks.length > 0) return `Checks passed on worker ${workerId}'s branch: ${v.checks.map((c) => `${c.name} (${seconds(c.seconds)})`).join(", ")}`;
  if ((v.acceptance ?? []).length > 0) return `Worker ${workerId}'s branch meets its conditions`;
  return `Checks passed on worker ${workerId}'s branch`;
}

export type ChangedCheck = NonNullable<Verification["changedChecks"]>[number];

/** The script text as quoted in a sentence: long ones are cut, since the sentence is for reading. */
const quoted = (script: string, max = 120): string => `"${script.length > max ? `${script.slice(0, max - 1)}\u2026` : script}"`;

/** What happened to one check's script, in words: `test was "a", now "b"`, `test is new: "b"` or `test was removed`. */
export function changedCheckPhrase(c: ChangedCheck): string {
  if (c.from === undefined) return `${c.name} is new: ${quoted(c.to ?? "")}`;
  if (c.to === undefined) return `${c.name} was removed`;
  return `${c.name} was ${quoted(c.from)}, now ${quoted(c.to)}`;
}

/** Says that a worker changed what a check runs; undefined when it did not. */
export function changedChecksLine(workerId: string, v: Pick<Verification, "changedChecks">): string | undefined {
  if (!v.changedChecks?.length) return undefined;
  return `Worker ${workerId} changed what a check runs: ${v.changedChecks.map(changedCheckPhrase).join("; ")}`;
}

/** The package script a check's command runs, when it runs one: `npm test`, `npm run x`, `pnpm x`, `yarn run x` and the like. */
export function scriptOf(command: string): string | undefined {
  const m = /^\s*(?:npm\s+(?:run|run-script)\s+|npm\s+(?=test\b)|pnpm\s+(?:run\s+)?|yarn\s+(?:run\s+)?)([\w:.@/-]+)(?:\s+--(?:\s.*)?|\s*)$/.exec(command);
  return m?.[1];
}

function scriptsOf(packageJson: string | undefined): Record<string, string> | undefined {
  if (packageJson === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(packageJson);
    if (!parsed || typeof parsed !== "object") return undefined;
    const scripts = (parsed as { scripts?: unknown }).scripts;
    if (scripts === undefined) return {};
    if (!scripts || typeof scripts !== "object") return undefined;
    return Object.fromEntries(Object.entries(scripts).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return undefined;
  }
}

/**
 * The checks whose package script differs between two versions of package.json. A check that is not a package script is
 * ignored, and so is everything when either text is missing or unreadable: the answer is information, never a reason to fail.
 */
export function changedChecks(checks: ReadonlyArray<{ name: string; command: string }>, before: string | undefined, after: string | undefined): ChangedCheck[] {
  const was = scriptsOf(before);
  const now = scriptsOf(after);
  if (!was || !now) return [];
  const found: ChangedCheck[] = [];
  for (const check of checks) {
    const script = scriptOf(check.command);
    if (!script || was[script] === now[script]) continue;
    found.push({ name: check.name, script, ...(was[script] !== undefined ? { from: was[script] } : {}), ...(now[script] !== undefined ? { to: now[script] } : {}) });
  }
  return found;
}
