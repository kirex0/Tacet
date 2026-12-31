/** The Dashboard's "How work turned out" table, as text with no DOM. Shares are counts ("7 of 9"), never bare percentages. */
import type { OutcomeRow, TaskMeasure } from "../../src/core/types.js";
import { formatMoney } from "./dashboard.js";

/** "7 of 9"; a dash when there is nothing under it. */
const share = (n: number, of: number): string => (of > 0 ? `${n} of ${of}` : "–");
const count = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function outcomeCells(row: OutcomeRow): { agent: string; model: string; workers: string; passedFirst: string; sentBack: string; approvedFirst: string; peak: string; cost: string } {
  return {
    agent: row.agent,
    model: row.model ?? "agent's default",
    workers: `${row.workers}${row.small ? " (few)" : ""}`,
    passedFirst: share(row.passedFirst, row.checked),
    sentBack: share(row.sentBack, row.workers),
    approvedFirst: share(row.approvedFirst, row.reviewed),
    peak: row.medianPeakContext === undefined ? "–" : count(row.medianPeakContext),
    cost: formatMoney(row.cost),
  };
}

/** A task row's measure in a line, or nothing when it has none. */
export function taskMeasureLine(measure?: TaskMeasure): string | undefined {
  if (!measure) return undefined;
  const parts = [`briefs ${count(measure.briefChars)} characters`];
  if (measure.peakContext !== undefined) parts.push(`peak context ${count(measure.peakContext)}`);
  parts.push(measure.sentBack === 1 ? "sent back once" : `sent back ${measure.sentBack} times`);
  return parts.join(" · ");
}
