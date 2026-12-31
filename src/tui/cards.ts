import type { Card, GatewayEvent } from "../core/types.js";
import { wrap } from "./blocks.js";
import { nameWorkerIn } from "./worker-name.js";
import type { WorkerInfo } from "../core/types.js";

/** A sentence in this screen's lower-case-first style. Only the first letter changes: the rest holds paths and script text. */
const lowerFirst = (text: string) => text.replace(/^[A-Z]/, (first) => first.toLowerCase());

/** `<task> is now in <branch> (<first 7 of sha>).` */
export const landedText = (event: Extract<GatewayEvent, { type: "task.landed" }>): string => lowerFirst(`${event.task} is now in ${event.branch} (${event.sha.slice(0, 7)}).`);

/** The gateway's sentence for a landing that did not happen. */
export const landFailedText = (event: Extract<GatewayEvent, { type: "task.land_failed" }>): string => lowerFirst(event.reason);

/** A worker starting. When nobody named its agent, why that one was chosen, the first time only. `known` is the workers seen before this. */
export function startedText(worker: WorkerInfo, known: readonly WorkerInfo[], tag: string): string {
  if (worker.choice && !known.some((w) => w.id === worker.id && w.choice)) return lowerFirst(worker.choice.text);
  return `worker ${tag} started on ${worker.taskId} (${worker.agent}${worker.model ? `, ${worker.model}` : ""})`;
}

/** The open card as lines for the pane. A land card's body is a few short paragraphs, all of which matter, so it is shown without its blank lines. */
export function cardText(card: Card, width: number, waiting: number, workers: readonly WorkerInfo[] = []): string[] {
  // The gateway words a worker's card with its id ("Worker 9e6518ff on LAB-1 wants permission"); here the worker is named by its label.
  const named = (text: string) => (card.workerId ? nameWorkerIn(text, card.workerId, workers) : text);
  const body = wrap(named(card.body), width);
  const lines = [...wrap(named(card.title), width), ...(card.kind === "land" ? body.filter(Boolean).slice(0, 10) : body.slice(0, 5))];
  card.options.forEach((option, index) => {
    lines.push(...wrap(`${index + 1}. ${option.label}${option.id === card.defaultOption ? " (default)" : ""}`, width));
    if (option.detail) lines.push(...wrap(`${option.lead ? "Best record. " : ""}${option.detail}`, Math.max(1, width - 3)).map((line) => `   ${line}`));
  });
  if (card.recommendation) lines.push(...wrap(`Recommended: ${card.recommendation}`, width));
  const how = [card.options.length ? "press a number" : "", card.allowText ? "type /a <your answer>" : ""].filter(Boolean).join(" or ");
  lines.push(`${how}${waiting > 0 ? `   (${waiting} more waiting)` : ""}`);
  return lines;
}
