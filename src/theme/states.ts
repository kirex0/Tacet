/**
 * Worker display states. Pure: both UI surfaces import this, so it uses no Node APIs.
 */
import type { WorkerInfo } from "../core/types.js";
import type { DisplayState } from "./schema.js";

/** Stopping and waiting win over the gateway state because they are what the person needs to see. */
export function displayState(worker: Pick<WorkerInfo, "state" | "waitingOn" | "stopping" | "lastReport">): DisplayState {
  if (worker.stopping) return "stopping";
  if (worker.waitingOn) return "waiting";
  if ((worker.state === "idle" || worker.state === "stopped") && worker.lastReport?.status === "done") return "done";
  return worker.state;
}

export function isActive(state: DisplayState): boolean {
  return state === "starting" || state === "running" || state === "stopping" || state === "waiting";
}
