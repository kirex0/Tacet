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

/**
 * A worker as one line of running text names it: its label in quotes, `"Write the notes"`, with the id after it when another
 * known worker has the same label so the two can be told apart, and the id alone when nothing is known of it. Pure.
 * Used after the word "worker": `worker "Write the notes" reported done`.
 */
export function workerTag(id: string, workers: Known): string {
  const all: readonly Named[] = Array.isArray(workers) ? (workers as readonly Named[]) : Object.values(workers as Record<string, Named>);
  const worker = all.find((w) => w.id === id);
  const label = worker ? workerName(worker, workers).label : undefined;
  if (!worker || !label) return id;
  const shared = all.some((other) => other.id !== id && workerName(other, workers).label === label);
  return shared ? `"${label}" (${id})` : `"${label}"`;
}

/** Rewrites the gateway's own words "worker <id>" in a card's text to name the worker as `workerTag` does. Anything else is left alone. */
export function nameWorkerIn(text: string, id: string, workers: Known): string {
  const tag = workerTag(id, workers);
  if (tag === id) return text;
  return ["Worker", "worker"].reduce((out, word) => out.replaceAll(`${word} ${id}`, `${word} ${tag}`), text);
}
