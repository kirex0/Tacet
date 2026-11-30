import type { State } from "./reducer.ts";
import { useClock } from "./scene.tsx";
import { turnClock } from "./turn-clock.ts";

type Turn = NonNullable<State["conductorTurn"]>;

/**
 * The conductor's turn as the conversation shows it: how long it has gone, and from 20 seconds of silence how long it has
 * been quiet. The text is information, so it updates with motion off too; only the dots beside it pulse. It ticks on the
 * shared clock and exists only while a turn does, so an idle conductor costs nothing.
 */
export function TurnLine({ turn }: { turn: Turn }) {
  useClock(true);
  const shown = turnClock(turn.startedAt, turn.lastActivityAt, Date.now());
  if (!shown) return null;
  return (
    <>
      <em className="turn-clock" title="Time since the conductor began this turn">{shown.elapsed}</em>
      {shown.stalled ? (
        <>
          <em className="turn-clock turn-stalled">{shown.stalled}</em>
          {/* Said once, when it appears: the sentence above changes every second and must not be announced each time. */}
          <span className="sr-only" role="status">Still waiting on the agent. You can interrupt it.</span>
        </>
      ) : (
        shown.quiet && <em className="turn-clock turn-quiet">{shown.quiet}</em>
      )}
    </>
  );
}

/** The same in the sidebar's conductor status: the time, and the quiet time once there is some. */
export function TurnNote({ turn }: { turn: Turn }) {
  useClock(true);
  const shown = turnClock(turn.startedAt, turn.lastActivityAt, Date.now());
  if (!shown) return null;
  return (
    <span className="turn-note" data-stalled={shown.stalled ? "" : undefined}>
      {shown.elapsed}
      {shown.quietFor ? ` · quiet ${shown.quietFor}` : ""}
    </span>
  );
}
