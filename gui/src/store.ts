import { useEffect, useReducer, useRef, useState } from "react";
import type { Appearance, AppearanceState } from "../../src/theme/appearance.ts";
import type { ThemeFile, ThemeProblem } from "../../src/theme/schema.ts";
import { clearLegacyChoice, legacyChange, readLegacyChoice } from "./theme.ts";
import type { Card, ChatBlock, ConductorState, GatewayEvent, ModelSettings, Rule, ScheduleInfo, ScheduleRun, WorkerInfo } from "../../src/core/types.ts";

/** One row of GET /v1/themes. Declared here because the gateway's own type lives in a file that uses Node. */
export interface ThemeEntry {
  id: string;
  name: string;
  description?: string;
  source: "builtin" | "user" | "project";
  modes: Array<"dark" | "light">;
  hasScene: boolean;
  file?: ThemeFile;
  problems?: ThemeProblem[];
}

export interface Settings {
  projectRoot: string;
  trustMode: string;
  conductorProfile: string | null;
  conductorState: ConductorState;
  defaultWorkerProfile: string | null;
  maxWorkers: number;
  alwaysHuman: string[];
  budget: { maxTurnsPerTask?: number; maxTurnsPerDay?: number };
  checks: Array<{ name: string; command: string }>;
  watch: { repeatLimit: number; silentMinutes: number; maxTurnMinutes: number };
  review: "optional" | "required" | "off";
  schedules: ScheduleInfo[];
  models: ModelSettings;
  notify: { afterSeconds: number; includeBody: boolean } | null;
  turnsToday: number;
  profiles: Array<{ name: string; agent: string; tags: string[]; available: boolean }>;
  rules: Rule[];
  appearance: AppearanceState;
}

/** One entry in the conversation: a message, a note, a structured block from the conductor, or where a new conversation began. */
export type Line = { seq: number; at: string } & (
  | { who: "you" | "conductor" | "info"; text: string }
  | { who: "block"; block: ChatBlock }
  | { who: "divider" }
);

export interface State {
  lines: Line[];
  streaming: string;
  conductor: ConductorState;
  conductorTool: string;
  workers: Record<string, WorkerInfo>;
  tools: Record<string, Array<{ id: string; title: string; status: string }>>;
  cards: Card[];
  rules: Rule[];
  models: ModelSettings | null;
  schedules: ScheduleInfo[];
  /** The chosen theme and appearance settings, as the gateway last said. Null until the first snapshot. */
  appearance: AppearanceState | null;
  /** Run history by schedule name, newest first. Loaded once at start, then kept current by events. */
  runs: Record<string, ScheduleRun[]>;
  /** How many merges and passing checks happened since this page loaded; the scene celebrates when it rises. */
  celebrations: number;
  lastSeq: number;
}

/** Events are replayed from the start on connect, so only those after the page loaded may celebrate. An unreadable time does not. */
const loadedAt = Date.now();
const isFresh = (at: string) => Date.parse(at) > loadedAt;

export const initial: State = {
  lines: [],
  streaming: "",
  conductor: "idle",
  conductorTool: "",
  workers: {},
  tools: {},
  cards: [],
  rules: [],
  models: null,
  schedules: [],
  appearance: null,
  runs: {},
  celebrations: 0,
  lastSeq: 0,
};

type Action =
  | { type: "event"; event: GatewayEvent }
  | { type: "appearance"; appearance: AppearanceState }
  | { type: "snapshot"; rules: Rule[]; models: ModelSettings; schedules: ScheduleInfo[] }
  | { type: "runs"; name: string; runs: ScheduleRun[] };

/** Newest first, one entry per run id, at most the 30 the gateway keeps. */
const mergeRuns = (list: ScheduleRun[], incoming: ScheduleRun[]): ScheduleRun[] => {
  const byId = new Map(list.map((run) => [run.id, run]));
  for (const run of incoming) byId.set(run.id, run);
  return [...byId.values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).slice(0, 30);
};

/** Rebuilds everything the GUI shows from the gateway's event stream. */
export function reduce(state: State, action: Action): State {
  if (action.type === "appearance") return { ...state, appearance: action.appearance };
  if (action.type === "snapshot") return { ...state, rules: action.rules, models: action.models, schedules: action.schedules };
  if (action.type === "runs") return { ...state, runs: { ...state.runs, [action.name]: mergeRuns(action.runs, state.runs[action.name] ?? []) } };
  const event = action.event;
  if (event.seq <= state.lastSeq) return state;
  const next = { ...state, lastSeq: event.seq };
  const info = (text: string): Line[] => [...state.lines, { seq: event.seq, at: event.at, who: "info" as const, text }].slice(-1000);
  const put = (worker: WorkerInfo) => ({ ...state.workers, [worker.id]: worker });

  switch (event.type) {
    case "chat.message":
      return {
        ...next,
        streaming: event.from === "conductor" ? "" : state.streaming,
        conductorTool: "",
        lines: [...state.lines, { seq: event.seq, at: event.at, who: event.from === "human" ? ("you" as const) : ("conductor" as const), text: event.text }].slice(-1000),
      };
    case "chat.delta":
      return { ...next, streaming: state.streaming + event.text };
    case "chat.block":
      return { ...next, lines: [...state.lines, { seq: event.seq, at: event.at, who: "block" as const, block: event.block }].slice(-1000) };
    case "chat.cleared":
      return { ...next, streaming: "", conductorTool: "", lines: [...state.lines, { seq: event.seq, at: event.at, who: "divider" as const }].slice(-1000) };
    case "conductor.state":
      return { ...next, conductor: event.state, conductorTool: event.state === "thinking" ? state.conductorTool : "" };
    case "conductor.tool":
      return { ...next, conductorTool: event.title.replace(/^@tacet-conductor\//, "") };
    case "worker.started":
      return { ...next, workers: put(event.worker), lines: info(`Worker ${event.worker.id} started on ${event.worker.taskId} (${event.worker.agent}${event.worker.model ? `, ${event.worker.model}` : ""})`) };
    case "worker.turn_started":
    case "worker.turn_ended":
      return { ...next, workers: put(event.worker) };
    case "notify.sent":
      return event.sent ? next : { ...next, lines: info(`A notification could not be sent: ${event.error}`) };
    case "schedule.ran":
      return { ...next, lines: info(`Schedule "${event.name}" is due; the conductor has been sent it`) };
    case "schedule.changed": {
      // Also sent whenever a run changes status, so it refreshes the Schedules screen and says nothing in the chat.
      const names = new Set(event.schedules.map((s) => s.name));
      return { ...next, schedules: event.schedules, runs: Object.fromEntries(Object.entries(state.runs).filter(([name]) => names.has(name))) };
    }
    case "schedule.run":
      return { ...next, runs: { ...state.runs, [event.run.schedule]: mergeRuns(state.runs[event.run.schedule] ?? [], [event.run]) } };
    case "models.changed":
      return { ...next, models: event.models };
    case "pr.changed":
      return { ...next, celebrations: state.celebrations + (event.pr.state === "merged" && isFresh(event.at) ? 1 : 0), lines: info(`Pull request #${event.pr.number} for ${event.pr.task}: ${event.note}`) };
    case "worker.overlap": {
      const worker = state.workers[event.workerId];
      const other = event.overlaps.at(-1)?.with;
      // Each overlap is reported for both workers; one line is enough.
      const line = event.fresh.length && other && event.workerId < other ? `Workers ${event.workerId} and ${other} have both changed ${event.fresh.slice(0, 4).join(", ")}${event.fresh.length > 4 ? ", and more" : ""}` : "";
      return { ...next, workers: worker ? put({ ...worker, overlaps: event.overlaps.length ? event.overlaps : undefined }) : state.workers, lines: line ? info(line) : state.lines };
    }
    case "worker.review": {
      const worker = state.workers[event.workerId];
      const status = event.review?.status;
      const line =
        status === "running"
          ? `Worker ${event.review!.by} is reviewing worker ${event.workerId}'s changes`
          : status === "approved"
            ? `Review of worker ${event.workerId}'s changes: approved`
            : status === "changes_requested"
              ? `Review of worker ${event.workerId}'s changes: changes requested`
              : status === "unclear"
                ? `The review of worker ${event.workerId}'s changes gave no clear verdict`
                : "";
      return { ...next, workers: worker ? put({ ...worker, review: event.review }) : state.workers, lines: line ? info(line) : state.lines };
    }
    case "worker.stuck": {
      const worker = state.workers[event.workerId];
      const line = event.stuck?.reason === "repeating" && !worker?.stuck ? `Worker ${event.workerId} was interrupted: ${event.stuck.detail}` : "";
      return { ...next, workers: worker ? put({ ...worker, stuck: event.stuck }) : state.workers, lines: line ? info(line) : state.lines };
    }
    case "worker.checks": {
      const worker = state.workers[event.workerId];
      const { status, checks } = event.verification;
      const line =
        status === "passed"
          ? `Checks passed on worker ${event.workerId}'s branch`
          : status === "failed"
            ? `Checks failed on worker ${event.workerId}'s branch: ${checks.filter((c) => !c.passed).map((c) => c.name).join(", ")}`
            : status === "running"
              ? `Checking worker ${event.workerId}'s branch`
              : "";
      return { ...next, celebrations: state.celebrations + (status === "passed" && isFresh(event.at) ? 1 : 0), workers: worker ? put({ ...worker, verification: event.verification }) : state.workers, lines: line ? info(line) : state.lines };
    }
    case "worker.recovered":
      return { ...next, workers: put(event.worker), lines: info(`Worker ${event.worker.id} was ${event.how} after a restart`) };
    case "gateway.restarted":
      return { ...next, lines: info(`Tacet restarted: ${event.workers} open worker(s) and ${event.openCards} open card(s) carried over`) };
    case "worker.ended":
      return {
        ...next,
        workers: put(event.worker),
        lines: event.worker.state === "failed" ? info(`Worker ${event.worker.id} failed: ${event.worker.error}`) : state.lines,
      };
    case "worker.report": {
      const worker = state.workers[event.workerId];
      return {
        ...next,
        workers: worker ? put({ ...worker, lastReport: event.report }) : state.workers,
        lines: info(`Worker ${event.workerId} reported ${event.report.status}`),
      };
    }
    case "worker.update": {
      if (event.update.kind === "usage") {
        const worker = state.workers[event.workerId];
        return worker ? { ...next, workers: put({ ...worker, usage: { ...worker.usage, ...event.update.usage } }) } : next;
      }
      if (event.update.kind !== "tool") return next;
      // One entry per tool call, updated in place: later updates often carry only the new status.
      const update = event.update;
      const known = state.tools[event.workerId] ?? [];
      const before = known.find((t) => t.id === update.toolCallId);
      if (!before && !update.title) return next;
      const entry = { id: update.toolCallId, title: update.title ?? before!.title, status: update.status ?? before?.status ?? "?" };
      const list = before ? known.map((t) => (t === before ? entry : t)) : [...known, entry];
      return { ...next, tools: { ...state.tools, [event.workerId]: list.slice(-12) } };
    }
    case "question.asked": {
      const worker = state.workers[event.workerId];
      return {
        ...next,
        workers: worker ? put({ ...worker, waitingOn: event.questionId }) : state.workers,
        lines: info(`Worker ${event.workerId} asked: ${event.text} (${event.route === "card" ? "card for you" : "sent to the conductor"})`),
      };
    }
    case "question.answered": {
      const worker = state.workers[event.workerId];
      return {
        ...next,
        workers: worker ? put({ ...worker, waitingOn: undefined }) : state.workers,
        lines: info(`Question answered by ${event.by === "human" ? "you" : "the conductor"}: ${event.answer}`),
      };
    }
    case "card.raised":
      return { ...next, cards: [...state.cards.filter((c) => c.id !== event.card.id), event.card] };
    case "card.resolved":
      return { ...next, cards: state.cards.filter((c) => c.id !== event.card.id) };
    case "rule.changed":
      return { ...next, rules: event.rules, lines: info(`Standing rules updated (${event.rules.length} active)`) };
    default:
      return next;
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/v1${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const parsed = (await response.json()) as { ok: boolean; result?: T; error?: string };
  if (!parsed.ok) throw Object.assign(new Error(parsed.error ?? `request failed (${response.status})`), { status: response.status });
  return parsed.result as T;
}

export type Connection = "loading" | "signed-out" | "live" | "reconnecting";

export function useGateway() {
  const [state, dispatch] = useReducer(reduce, initial);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [connection, setConnection] = useState<Connection>("loading");
  const [themes, setThemes] = useState<ThemeEntry[]>([]);
  const knownThemes = useRef(new Set<string>());

  useEffect(() => {
    let source: EventSource | undefined;
    let closed = false;
    const loadThemes = () => {
      api<ThemeEntry[]>("GET", "/themes")
        .then((list) => {
          if (closed) return;
          knownThemes.current = new Set(list.map((t) => t.id));
          setThemes(list);
        })
        .catch(() => {});
    };
    api<Settings>("GET", "/state")
      .then((snapshot) => {
        if (closed) return;
        setSettings(snapshot);
        dispatch({ type: "snapshot", rules: snapshot.rules, models: snapshot.models, schedules: snapshot.schedules });
        dispatch({ type: "appearance", appearance: snapshot.appearance });
        loadThemes();
        // Choices made in this browser before themes moved to the gateway are sent once and then forgotten.
        // Only fields the gateway still has at their defaults, so a stale browser never overwrites a later choice.
        const change = legacyChange(readLegacyChoice(), snapshot.appearance.appearance);
        if (!change) clearLegacyChoice();
        else api("PUT", "/appearance", change).then(clearLegacyChoice, () => {});
        // Runs are not in the snapshot: load each schedule's history once; events keep it current after that.
        for (const schedule of snapshot.schedules) {
          api<ScheduleRun[]>("GET", `/schedules/${encodeURIComponent(schedule.name)}/runs`)
            .then((runs) => !closed && dispatch({ type: "runs", name: schedule.name, runs }))
            .catch(() => {});
        }
        // EventSource resends the last event id on reconnect, so nothing is missed or repeated.
        source = new EventSource("/v1/events?after=0");
        source.onopen = () => setConnection("live");
        source.onerror = () => setConnection("reconnecting");
        // Appearance is a named event with no id: it is sent on connect and on every change, and does not come through onmessage.
        source.addEventListener("appearance", (message) => {
          const next = JSON.parse((message as MessageEvent<string>).data) as AppearanceState;
          dispatch({ type: "appearance", appearance: next });
          // A theme the list does not have yet (a file added while the page was open): ask again.
          if (!knownThemes.current.has(next.theme.id)) loadThemes();
        });
        source.onmessage = (message) => {
          const event = JSON.parse(message.data) as GatewayEvent;
          dispatch({ type: "event", event });
          if (event.type === "card.raised") notify(event);
        };
      })
      .catch((error: { status?: number }) => setConnection(error.status === 401 ? "signed-out" : "reconnecting"));
    return () => {
      closed = true;
      source?.close();
    };
  }, []);

  const setAppearance = (change: Partial<Appearance>) =>
    api<AppearanceState>("PUT", "/appearance", change).then((next) => {
      dispatch({ type: "appearance", appearance: next });
      return next;
    });

  return { state, settings, connection, themes, setAppearance };
}

/** A desktop notification for a new card, when the tab is in the background and the user allowed it. */
function notify(event: Extract<GatewayEvent, { type: "card.raised" }>): void {
  const fresh = Date.now() - Date.parse(event.at) < 10_000;
  if (!fresh || !document.hidden || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  new Notification(event.card.title, { body: event.card.body, tag: event.card.id });
}
