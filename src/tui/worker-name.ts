/**
 * What a worker is called on screen: its label when it has one, else nothing but its agent. Pure, so tests can drive it.
 * A worker from before labels existed gets the label the gateway would have derived. Lives here because the terminal
 * UI builds from src; the web GUI re-exports it.
 */
import { deriveLabel } from "../core/label.js";
import type { WorkerInfo } from "../core/types.js";

type Named = Pick<WorkerInfo, "id" | "agent" | "label" | "brief" | "command" | "reviewOf">;
/** The workers a reviewer's own label may be read from: a list or the page's table by id. */
type Known = readonly Named[] | Readonly<Record<string, Named>>;

export interface WorkerName {
  label?: string;
  agent: string;
}

const find = (workers: Known, id: string): Named | undefined => (Array.isArray(workers) ? workers.find((w) => w.id === id) : (workers as Record<string, Named>)[id]);

/** A reviewer reviewing a reviewer is not a thing, but a loop in bad data must not run forever. */
const DEPTH = 3;

function labelOf(worker: Named, workers: Known, depth: number): string | undefined {
  if (worker.label) return worker.label;
  if (worker.reviewOf) {
    const reviewed = depth > 0 ? find(workers, worker.reviewOf) : undefined;
    return deriveLabel({ reviewOf: { id: worker.reviewOf, label: reviewed ? labelOf(reviewed, workers, depth - 1) : undefined } });
  }
  return deriveLabel({ brief: worker.brief, command: worker.command });
}

/** The worker's label, given or derived, and its agent. `workers` is where a reviewer finds the worker it reviews. */
export function workerName(worker: Named, workers: Known = []): WorkerName {
  const label = labelOf(worker, workers, DEPTH);
  return label ? { label, agent: worker.agent } : { agent: worker.agent };
}

/** The label with the agent after it, as one line: "Notes API · kiro". The agent alone without a label. */
export function nameLine(name: WorkerName): string {
  return name.label ? `${name.label} · ${name.agent}` : name.agent;
}

/** How a worker is named to someone using a screen reader: "Notes API (kiro)", else "kiro". */
export function nameSpoken(name: WorkerName): string {
  return name.label ? `${name.label} (${name.agent})` : name.agent;
}
