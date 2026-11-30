/**
 * What the conversation says about how long the conductor's turn has taken. Pure, so tests can drive it.
 * A turn that is only slow looks the same as one that is hung, so the time since anything last happened is said too.
 */
import { formatClock } from "./clock.js";

/** Quiet this long, the line starts to say so. */
export const QUIET_AFTER_S = 20;
/** Quiet this long, the line says the agent is probably not answering and that the person can interrupt. */
export const STALLED_AFTER_S = 120;

export interface TurnClock {
  /** The turn's age: `1:05`. */
  elapsed: string;
  /** Set from 20 seconds without activity: `no activity for 0:45`. */
  quiet?: string;
  /** The same time alone, `0:45`, for a place too narrow for the sentence. Set whenever `quiet` is. */
  quietFor?: string;
  /** Set from 2 minutes without activity: the whole sentence, with the time in it. */
  stalled?: string;
}

/**
 * What to show for a turn that began at `startedAt` and last did something at `lastActivityAt` (ISO times), at `now` (ms).
 * Undefined when there is no turn or its start cannot be read. Without a readable last activity the start stands in.
 */
export function turnClock(startedAt: string | undefined, lastActivityAt: string | undefined, now: number): TurnClock | undefined {
  const start = startedAt ? Date.parse(startedAt) : NaN;
  if (Number.isNaN(start)) return undefined;
  const last = lastActivityAt ? Date.parse(lastActivityAt) : NaN;
  const quietS = Math.max(0, (now - (Number.isNaN(last) ? start : Math.max(last, start))) / 1000);
  const elapsed = formatClock((now - start) / 1000);
  if (quietS < QUIET_AFTER_S) return { elapsed };
  const quietFor = formatClock(quietS);
  const quiet = `no activity for ${quietFor}`;
  if (quietS < STALLED_AFTER_S) return { elapsed, quiet, quietFor };
  return { elapsed, quiet, quietFor, stalled: `Still waiting on the agent. No activity for ${formatClock(quietS)}. You can interrupt it.` };
}
