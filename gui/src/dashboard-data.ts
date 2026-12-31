/**
 * The dashboard's four lists, read from the gateway. They are not in the event stream: an event only moves a number in
 * `State.refresh`, and the list it may have changed is read again a moment later, so a burst of events is one read.
 */
import { useEffect, useRef, useState } from "react";
import type { ArtifactEntry, AttentionItem, DashboardMetrics, OutcomeRow, TaskSummary } from "../../src/core/types.ts";
import type { Refresh } from "./dashboard.ts";
import { api } from "./store.ts";

export interface DashboardData {
  tasks?: TaskSummary[];
  attention?: AttentionItem[];
  metrics?: DashboardMetrics;
  artifacts?: ArtifactEntry[];
  /** How ended workers turned out. Read again whenever the tasks are: the same events change both. */
  outcomes?: OutcomeRow[];
  /** Why the latest read of `outcomes` failed. */
  outcomesProblem?: string;
  /** The first list whose latest read failed, with why. */
  error?: string;
  /** Per list, why its latest read failed; a list that has never been read shows this in its place. */
  failed: Partial<Record<Refresh, string>>;
}

const KINDS: Refresh[] = ["tasks", "attention", "metrics", "artifacts"];
/** Read again in the background, for what changes with the clock alone: a task going quiet, a new day's turns. */
const TIMED: Refresh[] = ["tasks", "attention", "metrics"];
const DEBOUNCE_MS = 400;
const BACKGROUND_MS = 60_000;
/** The dashboard shows the latest 12. */
const ARTIFACTS = 12;

const path = (kind: Refresh, archived: boolean): string =>
  kind === "tasks" ? (archived ? "/tasks?archived=1" : "/tasks") : kind === "artifacts" ? `/artifacts?limit=${ARTIFACTS}` : `/${kind}`;

/** Runs in `App`, so the Dashboard's count in the side nav is current on every screen. */
export function useDashboardData(refresh: Record<Refresh, number>, ready: boolean, archived: boolean): DashboardData {
  const [data, setData] = useState<DashboardData>({ failed: {} });
  /** Per list: the number of the latest request sent, and of the latest answer applied. An older answer is dropped. */
  const sent = useRef<Record<Refresh, number>>({ tasks: 0, attention: 0, metrics: 0, artifacts: 0 });
  const applied = useRef<Record<Refresh, number>>({ tasks: 0, attention: 0, metrics: 0, artifacts: 0 });
  const outcomesSent = useRef(0);
  const outcomesApplied = useRef(0);
  const failed = useRef<Partial<Record<Refresh, string>>>({});
  const timers = useRef<Partial<Record<Refresh, ReturnType<typeof setTimeout>>>>({});
  const seen = useRef(refresh);
  const showArchived = useRef(archived);
  showArchived.current = archived;

  const loadOutcomes = () => {
    const number = ++outcomesSent.current;
    const settle = (patch: Partial<DashboardData>) => {
      if (number <= outcomesApplied.current) return;
      outcomesApplied.current = number;
      setData((now) => ({ ...now, ...patch }));
    };
    api("GET", "/dashboard/outcomes").then(
      (result) => settle({ outcomes: result as OutcomeRow[], outcomesProblem: undefined }),
      (problem: Error) => settle({ outcomesProblem: problem.message }),
    );
  };

  const load = (kind: Refresh) => {
    if (kind === "tasks") loadOutcomes();
    const number = ++sent.current[kind];
    const settle = (patch: Partial<DashboardData>, problem?: string) => {
      if (number <= applied.current[kind]) return;
      applied.current[kind] = number;
      failed.current[kind] = problem;
      setData((now) => ({ ...now, ...patch, failed: { ...failed.current }, error: Object.values(failed.current).find(Boolean) }));
    };
    api("GET", path(kind, showArchived.current)).then(
      (result) => settle({ [kind]: result } as Partial<DashboardData>),
      (problem: Error) => settle({}, problem.message),
    );
  };

  // Once the stream has replayed history, and again after a reconnect: everything, since events may have been missed.
  useEffect(() => {
    if (ready) for (const kind of KINDS) if (kind !== "tasks") load(kind);
  }, [ready]);
  useEffect(() => {
    if (ready) load("tasks");
  }, [ready, archived]);

  // Only the lists an event can change, 400 ms after the last such event.
  useEffect(() => {
    for (const kind of KINDS) {
      if (refresh[kind] === seen.current[kind]) continue;
      clearTimeout(timers.current[kind]);
      if (ready) timers.current[kind] = setTimeout(() => load(kind), DEBOUNCE_MS);
    }
    seen.current = refresh;
  }, [refresh]);

  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(() => TIMED.forEach(load), BACKGROUND_MS);
    return () => clearInterval(timer);
  }, [ready]);

  useEffect(() => () => KINDS.forEach((kind) => clearTimeout(timers.current[kind])), []);

  return data;
}
