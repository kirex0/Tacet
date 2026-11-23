/**
 * The mascot: a one-line conductor styled on the multi-bar rest. Which pose he is in and which frame shows
 * when, for both surfaces. Pure: the GUI imports this file, so it uses no Node APIs.
 */
import type { ConductorState } from "../core/types.js";
import type { Motion } from "./appearance.js";
import { frameAt } from "./motion.js";
import type { Frames } from "./resolve.js";
import { MASCOT_ANIMATIONS, type Animation, type DisplayState, type MascotAnimation, type MascotFile, type Role } from "./schema.js";
import { isActive } from "./states.js";

export type MascotState = "waiting" | "conducting" | "thinking" | "bow" | "asleep";
export const SLEEP_AFTER_MS = 5 * 60_000;
/** While waiting at full motion, he blinks once in each window this long. */
export const BLINK_EVERY_MS = 4000;
const DEFAULT_INTERVAL = 200;
const MAX_BOW_MS = 1200;

// 1 cell for the left baton, 7 of body, 3 for the right baton or the z's: every frame is 11 wide.
const pose = (left: string, body: string, right: string) => `${left}${body}${right}`.padEnd(11);
const calm = (body: string, right = "") => pose(" ", body, right);
const asleep = (body: string, z: string) => pose(" ", body, ` ${z}`);

export const DEFAULT_MASCOT: Record<MascotAnimation, Required<Animation>> = {
  waiting: { frames: [calm("┣━•━•━┫")], asciiFrames: [calm("|-o-o-|")], interval: 200 },
  blink: { frames: [calm("┣━-━-━┫")], asciiFrames: [calm("|-_-_-|")], interval: 200 },
  conducting: {
    frames: [calm("┣━•━•━┫", "/"), calm("┣━•━•━┫", "─"), calm("┣━•━•━┫", "\\"), pose("\\", "┣━•━•━┫", "")],
    asciiFrames: [calm("|-o-o-|", "/"), calm("|-o-o-|", "-"), calm("|-o-o-|", "\\"), pose("\\", "|-o-o-|", "")],
    interval: 250,
  },
  thinking: {
    frames: [calm("┣•━•━━┫"), calm("┣━•━•━┫"), calm("┣━━•━•┫"), calm("┣━•━•━┫")],
    asciiFrames: [calm("|o-o--|"), calm("|-o-o-|"), calm("|--o-o|"), calm("|-o-o-|")],
    interval: 300,
  },
  bow: {
    frames: [calm("┣━•━•━┫"), calm("┳━ᵕ━ᵕ━┳"), calm("┳━ᵕ━ᵕ━┳"), calm("┣━•━•━┫")],
    asciiFrames: [calm("|-o-o-|"), calm("T-u-u-T"), calm("T-u-u-T"), calm("|-o-o-|")],
    interval: 250,
  },
  asleep: { frames: [asleep("┣━-━-━┫", "zZ"), asleep("┣━-━-━┫", "z")], asciiFrames: [asleep("|-_-_-|", "zZ"), asleep("|-_-_-|", "z")], interval: 800 },
};

/** `custom` is true when the theme draws at least one animation itself; the GUI then shows that text, not its vector figure. */
export interface ResolvedMascot { frames: Record<MascotAnimation, Frames>; width: number; role?: Role; bowMs: number; custom: boolean }

const cells = (s: string) => [...s].length;

/** Built-in frames with the theme's own laid over them, every frame right-padded with spaces to one shared width. */
export function resolveMascot(file: MascotFile | undefined, ascii: boolean): ResolvedMascot {
  const picked = {} as Record<MascotAnimation, Frames>;
  for (const name of MASCOT_ANIMATIONS) {
    const own = file?.[name];
    const anim: Animation = own ?? DEFAULT_MASCOT[name];
    const interval = own ? (own.interval ?? DEFAULT_INTERVAL) : DEFAULT_MASCOT[name].interval;
    picked[name] = { frames: ascii && anim.asciiFrames ? anim.asciiFrames : anim.frames, interval };
  }
  // Like a worker's finish flourish: a long bow is cut rather than left to run on.
  picked.bow = { ...picked.bow, frames: picked.bow.frames.slice(0, Math.max(1, Math.floor(MAX_BOW_MS / picked.bow.interval))) };

  const width = Math.max(...MASCOT_ANIMATIONS.flatMap((n) => picked[n].frames.map(cells)));
  const frames = {} as Record<MascotAnimation, Frames>;
  for (const name of MASCOT_ANIMATIONS) frames[name] = { frames: picked[name].frames.map((f) => f.padEnd(width + f.length - cells(f))), interval: picked[name].interval };
  const result: ResolvedMascot = { frames, width, bowMs: frames.bow.frames.length * frames.bow.interval, custom: MASCOT_ANIMATIONS.some((n) => file?.[n] !== undefined) };
  if (file?.color) result.role = file.color;
  return result;
}

/** Any working worker beats a bow, which beats thinking, which beats sleep; any activity wakes him. */
export function mascotState(input: { workers: Iterable<DisplayState>; conductor: ConductorState; bowing: boolean; msSinceActivity: number; sleepAfterMs?: number }): MascotState {
  for (const worker of input.workers) if (isActive(worker)) return "conducting";
  if (input.bowing) return "bow";
  if (input.conductor === "thinking" || input.conductor === "starting") return "thinking";
  return input.msSinceActivity >= (input.sleepAfterMs ?? SLEEP_AFTER_MS) ? "asleep" : "waiting";
}

/** True when the change of one worker's display state should start a bow. */
export function bowsOn(before: DisplayState | undefined, next: DisplayState, others: Iterable<DisplayState>): boolean {
  if (before === undefined || !isActive(before) || next !== "done") return false;
  for (const other of others) if (isActive(other)) return false;
  return true;
}

/** Whether a redraw clock is needed for this state at this motion level. */
export function mascotMoving(state: MascotState, motion: Motion): boolean {
  if (motion === "off") return false;
  return motion === "full" || state === "conducting" || state === "thinking" || state === "bow";
}

export function mascotFrame(mascot: ResolvedMascot, state: MascotState, nowMs: number, motion: Motion, bowStartedMs?: number): string {
  const { frames } = mascot;
  const still = frames.waiting.frames[0] ?? "";
  if (motion === "off") return state === "bow" ? still : (frames[state].frames[0] ?? "");
  switch (state) {
    case "bow": {
      const elapsed = bowStartedMs === undefined ? Infinity : nowMs - bowStartedMs;
      return elapsed >= mascot.bowMs ? still : frameAt(frames.bow, elapsed, true);
    }
    case "conducting":
    case "thinking":
      return frameAt(frames[state], nowMs);
    case "waiting": {
      if (motion === "calm") return still;
      const t = nowMs % BLINK_EVERY_MS;
      return t < frames.blink.frames.length * frames.blink.interval ? frameAt(frames.blink, t, true) : frameAt(frames.waiting, nowMs);
    }
    case "asleep":
      return motion === "calm" ? (frames.asleep.frames[0] ?? "") : frameAt(frames.asleep, nowMs);
  }
}

/** The colour role he wears: a bow is a success and sleep is faint whatever the theme says; its own colour replaces the rest. */
export function mascotRole(state: MascotState, own?: Role): Role {
  if (state === "asleep") return "textFaint";
  if (state === "bow") return "success";
  return own ?? (state === "thinking" ? "accent2" : "accent");
}
