import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ConductorState, WorkerInfo } from "../../src/core/types.ts";
import { mascotFrame, mascotMoving, mascotRole, mascotState, SLEEP_AFTER_MS } from "../../src/theme/mascot.ts";
import { displayState, isActive } from "../../src/theme/states.ts";
import { conductorLine, FIGURE_BOW_MS, MascotFigure, mascotIsText } from "./mascot-figure.tsx";
import { StatusDot } from "./parts.tsx";
import { MotionContext, useClock } from "./scene.tsx";
import type { State } from "./reducer.ts";
import { TurnNote } from "./turn-status.tsx";

/**
 * The Conductor status row of the sidebar footer: the mascot where the status dot was, and beside him words that follow
 * his state. Out of touch with the gateway, still starting up, or failed, he has no pose for it, so the failed dot shows
 * instead. A theme that drew its own frames is shown as that text, with a redraw clock
 * only while it moves. Otherwise the vector figure moves by CSS alone: no clock, so the only timers are the one that
 * lets him fall asleep while he rests awake and the one that ends a bow.
 */
export function ConductorStatus({ workers, conductor, tool, turn, bowAt, connected, down = false, ready, lines, cards, streaming }: { workers: Record<string, WorkerInfo>; conductor: ConductorState; tool: string | null | undefined; /** The conductor's current turn, for the time it has taken. */ turn: State["conductorTurn"]; bowAt: number | null; connected: boolean; /** The gateway is not there at all, not just briefly out of reach. */ down?: boolean; ready: boolean; lines: unknown; cards: unknown; streaming: string }) {
  const live = connected && ready;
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
  const running = shown.filter(isActive).length;
  const words = down ? "Gateway not running" : conductorLine({ live: connected, conductor, tool, state, running });
  let figure: ReactNode;
  if (!live || conductor === "failed") figure = <StatusDot phase="failed" />;
  else if (!theme) figure = <StatusDot phase={conductor} />;
  else {
    const { mascot } = theme;
    const color = theme.colors[mascotRole(state, mascot.role)];
    if (!text) figure = <MascotFigure state={state} motion={motion} bowMs={bowMs} color={color} />;
    else
      figure = (
        <span className="mascot" aria-hidden="true" style={{ minWidth: `${mascot.width}ch`, color }}>
          {mascotFrame(mascot, state, time, motion, bowing ? time - elapsed : undefined)}
        </span>
      );
  }
  return (
    <div className="conductor-status">
      {figure}
      <div>
        <strong>Conductor</strong>
        <span>{words}</span>
        {live && conductor === "thinking" && turn && <TurnNote turn={turn} />}
      </div>
    </div>
  );
}
