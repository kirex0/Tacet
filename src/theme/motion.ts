/**
 * Which frame of a theme's animation shows when. Pure: both UI surfaces import this, so it uses no Node APIs.
 */
import type { ConductorState, WorkerInfo } from "../core/types.js";
import type { Motion } from "./appearance.js";
import type { Frames, ResolvedTheme } from "./resolve.js";
import type { DisplayState } from "./schema.js";
import { displayState, isActive } from "./states.js";

/** Which frame of an animation shows at a time. Pure. */
export function frameAt(frames: Frames, elapsedMs: number, once = false): string {
  const count = frames.frames.length;
  if (count === 0) return "";
  const step = Math.max(0, Math.floor(elapsedMs / Math.max(1, frames.interval)));
  return frames.frames[once ? Math.min(step, count - 1) : step % count] ?? "";
}

/** The glyph for a worker now: its finish flourish while one is playing and the state still matches it, else its state's frame. */
export function workerGlyph(theme: ResolvedTheme, state: DisplayState, nowMs: number, motion: Motion, finish?: { kind: "done" | "failed"; startedMs: number }): string {
  const own = theme.worker[state];
  if (motion === "off") return own.frames[0] ?? "";
  const flourish = finish ? theme.finish[finish.kind] : undefined;
  if (finish && finish.kind === state && flourish && flourish.frames.length > 0) {
    const elapsed = nowMs - finish.startedMs;
    if (elapsed < flourish.frames.length * flourish.interval) return frameAt(flourish, elapsed, true);
  }
  // Only a state that is doing something moves; a resting glyph stays on its first frame.
  return isActive(state) ? frameAt(own, nowMs) : (own.frames[0] ?? "");
}

/** True when something on screen should be moving at the calm level. */
export function calmActive(workers: Iterable<WorkerInfo>, conductor: ConductorState, finishing: boolean): boolean {
  if (finishing || conductor === "thinking" || conductor === "starting") return true;
  for (const worker of workers) if (isActive(displayState(worker))) return true;
  return false;
}
