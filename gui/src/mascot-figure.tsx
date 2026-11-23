/** @jsxRuntime automatic */
/** @jsxImportSource react */
import type { CSSProperties } from "react";
import type { Motion } from "../../src/theme/appearance.ts";
import type { MascotState } from "../../src/theme/mascot.ts";

// Kept apart from mascot.tsx so tests can render it under node: nothing here touches the DOM.

/** What the vector figure shows for a state: eye shape, the arm's tilt, how far the eyes sit off centre, z's. */
export interface MascotPose { eyes: "open" | "shut" | "smile"; /** Degrees the right cap (his arm, baton on it) is turned, or null when there is no baton. */ arm: number | null; eyeShift: number; zs: boolean }

/**
 * The still shape of each pose. Anything that moves is CSS keyed off data-state and data-motion; these values are what
 * he holds at motion off, where a bow is just the waiting pose. At calm and full the arm starts untilted and the eyes
 * centred, and the keyframes take over.
 */
export function mascotPose(state: MascotState, motion: Motion): MascotPose {
  const still = motion === "off";
  switch (state) {
    case "conducting": return { eyes: "open", arm: still ? -9 : 0, eyeShift: 0, zs: false };
    case "thinking": return { eyes: "open", arm: null, eyeShift: still ? -4 : 0, zs: false };
    case "asleep": return { eyes: "shut", arm: null, eyeShift: 0, zs: true };
    case "bow": return { eyes: still ? "open" : "smile", arm: null, eyeShift: 0, zs: false };
    case "waiting": return { eyes: "open", arm: null, eyeShift: 0, zs: false };
  }
}

/** A theme author's art is text and is shown as written; only the built-in mascot is drawn as a vector figure. */
export const mascotIsText = (custom: boolean): boolean => custom;

// The bar and caps are the multi-bar rest, as in RestMark. Eyes are cut out in the page colour so they read as holes.
const EYES = [21, 33] as const;

/** The built-in figure. Static markup: every movement is a CSS animation selected by data-state and data-motion. */
export function MascotFigure({ state, motion, bowMs, color }: { state: MascotState; motion: Motion; bowMs: number; color?: string }) {
  const pose = mascotPose(state, motion);
  const style = { ...(color ? { color } : {}), "--bow-ms": `${bowMs}ms` } as CSSProperties;
  return (
    <svg className="mascot-svg" viewBox="0 0 64 30" data-state={state} data-motion={motion} aria-hidden="true" style={style}>
      <g className="m-body">
        <rect x="10" y="8.5" width="34" height="13" fill="currentColor" />
        <rect x="2" y="2" width="11" height="26" rx="5.5" fill="currentColor" />
        {/* While conducting the right cap is his arm: it and the baton turn together (origin set in CSS), the baton swinging further. */}
        {pose.arm === null ? <rect x="41" y="2" width="11" height="26" rx="5.5" fill="currentColor" /> : (
          <g className="m-arm" transform={pose.arm ? `rotate(${pose.arm})` : undefined}>
            <rect x="41" y="2" width="11" height="26" rx="5.5" fill="currentColor" />
            <line className="m-baton" x1="47" y1="5" x2="57" y2="-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </g>
        )}
        <g className="m-eyes" transform={pose.eyeShift ? `translate(${pose.eyeShift} 0)` : undefined}>
          {EYES.map((cx) =>
            pose.eyes === "open" ? <circle key={cx} className="m-eye" cx={cx} cy="15" r="3.2" fill="var(--bg)" />
            : pose.eyes === "shut" ? <path key={cx} d={`M${cx - 3.1} 15h6.2`} fill="none" stroke="var(--bg)" strokeWidth="2.4" strokeLinecap="round" />
            : <path key={cx} d={`M${cx - 3} 13.4Q${cx} 17.8 ${cx + 3} 13.4`} fill="none" stroke="var(--bg)" strokeWidth="2.2" strokeLinecap="round" />,
          )}
        </g>
      </g>
      {pose.zs && (
        <g className="m-zs" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path className="m-z m-z1" d="M47 -5h4l-4 4.5h4" />
          <path className="m-z m-z2" d="M52 -12h5.5l-5.5 6h5.5" />
        </g>
      )}
    </svg>
  );
}
