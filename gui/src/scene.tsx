import { createContext, useContext, useSyncExternalStore } from "react";
import type { WorkerInfo } from "../../src/core/types.ts";
import type { Motion } from "../../src/theme/appearance.ts";
import { frameAt, workerGlyph } from "../../src/theme/motion.ts";
import type { ResolvedTheme } from "../../src/theme/resolve.ts";
import { displayState, isActive } from "../../src/theme/states.ts";

/** What the animated parts need: the drawn theme, how much may move, and whether anything on screen is moving. */
export interface MotionValue { theme: ResolvedTheme | null; motion: Motion; calm: boolean }
export const MotionContext = createContext<MotionValue>({ theme: null, motion: "off", calm: false });

// One clock for every animated glyph. It runs only while something subscribed to it is on screen and the tab is visible,
// and ticks ten times a second, which is finer than any frame interval a theme is likely to use.
const TICK_MS = 100;
const listeners = new Set<() => void>();
let now = 0;
let frame = 0;
let last = 0;

const loop = (time: number) => {
  frame = 0;
  if (listeners.size === 0 || document.hidden) return;
  if (time - last >= TICK_MS) {
    last = time;
    now = time;
    for (const listener of [...listeners]) listener();
  }
  frame = requestAnimationFrame(loop);
};

const resume = () => {
  if (frame === 0 && listeners.size > 0 && !document.hidden) frame = requestAnimationFrame(loop);
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) document.addEventListener("visibilitychange", resume);
  resume();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    document.removeEventListener("visibilitychange", resume);
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
  };
}

const never = () => () => {};
const getNow = () => now;
const atStart = () => 0;

/** The shared clock's time in ms while `running`, else 0, so a resting glyph shows its first frame and costs nothing. */
function useClock(running: boolean): number {
  return useSyncExternalStore(running ? subscribe : never, running ? getNow : atStart);
}

/** A worker's glyph in the theme's own animation. Shows nothing when the theme has none for the state. */
export function WorkerGlyph({ worker }: { worker: WorkerInfo }) {
  const { theme, motion, calm } = useContext(MotionContext);
  const state = displayState(worker);
  const moving = Boolean(theme) && calm && motion !== "off" && isActive(state);
  const time = useClock(moving);
  if (!theme) return null;
  const glyph = workerGlyph(theme, state, time, motion);
  return (
    <span className="glyph" aria-hidden="true" style={{ minWidth: `${theme.workerWidth}ch` }}>
      {glyph}
    </span>
  );
}

/** The theme's thinking frames, for beside the conductor's working state. */
export function ThinkingGlyph() {
  const { theme, motion, calm } = useContext(MotionContext);
  const time = useClock(Boolean(theme) && calm && motion !== "off");
  if (!theme) return null;
  const glyph = motion === "off" ? (theme.thinking.frames[0] ?? "") : frameAt(theme.thinking, time);
  return (
    <span className="glyph" aria-hidden="true">
      {glyph}
    </span>
  );
}
