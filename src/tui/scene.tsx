/**
 * The scene as Ink draws it: a grid of coloured cells, one <Text> per run of one colour.
 */
import { Box, Text } from "ink";
import type { ConductorState } from "../core/types.js";
import type { Motion } from "../theme/appearance.js";
import { runs, type Grid } from "../theme/scene.js";

export function GridRows({ grid }: { grid: Grid }) {
  return (
    <Box flexDirection="column">
      {grid.map((row, y) => (
        <Text key={y} wrap="truncate">
          {runs(row).map((run, x) => (
            <Text key={x} color={run.color}>{run.text}</Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}

/** True when the idle screen should show: nothing has asked for the human for the whole quiet spell. */
export function isIdle(input: { motion: Motion; idleMinutes: number; hasScene: boolean; msSinceActivity: number; openCards: number; conductor: ConductorState }): boolean {
  if (input.motion !== "full" || !input.hasScene || input.idleMinutes <= 0 || input.openCards > 0) return false;
  if (input.conductor === "thinking" || input.conductor === "starting") return false;
  return input.msSinceActivity >= input.idleMinutes * 60_000;
}
