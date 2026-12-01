/** How a worker is named on screen. The one implementation is shared with the terminal UI. */
import { workerName, type WorkerName } from "../../src/tui/worker-name.js";

export { nameLine, nameSpoken, workerName, type WorkerName } from "../../src/tui/worker-name.js";

/**
 * The name of a worker a schedule run's record lists. The record keeps its agent and task but no label, so when the worker
 * is still known to the page its own label is used, found by id; when it is not, the agent alone, as the record has it.
 */
export function runWorkerName(recorded: { id: string; agent: string }, workers: Readonly<Record<string, Parameters<typeof workerName>[0]>>): WorkerName {
  const live = workers[recorded.id];
  return live ? workerName(live, workers) : { agent: recorded.agent };
}
