import { useContext, useEffect, useRef, useState } from "react";
import type { ConductorState, WorkerInfo } from "../../src/core/types.ts";
import { mascotFrame, mascotMoving, mascotRole, mascotState, SLEEP_AFTER_MS } from "../../src/theme/mascot.ts";
import { displayState } from "../../src/theme/states.ts";
import { FIGURE_BOW_MS, MascotFigure, mascotIsText } from "./mascot-figure.tsx";
import { MotionContext, useClock } from "./scene.tsx";

/**
 * The conductor mascot beside the wordmark. A theme that drew its own frames is shown as that text, with a redraw clock
 * only while it moves. Otherwise the vector figure moves by CSS alone: no clock, so the only timers are the one that
 * lets him fall asleep while he rests awake and the one that ends a bow.
 */
export function Mascot({ workers, conductor, bowAt, live, lines, cards, streaming }: { workers: Record<string, WorkerInfo>; conductor: ConductorState; bowAt: number | null; live: boolean; lines: unknown; cards: unknown; streaming: string }) {
  const { theme, motion } = useContext(MotionContext);
  const [, setNudge] = useState(0);
  // Activity is any change to what the gateway shows (chat, cards, conductor, workers) or the person's own key or pointer.
  const lastActive = useRef(Date.now());
  const seen = useRef({ workers, conductor, lines, cards, streaming });
  const was = seen.current;
  if (was.workers !== workers || was.conductor !== conductor || was.lines !== lines || was.cards !== cards || was.streaming !== streaming) {
    seen.current = { workers, conductor, lines, cards, streaming };
    lastActive.current = Date.now();
  }
  const text = theme ? mascotIsText(theme.mascot.custom) : false;
  const bowMs = !theme ? 0 : text ? theme.mascot.bowMs : FIGURE_BOW_MS;
  const elapsed = bowAt === null ? Infinity : Math.max(0, Date.now() - bowAt);
  const bowing = live && motion !== "off" && elapsed < bowMs;
  const shown = Object.values(workers).map(displayState);
  // Quiet counts from the last activity or from when he last stopped working, whichever is later.
  const restful = mascotState({ workers: shown, conductor, bowing, msSinceActivity: -1 }) === "waiting";
  const restSince = useRef({ restful: true, at: Date.now() });
  if (restSince.current.restful !== restful) restSince.current = { restful, at: Date.now() };
  const quietSince = Math.max(lastActive.current, restSince.current.at);
  const state = live ? mascotState({ workers: shown, conductor, bowing, msSinceActivity: Date.now() - quietSince }) : "waiting";
  const asleep = useRef(false);
  asleep.current = state === "asleep";
  useEffect(() => {
    const wake = () => {
      lastActive.current = Date.now();
      if (asleep.current) setNudge((n) => n + 1);
    };
    window.addEventListener("keydown", wake);
    window.addEventListener("pointerdown", wake);
    return () => {
      window.removeEventListener("keydown", wake);
      window.removeEventListener("pointerdown", wake);
    };
  }, []);
  const resting = live && state === "waiting";
  useEffect(() => {
    if (!resting) return;
    const timer = setTimeout(() => setNudge((n) => n + 1), Math.max(0, quietSince + SLEEP_AFTER_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [resting, quietSince]);
  // The text path redraws on the clock; the figure has none, so one timeout ends the bow's CSS animation.
  const time = useClock(live && text && mascotMoving(state, motion));
  const bowLeft = bowing && !text ? Math.ceil(bowMs - elapsed) + 20 : 0;
  useEffect(() => {
    if (bowLeft <= 0) return;
    const timer = setTimeout(() => setNudge((n) => n + 1), bowLeft);
    return () => clearTimeout(timer);
  }, [bowLeft > 0, bowAt]);
  if (!theme) return null;
  const { mascot } = theme;
  // Out of touch with the gateway he says nothing about its state, so he wears no state colour either.
  const color = live ? theme.colors[mascotRole(state, mascot.role)] : undefined;
  if (!text) return <MascotFigure state={state} motion={live ? motion : "calm"} bowMs={bowMs} color={color} />;
  const frame = live ? mascotFrame(mascot, state, time, motion, bowing ? time - elapsed : undefined) : mascotFrame(mascot, "waiting", 0, "calm");
  return (
    <span className="mascot" aria-hidden="true" style={{ minWidth: `${mascot.width}ch`, ...(color ? { color } : {}) }}>
      {frame}
    </span>
  );
}
