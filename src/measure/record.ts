import type { BriefSizes, ReviewOutcome, Verification, WorkerMeasure } from "../core/types.js";

/** Sizes in characters. `fixed` is everything in the text that is not one of the three sections. */
export function measureBrief(text: string, sections: { rules?: string; notes?: string; task: string }): BriefSizes {
  const rules = sections.rules?.length ?? 0;
  const notes = sections.notes?.length ?? 0;
  const task = sections.task.length;
  return { fixed: text.length - rules - notes - task, rules, notes, task };
}

export function notePeak(m: WorkerMeasure | undefined, contextUsed: number | undefined): WorkerMeasure {
  if (contextUsed === undefined) return { ...m };
  return { ...m, peakContext: Math.max(m?.peakContext ?? 0, contextUsed) };
}

export function noteSentBack(m: WorkerMeasure | undefined, why: "checks" | "accept" | "rule"): WorkerMeasure {
  const sentBack = { ...m?.sentBack };
  sentBack[why] = (sentBack[why] ?? 0) + 1;
  return { ...m, sentBack };
}

/** Only the first verified report sets the outcome; later ones and "running" change nothing. */
export function noteVerified(m: WorkerMeasure | undefined, status: Verification["status"]): WorkerMeasure {
  if (status === "running" || m?.checks !== undefined) return { ...m };
  if (status === "failed") return { ...m, checks: "failed" };
  if (status === "skipped" || status === "none") return { ...m, checks: "not_checked" };
  const fixed = (m?.sentBack?.checks ?? 0) + (m?.sentBack?.accept ?? 0) > 0;
  return { ...m, checks: fixed ? "passed_after_fix" : "passed_first" };
}

export function noteReview(m: WorkerMeasure | undefined, status: ReviewOutcome): WorkerMeasure {
  const reviews = m?.reviews;
  return { ...m, reviews: { rounds: (reviews?.rounds ?? 0) + 1, first: reviews?.first ?? status, last: status } };
}

export function noteCall(m: WorkerMeasure | undefined, tool: "rule_read" | "note" | "recall"): WorkerMeasure {
  const calls = { ...m?.calls };
  calls[tool] = (calls[tool] ?? 0) + 1;
  return { ...m, calls };
}

export function noteFailure(m: WorkerMeasure | undefined, kind: "login" | "limit" | "crash"): WorkerMeasure {
  return { ...m, failure: kind };
}

export function noteHandedOff(m: WorkerMeasure | undefined): WorkerMeasure {
  return { ...m, handedOff: true };
}
