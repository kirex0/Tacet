/**
 * The word and colour the GUI gives a worker. Both come from the shared display state, so a worker reads the same
 * here as in the terminal: stopped after reporting done is reported, and a worker that is waiting is waiting.
 */
import type { WorkerInfo } from "../../src/core/types.ts";
import type { DisplayState } from "../../src/theme/schema.ts";
import { displayState } from "../../src/theme/states.js";

/** What a worker is doing, in the one word shown to people. */
export type Phase = "working" | "waiting" | "blocked" | "ready" | "stopped" | "failed";

export type Tone = "accent" | "green" | "amber" | "red" | "neutral";

// The terminal's colour for each state, in the GUI's words: accent, amber, green, red and neutral.
const PHASE_OF_STATE: Record<DisplayState, Phase> = {
  starting: "working",
  running: "working",
  stopping: "working",
  waiting: "waiting",
  idle: "ready",
  done: "ready",
  failed: "failed",
  stopped: "stopped",
};

export function phaseOf(worker: Pick<WorkerInfo, "state" | "waitingOn" | "stopping" | "lastReport">): Phase {
  const shown = displayState(worker);
  // A worker that is not running and whose last report says blocked needs a person, however the gateway came to write that report
  // (the worker said it, or the project's checks failed on its work). It must not read as reported.
  if (shown === "idle" && worker.lastReport?.status === "blocked") return "blocked";
  return PHASE_OF_STATE[shown];
}

export const PHASE_LABEL: Record<Phase, string> = {
  working: "Working",
  waiting: "Waiting on you",
  blocked: "Blocked",
  ready: "Reported",
  stopped: "Closed",
  failed: "Failed",
};

export const PHASE_TONE: Record<Phase, Tone> = {
  working: "accent",
  waiting: "amber",
  blocked: "amber",
  ready: "green",
  stopped: "neutral",
  failed: "red",
};

/**
 * What one worker's own status says. The same as PHASE_LABEL, except a stopped worker is "Stopped": "Closed" is the name of
 * the Board's lane for stopped and failed workers together, and read beside one worker it sounds like a state of the task.
 */
export const STATUS_LABEL: Record<Phase, string> = { ...PHASE_LABEL, stopped: "Stopped" };

/** Who stopped a worker, as a person would say it. Tacet is the gateway closing a worker itself, such as a reviewer that finished. */
const STOPPED_BY: Record<NonNullable<WorkerInfo["stoppedBy"]>, string> = { human: "you", conductor: "the conductor", tacet: "Tacet" };

/**
 * "you", "the conductor" or "Tacet" for a stopped worker; nothing for one that is not stopped or was stopped before this was recorded.
 * A worker stopped after it reported is shown as Reported, but it was still stopped by someone, so this does not look at the phase.
 */
export function stoppedWho(worker: Pick<WorkerInfo, "state" | "waitingOn" | "stopping" | "lastReport" | "stoppedBy">): string | undefined {
  if (worker.state !== "stopped" || !worker.stoppedBy) return undefined;
  return STOPPED_BY[worker.stoppedBy];
}

/** "Stopped by you" for a worker shown as Stopped whose stopper is known, for a title and an accessible name. Nothing otherwise: the one-word status says the rest. */
export function stoppedPhrase(worker: Pick<WorkerInfo, "state" | "waitingOn" | "stopping" | "lastReport" | "stoppedBy">): string | undefined {
  const who = stoppedWho(worker);
  return who && phaseOf(worker) === "stopped" ? `${STATUS_LABEL.stopped} by ${who}` : undefined;
}
