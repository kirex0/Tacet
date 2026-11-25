/**
 * A worker's recent steps: one entry per tool call, and how a shell command among them reads. Pure and DOM-free, so tests can drive it.
 */

/** One tool call, as the reducer keeps it. Times are the gateway's event times, so a replay gives the same durations. */
export interface Step {
  id: string;
  title: string;
  status: string;
  kind?: string;
  command?: string;
  /** The adapter kept only the start of a very long command line. */
  commandTruncated?: boolean;
  description?: string;
  output?: string;
  exitCode?: number;
  startedAt?: string;
  endedAt?: string;
}

export const isFinished = (status: string): boolean => status === "completed" || status === "failed";

/** True for a shell call: the agent said it executes, or its input named a command line. */
export const isCommand = (step: Step): boolean => step.kind === "execute" || step.command !== undefined;

/** The command line to show: the input's, else the title, which claude-agent-acp sets to the command. */
export const commandLine = (step: Step): string => (step.command ?? step.title).trim();

/** A command too long to show whole at a glance: it shows clamped, and expands on click. */
export const isLong = (command: string, truncated = false): boolean => truncated || command.includes("\n") || command.length > 140;

/** "0.4s", "12s", "3m 05s". Undefined when either time is missing or unreadable. */
export function duration(startedAt?: string, endedAt?: string): string | undefined {
  if (!startedAt || !endedAt) return undefined;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
}

/**
 * What the right-hand side of a command step says, and whether it passed. A command that completed with no exit code
 * reads as done, not passed: Claude Code accepts some non-zero codes, such as grep's "no matches", as a success.
 */
export function commandOutcome(step: Step): { tone: "running" | "passed" | "done" | "failed"; label: string } {
  const took = duration(step.startedAt, step.endedAt);
  const parts = (...items: Array<string | undefined>) => items.filter(Boolean).join(" · ");
  if (step.status === "failed" || (step.exitCode !== undefined && step.exitCode !== 0)) {
    return { tone: "failed", label: parts("failed", step.exitCode !== undefined ? `exit ${step.exitCode}` : undefined, took) };
  }
  if (step.status === "completed") return step.exitCode === 0 ? { tone: "passed", label: parts("passed", took) } : { tone: "done", label: parts("done", took) };
  return { tone: "running", label: step.status === "pending" ? "pending" : "running" };
}

/** The output preview's heading: how many lines it shows. */
export function outputLabel(output: string): string {
  const lines = output.split("\n").length;
  return `Output · ${lines === 1 ? "1 line" : `last ${lines} lines`}`;
}

/** Folds one tool update into a worker's steps: one entry per call, updated in place, at most the last `keep`. */
export function foldStep(
  steps: Step[],
  update: { toolCallId: string; title?: string; toolKind?: string; status?: string; command?: string; commandTruncated?: boolean; description?: string; output?: string; exitCode?: number },
  at: string,
  keep = 12,
): Step[] {
  const before = steps.find((s) => s.id === update.toolCallId);
  if (!before && !update.title) return steps;
  const status = update.status ?? before?.status ?? "?";
  const entry: Step = {
    id: update.toolCallId,
    title: update.title ?? before!.title,
    status,
    kind: update.toolKind ?? before?.kind,
    command: update.command ?? before?.command,
    // The adapter only ever says true, and caps every update alike, so once cut a step stays marked.
    commandTruncated: update.commandTruncated || before?.commandTruncated || undefined,
    description: update.description ?? before?.description,
    output: update.output ?? before?.output,
    exitCode: update.exitCode ?? before?.exitCode,
    startedAt: before?.startedAt ?? at,
    endedAt: before?.endedAt ?? (isFinished(status) ? at : undefined),
  };
  for (const key of Object.keys(entry) as Array<keyof Step>) if (entry[key] === undefined) delete entry[key];
  const list = before ? steps.map((s) => (s === before ? entry : s)) : [...steps, entry];
  return list.slice(-keep);
}
