/**
 * The page's state, rebuilt from the gateway's event stream. Pure and DOM-free, so tests can drive it.
 */
import type { AppearanceState } from "../../src/theme/appearance.js";
import { bowsOn } from "../../src/theme/mascot.js";
import { displayState } from "../../src/theme/states.js";
import { changedChecksLine, failedLine, passedLine } from "../../src/core/verification.js";
import { refreshesOn, type Refresh } from "./dashboard.js";
import { landedLine, landFailedLine } from "./land.js";
import { foldStep, type Step } from "./steps.js";
import type { Card, ChatBlock, ConductorState, GatewayEvent, ModelSettings, Rule, ScheduleInfo, ScheduleRun, WorkerInfo, WorkerReport } from "../../src/core/types.js";

/** One entry in the conversation: a message, a note, a structured block from the conductor, or where a new conversation began. */
export type Line = { seq: number; at: string } & (
  | { who: "you" | "conductor"; text: string }
  /** `error`: something was left changed, so the line is styled as a failure. */
  | { who: "info"; text: string; error?: boolean }
  | { who: "block"; block: ChatBlock }
  | { who: "divider" }
);

export interface State {
  lines: Line[];
  streaming: string;
  conductor: ConductorState;
  conductorTool: string;
  /**
   * The conductor's current turn: when it began (the `conductor.state` event that moved it to thinking) and when it last showed
   * any sign of life (a state change, a tool, or text). Null while it is not thinking. Replayed with the rest, so a reload rebuilds it.
   */
  conductorTurn: { startedAt: string; lastActivityAt: string } | null;
  /** The `at` of the verification whose changed-checks line each worker already has in the chat, so a re-sent one adds nothing. */
  changedNoted: Record<string, string>;
  workers: Record<string, WorkerInfo>;
  tools: Record<string, Step[]>;
  cards: Card[];
  /** The sequence number of each worker's latest `worker.files` event: its file list is read again when this moves. */
  filesSeq: Record<string, number>;
  /** When each worker's latest turn began, for the dashboard's "this turn" time. */
  turnStarts: Record<string, string>;
  /** How many files each worker has, and how many of them it declared as artifacts, as its latest `worker.files` said. */
  fileCounts: Record<string, { total: number; artifacts: number }>;
  /** The seq of the latest event that could change each dashboard list: it is read again when this moves. */
  refresh: Record<Refresh, number>;
  /** The sequence number of the latest event about landing each task: its card raised, the merge, or a failure. */
  landSeen: Record<string, number>;
  /** Each worker's latest plan, as the agent last sent it. */
  plans: Record<string, Array<{ content: string; status?: string }>>;
  /** Each worker's reports, oldest first, at most the last 20. */
  reports: Record<string, WorkerReport[]>;
  rules: Rule[];
  models: ModelSettings | null;
  schedules: ScheduleInfo[];
  /** The chosen theme and appearance settings, as the gateway last said. Null until the first snapshot. */
  appearance: AppearanceState | null;
  /** Run history by schedule name, newest first. Loaded once at start, then kept current by events. */
  runs: Record<string, ScheduleRun[]>;
  /** How many merges and passing checks happened since this page loaded; the scene celebrates when it rises. */
  celebrations: number;
  /** True once the stream has said it replayed everything stored. Nothing animates before that: it is all history. */
  ready: boolean;
  /** Workers that just finished, for the flourish. Only events after `ready` and after page load are recorded. */
  finishes: Record<string, { kind: "done" | "failed"; at: number }>;
  /** When the mascot's bow began: the last active worker just ended done, live. Null until then. */
  bowAt: number | null;
  /** Notes shown in the chat that did not come as events; each takes a sequence number just after the last event, so keys stay unique. */
  notes: number;
  lastSeq: number;
}

const MAX_REPORTS = 20;

/** Events are replayed from the start on connect, so only those after the page loaded may celebrate. An unreadable time does not. */
const loadedAt = Date.now();
const isFresh = (at: string) => Date.parse(at) > loadedAt;

export const initial: State = {
  lines: [],
  streaming: "",
  conductor: "idle",
  conductorTool: "",
  conductorTurn: null,
  changedNoted: {},
  workers: {},
  tools: {},
  cards: [],
  filesSeq: {},
  turnStarts: {},
  fileCounts: {},
  refresh: { tasks: 0, attention: 0, metrics: 0, artifacts: 0 },
  landSeen: {},
  plans: {},
  reports: {},
  rules: [],
  models: null,
  schedules: [],
  appearance: null,
  runs: {},
  celebrations: 0,
  ready: false,
  finishes: {},
  bowAt: null,
  notes: 0,
  lastSeq: 0,
};

type Action =
  | { type: "event"; event: GatewayEvent }
  | { type: "appearance"; appearance: AppearanceState }
  | { type: "ready"; ready: boolean }
  | { type: "note"; text: string; at: string }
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
  if (action.type === "ready") return { ...state, ready: action.ready };
  // A note is not an event and has no sequence number of its own.
  if (action.type === "note") return { ...state, notes: state.notes + 1, lines: [...state.lines, { seq: state.lastSeq + (state.notes + 1) / 1e6, at: action.at, who: "info" as const, text: action.text }].slice(-1000) };
  if (action.type === "snapshot") return { ...state, rules: action.rules, models: action.models, schedules: action.schedules };
  if (action.type === "runs") return { ...state, runs: { ...state.runs, [action.name]: mergeRuns(action.runs, state.runs[action.name] ?? []) } };
  const event = action.event;
  if (event.seq <= state.lastSeq) return state;
  const refresh = { ...state.refresh };
  for (const kind of refreshesOn(event)) refresh[kind] = event.seq;
  const next = { ...state, lastSeq: event.seq, refresh };
  const info = (text: string): Line[] => [...state.lines, { seq: event.seq, at: event.at, who: "info" as const, text }].slice(-1000);
  const put = (worker: WorkerInfo) => ({ ...state.workers, [worker.id]: worker });
  /** The turn, given a sign of life now. Nothing is added to a turn that is not running. */
  const alive = (): State["conductorTurn"] => (state.conductorTurn ? { ...state.conductorTurn, lastActivityAt: event.at } : null);
  // A worker that reaches done or failed after the page is live gets a short flourish; history never does.
  const finished = (worker: WorkerInfo) => {
    const before = state.workers[worker.id];
    const now = displayState(worker);
    const was = before ? displayState(before) : undefined;
    const at = Date.parse(event.at);
    if ((now !== "done" && now !== "failed") || was === now || !state.ready || !isFresh(event.at) || Number.isNaN(at)) return state.finishes;
    return { ...state.finishes, [worker.id]: { kind: now, at } };
  };

  // The mascot bows when the last active worker ends done; the same guards keep history from making him bow.
  const bowed = (worker: WorkerInfo) => {
    const before = state.workers[worker.id];
    const at = Date.parse(event.at);
    if (!state.ready || !isFresh(event.at) || Number.isNaN(at)) return state.bowAt;
    const others = Object.values(state.workers).filter((w) => w.id !== worker.id).map(displayState);
    return bowsOn(before ? displayState(before) : undefined, displayState(worker), others) ? at : state.bowAt;
  };

  switch (event.type) {
    case "chat.message":
      return {
        ...next,
        streaming: event.from === "conductor" ? "" : state.streaming,
        conductorTool: "",
        conductorTurn: event.from === "conductor" ? alive() : state.conductorTurn,
        lines: [...state.lines, { seq: event.seq, at: event.at, who: event.from === "human" ? ("you" as const) : ("conductor" as const), text: event.text }].slice(-1000),
      };
    case "chat.delta":
      return { ...next, streaming: state.streaming + event.text, conductorTurn: alive() };
    case "chat.block":
      return { ...next, lines: [...state.lines, { seq: event.seq, at: event.at, who: "block" as const, block: event.block }].slice(-1000) };
    case "chat.cleared":
      return { ...next, streaming: "", conductorTool: "", lines: [...state.lines, { seq: event.seq, at: event.at, who: "divider" as const }].slice(-1000) };
    case "conductor.state":
      return {
        ...next,
        conductor: event.state,
        conductorTool: event.state === "thinking" ? state.conductorTool : "",
        // A turn begins when the conductor moves into thinking from anything else; thinking again is more of the same turn.
        conductorTurn: event.state !== "thinking" ? null : state.conductorTurn && state.conductor === "thinking" ? alive() : { startedAt: event.at, lastActivityAt: event.at },
      };
    case "conductor.tool":
      return { ...next, conductorTool: event.title.replace(/^@tacet-conductor\//, ""), conductorTurn: alive() };
    case "worker.started":
      // An agent nobody named: say why it was chosen, the first time only.
      if (event.worker.choice && !state.workers[event.worker.id]?.choice) return { ...next, workers: put(event.worker), lines: info(event.worker.choice.text) };
      return { ...next, workers: put(event.worker), lines: info(`Worker ${event.worker.id} started on ${event.worker.taskId} (${event.worker.agent}${event.worker.model ? `, ${event.worker.model}` : ""})`) };
    case "worker.turn_started":
    case "worker.turn_ended":
      return { ...next, turnStarts: event.type === "worker.turn_started" ? { ...state.turnStarts, [event.worker.id]: event.at } : state.turnStarts, workers: put(event.worker), finishes: finished(event.worker), bowAt: bowed(event.worker) };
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
      const v = event.verification;
      const line =
        v.status === "passed"
          ? passedLine(event.workerId, v)
          : v.status === "failed"
            ? failedLine(event.workerId, v)
            : v.status === "running"
              ? `Checking worker ${event.workerId}'s branch`
              : "";
      // Information beside the result, never part of it. A verification sent again, or replayed, says it once.
      const changed = v.status === "passed" || v.status === "failed" ? changedChecksLine(event.workerId, v) : undefined;
      const say = Boolean(changed) && state.changedNoted[event.workerId] !== v.at;
      const added: Line[] = [
        ...(line ? [{ seq: event.seq, at: event.at, who: "info" as const, text: line }] : []),
        ...(say && changed ? [{ seq: event.seq + 0.5, at: event.at, who: "info" as const, text: changed }] : []),
      ];
      return {
        ...next,
        celebrations: state.celebrations + (v.status === "passed" && isFresh(event.at) ? 1 : 0),
        workers: worker ? put({ ...worker, verification: v }) : state.workers,
        changedNoted: say ? { ...state.changedNoted, [event.workerId]: v.at } : state.changedNoted,
        lines: added.length ? [...state.lines, ...added].slice(-1000) : state.lines,
      };
    }
    case "worker.recovered":
      return { ...next, workers: put(event.worker), lines: info(`Worker ${event.worker.id} was ${event.how} after a restart`) };
    case "gateway.restarted":
      return { ...next, lines: info(`Tacet restarted: ${event.workers} open worker(s) and ${event.openCards} open card(s) carried over`) };
    case "worker.ended":
      return {
        ...next,
        workers: put(event.worker),
        finishes: finished(event.worker),
        bowAt: bowed(event.worker),
        lines: event.worker.state === "failed" ? info(`Worker ${event.worker.id} failed: ${event.worker.error}`) : state.lines,
      };
    case "worker.report": {
      const worker = state.workers[event.workerId];
      return {
        ...next,
        // A worker that says it is done is not waiting on its question any more; the gateway withdraws the question's card too.
        workers: worker ? put({ ...worker, lastReport: event.report, waitingOn: event.report.status === "done" && event.report.structured ? undefined : worker.waitingOn }) : state.workers,
        reports: { ...state.reports, [event.workerId]: [...(state.reports[event.workerId] ?? []), event.report].slice(-MAX_REPORTS) },
        lines: info(`Worker ${event.workerId} reported ${event.report.status}`),
      };
    }
    case "worker.files":
      return { ...next, filesSeq: { ...state.filesSeq, [event.workerId]: event.seq }, fileCounts: { ...state.fileCounts, [event.workerId]: { total: event.total, artifacts: event.artifacts } } };
    case "worker.update": {
      if (event.update.kind === "plan") return { ...next, plans: { ...state.plans, [event.workerId]: event.update.entries } };
      if (event.update.kind === "usage") {
        const worker = state.workers[event.workerId];
        return worker ? { ...next, workers: put({ ...worker, usage: { ...worker.usage, ...event.update.usage } }) } : next;
      }
      if (event.update.kind !== "tool") return next;
      // One entry per tool call, updated in place: later updates often carry only the new status.
      const known = state.tools[event.workerId] ?? [];
      const list = foldStep(known, event.update, event.at);
      return list === known ? next : { ...next, tools: { ...state.tools, [event.workerId]: list } };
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
    case "task.landed":
      return { ...next, landSeen: { ...state.landSeen, [event.task]: event.seq }, lines: info(landedLine(event)) };
    case "task.land_failed": {
      const { text, error } = landFailedLine(event);
      return { ...next, landSeen: { ...state.landSeen, [event.task]: event.seq }, lines: [...state.lines, { seq: event.seq, at: event.at, who: "info" as const, text, ...(error ? { error } : {}) }].slice(-1000) };
    }
    case "card.raised":
      return { ...next, landSeen: event.card.kind === "land" && event.card.taskId ? { ...state.landSeen, [event.card.taskId]: event.seq } : state.landSeen, cards: [...state.cards.filter((c) => c.id !== event.card.id), event.card] };
    case "card.resolved":
      return { ...next, cards: state.cards.filter((c) => c.id !== event.card.id) };
    case "rule.changed":
      return { ...next, rules: event.rules, lines: info(`Standing rules updated (${event.rules.length} active)`) };
    default:
      return next;
  }
}
