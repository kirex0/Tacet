/** How ended workers turned out, one row per agent and model. Pure: counts only, no percentages. */
import { isOpen, type Money, type OutcomeRow, type WorkerInfo } from "../core/types.js";

/** A row resting on fewer workers than this is marked, so it is not read as a finding. */
export const SMALL_COUNT = 5;

function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function outcomeRows(workers: WorkerInfo[]): OutcomeRow[] {
  const groups = new Map<string, WorkerInfo[]>();
  for (const w of workers) {
    if (isOpen(w) || w.reviewOf) continue;
    const key = JSON.stringify([w.agent, w.model ?? null]);
    const list = groups.get(key);
    if (list) list.push(w);
    else groups.set(key, [w]);
  }
  const rows: OutcomeRow[] = [];
  for (const list of groups.values()) {
    const first = list[0]!;
    const peaks = list.flatMap((w) => (w.measure?.peakContext !== undefined ? [w.measure.peakContext] : []));
    const byCurrency = new Map<string, number>();
    for (const w of list) {
      const cost = w.usage?.cost;
      if (cost) byCurrency.set(cost.currency, (byCurrency.get(cost.currency) ?? 0) + cost.amount);
    }
    const cost: Money[] = [...byCurrency].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([currency, amount]) => ({ amount, currency }));
    const medianPeakContext = median(peaks);
    rows.push({
      agent: first.agent,
      ...(first.model !== undefined ? { model: first.model } : {}),
      workers: list.length,
      checked: list.filter((w) => w.measure?.checks !== undefined && w.measure.checks !== "not_checked").length,
      passedFirst: list.filter((w) => w.measure?.checks === "passed_first").length,
      sentBack: list.filter((w) => Object.values(w.measure?.sentBack ?? {}).some((n) => (n ?? 0) > 0)).length,
      reviewed: list.filter((w) => w.measure?.reviews).length,
      approvedFirst: list.filter((w) => w.measure?.reviews?.first === "approved").length,
      failed: list.filter((w) => w.state === "failed").length,
      ...(medianPeakContext !== undefined ? { medianPeakContext } : {}),
      cost,
      small: list.length < SMALL_COUNT,
    });
  }
  return rows.sort((a, b) => b.workers - a.workers || (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0) || (a.model ?? "") .localeCompare(b.model ?? ""));
}
