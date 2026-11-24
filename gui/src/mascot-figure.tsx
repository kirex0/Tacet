/** @jsxRuntime automatic */
/** @jsxImportSource react */
import type { CSSProperties } from "react";
import type { Motion } from "../../src/theme/appearance.ts";
import type { ConductorState } from "../../src/core/types.ts";
import type { MascotState } from "../../src/theme/mascot.ts";

// Kept apart from mascot.tsx so tests can render it under node: nothing here touches the DOM.

/** A theme author's art is text and is shown as written; only the built-in mascot is drawn as a vector figure. */
export const mascotIsText = (custom: boolean): boolean => custom;

/** How long the vector figure's bow runs. It is drawn for this length; a theme's text bow keeps its own. */
export const FIGURE_BOW_MS = 3200;

/** The words beside the mascot, from the connection, the conductor and then the pose he is in. `running` is how many workers he counts as working. */
export function conductorLine({ live, conductor, tool, state, running }: { live: boolean; conductor: ConductorState; tool: string | null | undefined; state: MascotState; running: number }): string {
  if (!live) return "Reconnecting…";
  if (conductor === "failed") return "Stopped";
  if (conductor === "starting") return "Starting";
  switch (state) {
    case "conducting":
      return running === 1 ? "1 worker running" : `${running} workers running`;
    case "thinking":
      return tool ? tool.replace(/_/g, " ") : "Thinking";
    case "bow":
      return "Done";
    case "asleep":
      return "Asleep";
    case "waiting":
      return "Quiet";
  }
}

/**
 * The built-in figure. The markup is the same for every state: CSS shows the baton, the z's and the right set of eyes
 * and runs every movement, all keyed off data-state and data-motion. Body is currentColor; the eyes are holes in --bg.
 */
export function MascotFigure({ state, motion, bowMs, color }: { state: MascotState; motion: Motion; bowMs: number; color?: string }) {
  const style = { ...(color ? { color } : {}), "--bow-ms": `${bowMs}ms` } as CSSProperties;
  return (
    <svg className="mascot-svg" viewBox="52 70 216 110" data-state={state} data-motion={motion} aria-hidden="true" style={style}>
      <g className="m-zs" fill="none" stroke="var(--text)" strokeLinecap="round" strokeLinejoin="round">
        <path className="m-z m-z1" d="M245 50 H259 L245 64 H259" strokeWidth="3.6" />
        <path className="m-z m-z2" d="M265 32 H284 L265 53 H284" strokeWidth="4.4" />
      </g>
      <g className="m-body">
        <line className="m-baton" x1="247" y1="78" x2="275" y2="20" stroke="var(--text)" strokeWidth="5.5" strokeLinecap="round" />
        <g fill="currentColor">
          <rect x="59" y="77" width="28" height="96" rx="14" />
          <rect x="233" y="77" width="28" height="96" rx="14" />
          <rect x="73" y="103" width="174" height="44" />
        </g>
        <g className="m-eyes">
          <g className="m-blink">
            <g className="m-eyes-open" fill="var(--bg)">
              <circle cx="136" cy="125" r="11" />
              <circle cx="184" cy="125" r="11" />
            </g>
            <g className="m-eyes-bow" fill="none" stroke="var(--bg)" strokeWidth="6.5" strokeLinecap="round">
              <path d="M124 128 A12 11 0 0 1 148 128" />
              <path d="M172 128 A12 11 0 0 1 196 128" />
            </g>
            <g className="m-eyes-shut" fill="var(--bg)">
              <rect x="124" y="121.75" width="24" height="6.5" rx="3.25" />
              <rect x="172" y="121.75" width="24" height="6.5" rx="3.25" />
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
}
