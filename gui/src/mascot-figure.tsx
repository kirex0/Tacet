/** @jsxRuntime automatic */
/** @jsxImportSource react */
import type { CSSProperties } from "react";
import type { Motion } from "../../src/theme/appearance.ts";
import type { MascotState } from "../../src/theme/mascot.ts";

// Kept apart from mascot.tsx so tests can render it under node: nothing here touches the DOM.

/** What the vector figure shows for a state: eye shape, where the baton rests, how far the eyes sit off centre, z's. */
export interface MascotPose { eyes: "open" | "shut" | "smile"; /** Degrees from level, or null when there is no baton. */ baton: number | null; eyeShift: number; zs: boolean }

/**
 * The still shape of each pose. Anything that moves is CSS keyed off data-state and data-motion; these values are what
 * he holds at motion off, where a bow is just the waiting pose. At calm and full the baton starts level and the eyes
 * centred, and the keyframes take over.
 */
export function mascotPose(state: MascotState, motion: Motion): MascotPose {
  const still = motion === "off";
  switch (state) {
    case "conducting": return { eyes: "open", baton: still ? -35 : 0, eyeShift: 0, zs: false };
    case "thinking": return { eyes: "open", baton: null, eyeShift: still ? -5 : 0, zs: false };
    case "asleep": return { eyes: "shut", baton: null, eyeShift: 0, zs: true };
    case "bow": return { eyes: still ? "open" : "smile", baton: null, eyeShift: 0, zs: false };
    case "waiting": return { eyes: "open", baton: null, eyeShift: 0, zs: false };
  }
}

/** A theme author's art is text and is shown as written; only the built-in mascot is drawn as a vector figure. */
export const mascotIsText = (custom: boolean): boolean => custom;

// The bar and caps are the multi-bar rest, as in RestMark. Eyes are cut out in the page colour so they read as holes.
const EYES = [23, 35] as const;
const BATON_FROM = { x: 54, y: 12 };

/** The built-in figure. Static markup: every movement is a CSS animation selected by data-state and data-motion. */
export function MascotFigure({ state, motion, bowMs, color }: { state: MascotState; motion: Motion; bowMs: number; color?: string }) {
  const pose = mascotPose(state, motion);
  const style = { ...(color ? { color } : {}), "--bow-ms": `${bowMs}ms` } as CSSProperties;
  return (
    <svg className="mascot-svg" viewBox="0 0 64 24" data-state={state} data-motion={motion} aria-hidden="true" style={style}>
      <g className="m-body">
        <rect x="6" y="8.5" width="46" height="7" rx="2" fill="currentColor" />
        <rect x="4" y="3" width="4" height="18" rx="2" fill="currentColor" />
        <rect x="50" y="3" width="4" height="18" rx="2" fill="currentColor" />
        <g className="m-eyes" transform={pose.eyeShift ? `translate(${pose.eyeShift} 0)` : undefined}>
          {EYES.map((cx) =>
            pose.eyes === "open" ? <circle key={cx} className="m-eye" cx={cx} cy="12" r="2.4" fill="var(--bg)" />
            : pose.eyes === "shut" ? <path key={cx} d={`M${cx - 2.4} 12h4.8`} fill="none" stroke="var(--bg)" strokeWidth="1.6" strokeLinecap="round" />
            : <path key={cx} d={`M${cx - 2.2} 10.8Q${cx} 14.2 ${cx + 2.2} 10.8`} fill="none" stroke="var(--bg)" strokeWidth="1.5" strokeLinecap="round" />,
          )}
        </g>
        {pose.baton !== null && (
          <line className="m-baton" x1={BATON_FROM.x} y1={BATON_FROM.y} x2="63" y2={BATON_FROM.y} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" transform={pose.baton ? `rotate(${pose.baton})` : undefined} />
        )}
      </g>
      {pose.zs && (
        <g className="m-zs" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
          <path className="m-z m-z1" d="M55.5 8.5h3.5l-3.5 4h3.5" />
          <path className="m-z m-z2" d="M59 1.5h4.5l-4.5 5h4.5" />
        </g>
      )}
    </svg>
  );
}
