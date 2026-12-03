import { Box, Text, useAnimation, useApp, useInput } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Card, ChatBlock, ConductorState, GatewayEvent, ModelChoice, ModelSettings, ScheduleInfo, ScheduleRun, WorkerFile, WorkerInfo } from "../core/types.js";
import { effectiveMotion, sceneRows, type Appearance, type AppearanceState } from "../theme/appearance.js";
import { isTerminalReply } from "../theme/detect.js";
import { resolveTheme, type Capabilities } from "../theme/resolve.js";
import { calmActive, workerGlyph } from "../theme/motion.js";
import { bowsOn, mascotFrame, mascotMoving, mascotRole, mascotState, SLEEP_AFTER_MS } from "../theme/mascot.js";
import type { DisplayState } from "../theme/schema.js";
import { createScene, type Scene } from "../theme/scene.js";
import type { ResolvedScene } from "../theme/resolve.js";
import { displayState } from "../theme/states.js";
import type { ThemeEntry } from "../theme/store.js";
import { complete, parseCommand } from "../core/commands.js";
import { changedChecksLine, failedLine, passedLine } from "../core/verification.js";
import { unknownCommandFor, unknownCommandLine } from "./slash.js";
import { workerName, workerTag } from "./worker-name.js";
import { turnClock } from "./turn-clock.js";
import { blockLines, wrap } from "./blocks.js";
import { cardText, landedText, landFailedText } from "./cards.js";
import { copyToClipboard } from "./clipboard.js";
import { accepted, enterAccepts, fresh, helpText, move, Popup, popupLines, type Pick } from "./complete.js";
import { backspaceChar, continueWithBackslash, emptyInput, insertText, killToLineEnd, moveLeft, moveLineEnd, moveLineStart, moveRight, renderInputLines, setInputText, type InputState } from "./input-buffer.js";
import { renderMarkdown, type Span } from "./markdown.js";
import { GridRows, isIdle } from "./scene.js";
import { borderProps, isFresh, paint, ThemeContext, thinkingSince as startOfThinking, titledRule, workerRow } from "./theme.js";

/** The part of the gateway the TUI needs. An HTTP client can stand in for it later. */
export interface TuiGateway {
  subscribe(listener: (event: GatewayEvent) => void, afterSeq?: number): Promise<() => void>;
  chat(text: string): void;
  clearConversation(): Promise<{ cleared: boolean }>;
  answerCard(cardId: string, answer: { optionId?: string; text?: string }): Promise<void>;
  snapshot(): Promise<{ models: ModelSettings }>;
  listModels(profile: string): Promise<string[]>;
  listModelChoices(profile: string): Promise<ModelChoice[]>;
  setModels(change: { conductorModel?: string | null }): Promise<ModelSettings>;
  listSchedules(): ScheduleInfo[];
  listScheduleRuns(name?: string, limit?: number): ScheduleRun[];
  runScheduleNow(name: string): Promise<ScheduleRun>;
  setSchedulePaused(name: string, paused: boolean): Promise<ScheduleInfo>;
  workflowCommands(): Promise<{ workflows: Array<{ name: string; description?: string }>; agent: string | null }>;
  stopWorker(workerId: string, options?: { now?: boolean }): Promise<void>;
  /** What a worker has created, changed, deleted or handed over, as the gateway lists it. */
  listWorkerFiles(workerId: string): { files: WorkerFile[]; truncated: boolean };
  listThemes(): ThemeEntry[];
  getAppearance(): AppearanceState;
  setAppearance(change: Partial<Appearance>): AppearanceState;
  onAppearance(listener: (state: AppearanceState, note?: string) => void): () => void;
  loginLink(): string;
  shutdown(): Promise<void>;
}

type Entry = { who: "you" | "conductor" | "info"; text: string } | { who: "block"; block: ChatBlock };

export interface AppProps {
  gateway: TuiGateway;
  title: string;
  /** Messages to send on start, one after another as typed. */
  initialMessages?: string[];
  /** Opens a URL in the user's browser. */
  openUrl?: (url: string) => void;
  /** What the terminal can draw, found before the first render. */
  caps: Capabilities;
  /** The terminal's own background, when it answered the query. */
  background: "dark" | "light" | undefined;
  signals: { reduced: boolean; ssh: boolean };
  /** How long without activity before the mascot sleeps. For tests. */
  sleepAfterMs?: number;
}

const MAX_COMPACT_WORKERS = 4;

type WorkersView = "compact" | "all" | "hidden";
type RenderLine = { who: Entry["who"]; spans: Span[] };

/** A sentence from the shared wording, in this screen's lower-case-first style. Only the first letter changes: the rest holds paths and script text. */
const lowerFirst = (text: string) => text.replace(/^[A-Z]/, (first) => first.toLowerCase());
/** How long a worker's finish flourish may play. */
const FINISH_MS = 1200;

const RUN_STATUS: Record<ScheduleRun["status"], string> = { running: "running", needs_you: "waiting on a card", done: "done", failed: "failed" };

/** "in 40 min", "in 3 hours", or "due now". */
function untilDue(iso: string): string {
  const minutes = Math.ceil((Date.parse(iso) - Date.now()) / 60_000);
  if (minutes <= 0) return "due now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `in ${hours} hour${hours === 1 ? "" : "s"}` : `in ${Math.round(hours / 24)} days`;
}

/** What went wrong with a theme's file, and which version is being used meanwhile. */
function brokenLine(t: ThemeEntry): string {
  const first = t.problems?.[0];
  const what = first ? `${first.path}: ${first.message}` : "unknown problem";
  const more = t.problems && t.problems.length > 1 ? ` (and ${t.problems.length - 1} more)` : "";
  const label = { builtin: "built-in", user: "your", project: "this project's" }[t.brokenSource ?? t.source];
  return `${label} ${t.id}.json could not be loaded: ${what}${more}; ${t.brokenSource === t.source ? "using the last good version" : `using the ${t.source === "builtin" ? "built-in" : t.source} one`}`;
}

const modelLine = (who: string, slot: { profile: string | null; model: string | null }) =>
  `${who}: ${slot.profile ? `${slot.profile}, ${slot.model ?? "the agent's default model"}` : "asks which agent each time"}`;

export function App({ gateway, title, initialMessages = [], openUrl, caps, background, signals, sleepAfterMs = SLEEP_AFTER_MS }: AppProps) {
  const { exit } = useApp();
  const stdout = process.stdout;
  const [size, setSize] = useState({ columns: stdout.columns ?? 100, rows: stdout.rows ?? 30 });
  const [entries, setEntries] = useState<Entry[]>([]);
  const [streaming, setStreaming] = useState("");
  const [workers, setWorkers] = useState<Map<string, WorkerInfo>>(new Map());
  const [cards, setCards] = useState<Card[]>([]);
  const [conductor, setConductor] = useState<ConductorState>("idle");
  const [conductorTool, setConductorTool] = useState<{ title: string; status?: string } | undefined>();
  const [buf, setBuf] = useState<InputState>(emptyInput);
  const input = buf.text;
  const setInput = (next: string) => setBuf(setInputText(next));
  const [workersView, setWorkersView] = useState<WorkersView>("compact");
  const [scrollOffset, setScrollOffset] = useState(0);
  const historyRef = useRef<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const draftRef = useRef("");
  const [flows, setFlows] = useState<{ workflows: Array<{ name: string; description?: string }>; agent: string | null }>({ workflows: [], agent: null });
  const [models, setModels] = useState<ModelChoice[]>([]);
  const [pick, setPick] = useState<Pick>(fresh(""));
  /** The text Esc closed the list for; it stays closed until the text changes. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  const askedModels = useRef(false);
  const [state, setState] = useState<AppearanceState>(() => gateway.getAppearance());
  /** True once /motion was used in this session: an explicit choice beats the reduced-motion and ssh hints. */
  const [explicitMotion, setExplicitMotion] = useState(false);
  /** When the conductor left idle, from the event that said so. */
  const [thinkingSince, setThinkingSince] = useState(0);
  /** Workers whose finish flourish is playing now. */
  const [finishes, setFinishes] = useState<Map<string, { kind: "done" | "failed"; startedMs: number }>>(new Map());
  /** When the mascot's bow began, while it plays. */
  const [bowAt, setBowAt] = useState<number | undefined>();
  /** The theme's bow length, read by the timer that ends it. */
  const bowMs = useRef(FINISH_MS);
  /** Anything the gateway replays on start is older than this and gets no flourish. */
  const mountedAt = useRef(Date.now());
  const lastShown = useRef(new Map<string, DisplayState>());
  /** Every worker seen so far, for the event handler, which outlives a render. Lines name a worker by its label, so they need more than its id. */
  const known = useRef(new Map<string, WorkerInfo>());
  const conductorSeen = useRef<{ state: ConductorState; since: number }>({ state: "idle", since: 0 });
  /** When the conductor last showed a sign of life in this turn: a state change, a tool or text. Read in render, so it needs no state. */
  const turnActivity = useRef(0);
  /** The `at` of each worker's verification whose changed-checks line is already shown. */
  const changedNoted = useRef(new Map<string, string>());
  /** Set by a merged pull request or passing checks; the next scene tick celebrates once. */
  const celebrate = useRef(false);
  /** Whether a scene is on screen; a celebration asked for while none is would only play later, out of place. */
  const sceneShownRef = useRef(false);
  /** Bumped on every appearance notification, so the theme list is read again when a file arrives or goes. */
  const [themeVersion, setThemeVersion] = useState(0);
  /** The last key or conductor, card or failure event: the idle screen counts from here. */
  const [lastActivity, setLastActivity] = useState(() => Date.now());
  const [clock, setClock] = useState(() => Date.now());
  const sceneRef = useRef<{ source: ResolvedScene; scene: Scene; columns: number; rows: number } | undefined>(undefined);
  const lastTime = useRef(0);

  const add = (entry: Entry) => setEntries((all) => [...all, entry].slice(-500));

  useEffect(() => {
    const onResize = () => setSize({ columns: stdout.columns ?? 100, rows: stdout.rows ?? 30 });
    stdout.on("resize", onResize);
    return () => void stdout.off("resize", onResize);
  }, [stdout]);

  // Your workflows are fetched once, in the background; Tacet's own commands are listed without them until they arrive.
  useEffect(() => {
    gateway.workflowCommands().then(setFlows).catch(() => {});
  }, [gateway]);

  useEffect(() => gateway.onAppearance((next, note) => {
    setState(next);
    setThemeVersion((n) => n + 1);
    if (note) add({ who: "info", text: note });
  }), [gateway]);

  useEffect(() => {
    const putWorker = (worker: WorkerInfo, at: string) => {
      setWorkers((all) => new Map(all).set(worker.id, worker));
      known.current.set(worker.id, worker);
      const next = displayState(worker);
      const before = lastShown.current.get(worker.id);
      const others = [...lastShown.current].filter(([id]) => id !== worker.id).map(([, shown]) => shown);
      const bow = bowsOn(before, next, others) && isFresh(at, mountedAt.current);
      lastShown.current.set(worker.id, next);
      if (bow) {
        const startedMs = Date.now();
        setBowAt(startedMs);
        setTimeout(() => setBowAt((started) => (started === startedMs ? undefined : started)), bowMs.current).unref();
      }
      if (next !== "done" && next !== "failed") {
        // A new turn ends the finish; its flourish must not play on over the new state.
        setFinishes((all) => {
          if (!all.has(worker.id)) return all;
          const rest = new Map(all);
          rest.delete(worker.id);
          return rest;
        });
      }
      if ((next !== "done" && next !== "failed") || before === next || !isFresh(at, mountedAt.current)) return;
      const startedMs = Date.now();
      setFinishes((all) => new Map(all).set(worker.id, { kind: next, startedMs }));
      setTimeout(() => {
        setFinishes((all) => {
          if (all.get(worker.id)?.startedMs !== startedMs) return all;
          const rest = new Map(all);
          rest.delete(worker.id);
          return rest;
        });
      }, FINISH_MS).unref();
    };
    /** "worker " goes before this: the label in quotes, the id beside it only when two workers share a label, the bare id when the worker is not known. */
    const tag = (id: string) => workerTag(id, [...known.current.values()]);
    const handle = (event: GatewayEvent) => {
      if (event.type.startsWith("chat.") || event.type === "card.raised" || (event.type === "worker.ended" && event.worker.state === "failed")) setLastActivity(Date.now());
      if (event.type === "chat.delta" || event.type === "conductor.tool" || event.type === "conductor.state") turnActivity.current = Date.parse(event.at) || Date.now();
      switch (event.type) {
        case "chat.message":
          setStreaming("");
          if (event.from === "conductor") setConductorTool(undefined);
          add({ who: event.from === "human" ? "you" : "conductor", text: event.text });
          break;
        case "chat.delta":
          setStreaming((text) => text + event.text);
          break;
        case "chat.block":
          add({ who: "block", block: event.block });
          break;
        case "chat.cleared":
          setStreaming("");
          setConductorTool(undefined);
          // A new conversation starts on an empty pane. The earlier one is still in the web GUI.
          setEntries([{ who: "info", text: "new conversation · the earlier one is kept in the web GUI (/ui)" }]);
          break;
        case "conductor.tool":
          setConductorTool({ title: event.title, status: event.status });
          break;
        case "conductor.state":
          setConductor(event.state);
          // The end of a silent busy spell is the conductor finishing something: the idle screen counts from there.
          if (event.state === "idle" || event.state === "failed" || event.state === "off") setConductorTool(undefined);
          if (event.state === "idle") setLastActivity(Date.now());
          conductorSeen.current = { state: event.state, since: startOfThinking(conductorSeen.current, event.state, Date.parse(event.at)) };
          setThinkingSince(conductorSeen.current.since);
          break;
        case "worker.started":
          putWorker({ ...event.worker, state: "running" }, event.at);
          add({ who: "info", text: `worker ${tag(event.worker.id)} started on ${event.worker.taskId} (${event.worker.agent}${event.worker.model ? `, ${event.worker.model}` : ""})` });
          break;
        case "gateway.restarted":
          add({ who: "info", text: `Tacet restarted: ${event.workers} open worker(s) and ${event.openCards} open card(s) carried over` });
          break;
        case "worker.recovered":
          putWorker(event.worker, event.at);
          add({ who: "info", text: `worker ${tag(event.worker.id)} was ${event.how} after a restart` });
          break;
        case "worker.turn_started":
        case "worker.turn_ended":
        case "worker.ended":
          putWorker(event.worker, event.at);
          if (event.type === "worker.ended" && event.worker.state === "failed") {
            add({ who: "info", text: `worker ${tag(event.worker.id)} failed: ${event.worker.error}` });
          }
          break;
        case "notify.sent":
          if (!event.sent) add({ who: "info", text: `a notification could not be sent: ${event.error}` });
          break;
        case "schedule.ran":
          add({ who: "info", text: `schedule "${event.name}" is due; the conductor has been sent it` });
          break;
        case "pr.changed":
          if (event.pr.state === "merged" && isFresh(event.at, mountedAt.current) && sceneShownRef.current) celebrate.current = true;
          add({ who: "info", text: `pull request #${event.pr.number} for ${event.pr.task}: ${event.note} (${event.pr.url})` });
          break;
        case "worker.overlap": {
          const other = event.overlaps.at(-1)?.with;
          if (event.fresh.length && other && event.workerId < other) add({ who: "info", text: `workers ${tag(event.workerId)} and ${tag(other)} have both changed ${event.fresh.slice(0, 4).join(", ")}` });
          break;
        }
        case "worker.review": {
          const status = event.review?.status;
          if (status === "running") add({ who: "info", text: `worker ${tag(event.review!.by)} is reviewing worker ${tag(event.workerId)}'s changes` });
          if (status === "approved") add({ who: "info", text: `review of worker ${tag(event.workerId)}'s changes: approved` });
          if (status === "changes_requested") add({ who: "info", text: `review of worker ${tag(event.workerId)}'s changes: changes requested` });
          break;
        }
        case "worker.stuck":
          if (event.stuck?.reason === "repeating") add({ who: "info", text: `worker ${tag(event.workerId)} may be stuck: ${event.stuck.detail}` });
          break;
        case "worker.checks": {
          const { status } = event.verification;
          if (status === "passed" && isFresh(event.at, mountedAt.current) && sceneShownRef.current) celebrate.current = true;
          if (status === "passed") add({ who: "info", text: lowerFirst(passedLine(tag(event.workerId), event.verification)) });
          if (status === "failed") add({ who: "info", text: lowerFirst(failedLine(tag(event.workerId), event.verification)) });
          // Information beside the result. A verification sent again says it once.
          const changed = status === "passed" || status === "failed" ? changedChecksLine(tag(event.workerId), event.verification) : undefined;
          if (changed && changedNoted.current.get(event.workerId) !== event.verification.at) {
            changedNoted.current.set(event.workerId, event.verification.at);
            add({ who: "info", text: lowerFirst(changed) });
          }
          break;
        }
        case "worker.report":
          add({ who: "info", text: `worker ${tag(event.workerId)} reported ${event.report.status}` });
          break;
        case "question.asked":
          add({ who: "info", text: `worker ${tag(event.workerId)} asked a question (${event.route === "card" ? "card for you" : "sent to the conductor"})` });
          break;
        case "question.answered":
          add({ who: "info", text: `question answered by ${event.by === "human" ? "you" : "the conductor"}: ${event.answer}` });
          break;
        case "rule.changed":
          add({ who: "info", text: `standing rules: ${event.rules.length}` });
          break;
        case "task.landed":
          add({ who: "info", text: landedText(event) });
          break;
        case "task.land_failed":
          add({ who: "info", text: landFailedText(event) });
          break;
        case "card.raised":
          setCards((all) => [...all, event.card]);
          break;
        case "card.resolved":
          setCards((all) => all.filter((card) => card.id !== event.card.id));
          break;
      }
    };
    let unsubscribe: (() => void) | undefined;
    void gateway.subscribe(handle, 0).then((off) => {
      unsubscribe = off;
      for (const message of initialMessages) gateway.chat(message);
    });
    return () => unsubscribe?.();
  }, [gateway]);

  const card = cards[0];
  const { appearance } = state;
  // Read on each render like the schedules: the list is short and the files can change under us.
  // A theme whose file broke while it was in use stays listed: what matters is that there is a file to use.
  const themes = useMemo(() => gateway.listThemes().filter((t) => t.file), [gateway, state, themeVersion]);
  const answer = (reply: { optionId?: string; text?: string }) => {
    if (!card) return;
    gateway.answerCard(card.id, reply).catch((error: Error) => add({ who: "info", text: `could not answer: ${error.message}` }));
  };

  const stop = (args: string) => {
    const [id, option] = args.split(/\s+/);
    if (!id) return add({ who: "info", text: "usage: /stop <worker> [now]" });
    const worker = [...workers.values()].find((w) => w.id.toLowerCase() === id.toLowerCase());
    if (!worker) return add({ who: "info", text: `no worker "${id}"` });
    const now = option === "now";
    gateway
      .stopWorker(worker.id, { now })
      .then(() => add({ who: "info", text: `worker ${workerTag(worker.id, [...workers.values()])} stopped` }))
      .catch((error: Error) => add({ who: "info", text: `could not stop worker ${workerTag(worker.id, [...workers.values()])}: ${error.message}` }));
    if (!now && worker.state === "running") add({ who: "info", text: `stopping worker ${workerTag(worker.id, [...workers.values()])}; it writes a summary first (/stop ${worker.id} now skips it)` });
  };

  /** /files lists every worker's files, or one worker's. Artifacts come first; the viewer itself is in the web GUI. */
  const listFiles = (args: string, tell: (text: string) => void) => {
    const target = args.trim();
    const everyone = [...workers.values()];
    const chosen = everyone.filter((w) => !target || w.id.toLowerCase() === target.toLowerCase());
    if (target && !chosen.length) return tell(`no worker "${target}"`);
    const sections = chosen.flatMap((worker) => {
      let list: { files: WorkerFile[]; truncated: boolean };
      try {
        list = gateway.listWorkerFiles(worker.id);
      } catch (error) {
        return [`${worker.id}: could not read its files: ${(error as Error).message}`];
      }
      if (!list.files.length) return target ? [`worker ${workerTag(worker.id, everyone)} has no files yet`] : [];
      const label = workerName(worker, everyone).label;
      const ordered = [...list.files].sort((a, b) => Number(Boolean(b.artifact)) - Number(Boolean(a.artifact)) || a.path.localeCompare(b.path));
      return [
        [
          `${worker.id} ${theme.glyphs.separator} ${worker.taskId} ${theme.glyphs.separator} ${label ? `${label} ${theme.glyphs.separator} ` : ""}${worker.agent} ${theme.glyphs.separator} ${list.files.length} file${list.files.length === 1 ? "" : "s"}`,
          ...ordered.map((f) => `  ${f.kind.padEnd(8)} ${f.change.padEnd(8)} ${f.path}${f.artifact ? ` ${theme.glyphs.separator} artifact: ${f.artifact.title}` : ""}`),
          ...(list.truncated ? ["  and more not listed"] : []),
        ].join("\n"),
      ];
    });
    tell(sections.length ? `${sections.join("\n")}${target ? "" : "\nread them in the web GUI (/ui), on the Files screen"}` : "no worker has created or changed a file yet");
  };

  const appearanceCommand = (name: "theme" | "motion" | "scene", args: string, usage: string, tell: (text: string) => void) => {
    const [first, second, ...extra] = args.split(/\s+/).filter(Boolean);
    const change = (patch: Partial<Appearance>, done: (next: AppearanceState) => string) => {
      try {
        const next = gateway.setAppearance(patch);
        setState(next);
        tell(done(next));
      } catch (error) {
        tell(`${(error as Error).message}\nusage: ${usage}`);
      }
    };
    if (name === "theme" && !first) {
      const motionNow = effectiveMotion(appearance.motion, { ...signals, explicit: explicitMotion });
      const rows = themes.flatMap((t) => [
        `${t.id === state.theme.id ? theme.glyphs.bullet : " "} ${t.id.padEnd(14)} ${t.name} ${theme.glyphs.separator} ${t.source}`,
        ...(t.problems?.length ? [`    ${brokenLine(t)}`] : []),
      ]);
      tell([...rows, `mode ${appearance.mode} (drawn ${theme.mode}) ${theme.glyphs.separator} motion ${motionNow} ${theme.glyphs.separator} scene ${appearance.scene}`, `colours ${state.palette?.name ?? "the theme's own"}`, `switch with ${usage}; /theme mode auto|dark|light; /theme colors theme|<id>`].join("\n"));
    } else if (name === "theme" && first === "mode") {
      const mode = second as Appearance["mode"];
      if (!["auto", "dark", "light"].includes(mode) || extra.length) tell("usage: /theme mode auto|dark|light");
      else change({ mode }, () => `mode is now ${mode}`);
    } else if (name === "theme" && first === "colors") {
      // A theme's colours by its id, a palette of your own by its id, or "theme" for the chosen theme's own.
      const choice = !second || extra.length ? undefined : second === "theme" ? "theme" : state.appearance.customPalettes.some((p) => p.id === second) ? `custom:${second}` : `from:${second}`;
      if (!choice) tell("usage: /theme colors theme|<theme id>|<your palette id>");
      else change({ palette: choice }, (next) => `colours are now ${next.palette?.name ?? "the theme's own"}`);
    } else if (name === "theme") {
      if (second) tell(`usage: ${usage}`);
      else change({ theme: first! }, (next) => `theme is now ${next.theme.file.name}`);
    } else {
      const allowed = name === "motion" ? ["off", "calm", "full"] : ["off", "small", "tall"];
      if (!first || !allowed.includes(first) || second) tell(`usage: ${usage}`);
      else {
        if (name === "motion") setExplicitMotion(true);
        change({ [name]: first } as Partial<Appearance>, () => `${name} is now ${first}`);
      }
    }
  };

  /** Runs what was typed: a Tacet command, or else a message to the conductor (workflows too; the gateway adds the note). */
  const submit = (message: string) => {
    const parsed = parseCommand(message, "tui");
    const tell = (text: string) => add({ who: "info", text });
    const name = parsed?.command.name;
    const args = parsed?.args ?? "";
    if (name === "clear" && !args) {
      // No confirmation, even mid-turn: Ctrl+C is just as final here.
      gateway
        .clearConversation()
        .then(({ cleared }) => !cleared && tell("nothing to clear"))
        .catch((error: Error) => tell(`could not clear: ${error.message}`));
    } else if (name === "ui" && !args) {
      const link = gateway.loginLink();
      openUrl?.(link);
      tell(`opening the web GUI. If no browser opens, use this one-time link: ${link}`);
    } else if (name === "help") {
      tell(helpText());
    } else if (name === "stop") {
      stop(args);
    } else if (name === "model") {
      const [who, ...words] = args.split(/\s+/).filter(Boolean);
      const model = words.join(" ");
      const key = who === "conductor" ? "conductorModel" : undefined;
      if (!who) {
        gateway
          .snapshot()
          .then(({ models: settings }) => {
            tell(`${modelLine("conductor", settings.conductor)}\nworkers run on whatever your agent and workflows are set up to use, unless you name a model for a piece of work or a routing rule does\nchange the conductor's with /model conductor <name>; "default" clears`);
          })
          .catch((error: Error) => tell(`could not read the models: ${error.message}`));
      } else if (!key || !model) tell("usage: /model, /model conductor <name>; use \"default\" to clear. Workers have no default model: name one for a piece of work in chat.");
      else {
        gateway
          .setModels({ [key]: model.toLowerCase() === "default" ? null : model })
          .then(({ conductor: slot }) => {
            tell(`the conductor now uses ${slot.model ?? "the agent's default model"}`);
          })
          .catch((error: Error) => tell(`could not change the model: ${error.message}`));
      }
    } else if (name === "schedules") {
      const [first, ...rest] = args.split(/\s+/).filter(Boolean);
      const action = ["run", "pause", "resume"].includes(first ?? "") ? first : undefined;
      const target = (action ? rest : first ? [first, ...rest] : []).join(" ");
      const fail = (error: Error) => tell(`${error.message}`);
      if (action && !target) tell(`usage: /schedules ${action} <name>`);
      else if (action === "run") {
        gateway.runScheduleNow(target).then((run) => tell(`schedule "${run.schedule}" is running now; see it with /schedules ${run.schedule}`)).catch(fail);
      } else if (action) {
        gateway.setSchedulePaused(target, action === "pause").then((info) => tell(`schedule "${info.name}" ${info.paused ? "paused" : "resumed"}`)).catch(fail);
      } else if (!target) {
        const all = gateway.listSchedules();
        tell(
          all.length
            ? all.map((s) => `${s.name}: ${s.when} · ${s.paused ? "paused" : s.nextDue ? `next ${untilDue(s.nextDue)}` : "not scheduled"} · last run ${s.lastRunStatus ? RUN_STATUS[s.lastRunStatus] : "none yet"}`).join("\n")
            : "no schedules. Ask the conductor to do something regularly, for example: every weekday at 9, check the open pull requests.",
        );
      } else {
        const found = gateway.listSchedules().find((s) => s.name.toLowerCase() === target.toLowerCase());
        if (!found) tell(`no schedule named "${target}"`);
        else {
          const runs = gateway.listScheduleRuns(found.name, 5);
          tell(
            runs.length
              ? [`${found.name}: last ${runs.length} run${runs.length === 1 ? "" : "s"}`, ...runs.map((r) => `${new Date(r.startedAt).toLocaleString()} · ${RUN_STATUS[r.status]}${r.error ? ` · ${r.error}` : ""}${r.replies.at(-1) ? `\n  ${r.replies.at(-1)!.slice(0, 300)}` : ""}`)].join("\n")
              : `${found.name} has not run yet. /schedules run ${found.name} starts it now.`,
          );
        }
      }
    } else if (name === "theme" || name === "motion" || name === "scene") {
      appearanceCommand(name, args, parsed!.command.usage, tell);
    } else if (/^\/files(\s|$)/i.test(message.trim())) {
      listFiles(message.trim().slice("/files".length), tell);
    } else if (name === "copy") {
      const replies = entries.filter((e): e is { who: "conductor"; text: string } => e.who === "conductor");
      const n = args ? Number(args.trim()) : 1;
      if (!Number.isInteger(n) || n < 1) {
        tell("usage: /copy [n] (1 is the latest conductor reply)");
      } else if (replies.length === 0) {
        tell("no conductor reply to copy yet");
      } else if (n > replies.length) {
        tell(`only ${replies.length} conductor repl${replies.length === 1 ? "y" : "ies"} in this session`);
      } else {
        const target = replies[replies.length - n]!.text;
        const result = copyToClipboard(target, stdout);
        if (result.ok) tell(`copied reply ${n} to clipboard (${target.length} chars)`);
        else tell(`could not copy to clipboard: ${result.error ?? "no clipboard tool available"}`);
      }
    } else if (name === "workers") {
      const mode = args.trim().toLowerCase();
      if (!mode) {
        setWorkersView((prev) => {
          const next: WorkersView = prev === "compact" ? "all" : prev === "all" ? "hidden" : "compact";
          tell(`workers strip: ${next}`);
          return next;
        });
      } else if (mode === "compact" || mode === "all" || mode === "hidden" || mode === "hide") {
        const next: WorkersView = mode === "hide" ? "hidden" : mode;
        setWorkersView(next);
        tell(`workers strip: ${next}`);
      } else {
        tell("usage: /workers [compact|all|hide]");
      }
    } else if (name === "a") {
      if (!args) tell("usage: /a <text>");
      else if (!card) tell("there is no open card to answer");
      else answer({ text: args });
    } else if (!/^\/[A-Za-z]/.test(message.trim())) gateway.chat(message);
    else {
      // "/" and a word: a workflow of the agent, or a mistyped command. The workflows are read first, since one of them may be the word.
      // If they cannot be read, the word is sent as it was typed: it cannot be called unknown without the list.
      gateway
        .workflowCommands()
        .then((list) => list.workflows, () => undefined)
        .then((list) => {
          const unknown = unknownCommandFor("tui", message, list);
          if (unknown) tell(unknownCommandLine(unknown));
          else gateway.chat(message);
        });
    }
  };

  // What can be completed. Schedules are read from the gateway on each render; they are few and always current.
  const completion = useMemo(
    () =>
      complete(input, {
        surface: "tui",
        workflows: flows.workflows,
        workflowAgent: flows.agent ?? undefined,
        models: models.map((m) => m.id),
        modelNames: Object.fromEntries(models.flatMap((m) => (m.name ? [[m.id, m.name]] : []))),
        schedules: gateway.listSchedules().map((s) => ({ name: s.name, paused: s.paused })),
        workers: [...workers.values()].filter((w) => w.state !== "stopped" && w.state !== "failed").map((w) => ({ id: w.id, taskId: w.taskId, state: w.state })),
        hasTextCard: Boolean(card?.allowText),
        themes: themes.map((t) => ({ id: t.id, name: t.name })),
      }),
    [input, flows, models, workers, card, gateway, entries, state, themes],
  );
  // Esc closes the list for this text only: any change to the text opens it again, even back to the same words.
  useEffect(() => {
    setDismissed(null);
  }, [input]);
  const shown = dismissed === input ? undefined : completion;
  const items = shown?.items ?? [];
  const active = pick.forInput === input ? pick : fresh(input);
  const open = items.length > 0;
  const highlighted = items[Math.min(active.hi, items.length - 1)];

  // While the list is open on /theme, the highlighted theme is drawn instead; closing the list puts the chosen one back.
  const previewing = open && /^\/theme\s/i.test(input) ? themes.find((t) => t.id === highlighted?.label) : undefined;
  const shownTheme = previewing ?? { id: state.theme.id, file: state.theme.file };
  const mode = appearance.mode === "auto" ? (background ?? "dark") : appearance.mode;
  const theme = useMemo(
    () => resolveTheme(shownTheme.id, shownTheme.file!, { mode, caps, accent: appearance.accent, palette: state.palette }),
    [shownTheme.id, shownTheme.file, mode, caps, appearance.accent, state.palette],
  );
  const motion = effectiveMotion(appearance.motion, { ...signals, explicit: explicitMotion });
  bowMs.current = theme.mascot.bowMs;
  const stripRows = theme.scene ? sceneRows(appearance, motion, size) : 0;
  const idle = isIdle({ motion, idleMinutes: appearance.idleMinutes, hasScene: Boolean(theme.scene), msSinceActivity: clock - lastActivity, openCards: cards.length, conductor });
  const painted = appearance.paintBackground && caps.depth !== "none";
  const bg = painted ? theme.colors.bg : undefined;
  const surface = painted ? theme.colors.surface : undefined;

  useEffect(() => {
    // The conductor's model catalogue is asked for the first time /model is typed; a failure leaves the list without values.
    if (!/^\/models?\s/i.test(input) || askedModels.current) return;
    askedModels.current = true;
    gateway
      .snapshot()
      .then(({ models: settings }) => (settings.conductor.profile ? gateway.listModelChoices(settings.conductor.profile) : []))
      .then(setModels)
      .catch(() => {});
  }, [input, gateway]);

  // Nothing else redraws a quiet screen, so one timer wakes it when the quiet spell is over.
  // It stays off while a card is open or the conductor is busy: neither lets the idle screen start, so waking would only redraw.
  useEffect(() => {
    if (!theme.scene || motion !== "full" || appearance.idleMinutes <= 0 || idle || cards.length > 0 || conductor === "thinking" || conductor === "starting") return;
    const wait = Math.max(1000, lastActivity + appearance.idleMinutes * 60_000 - Date.now());
    const timer = setTimeout(() => setClock(Date.now()), Math.min(wait, 60_000));
    return () => clearTimeout(timer);
  }, [theme.scene, motion, appearance.idleMinutes, idle, lastActivity, clock, cards.length, conductor]);

  useInput((typed, key) => {
    // A terminal's late answer to the background query arrives as typing; it is not for the input line.
    if (isTerminalReply(typed)) return;
    if (key.ctrl && typed === "c") {
      void gateway.shutdown().finally(() => exit());
      return;
    }
    setLastActivity(Date.now());
    // The key that ends the idle screen is not typed anywhere.
    if (idle) return;
    if (key.ctrl && typed === "w") {
      setWorkersView((prev) => (prev === "compact" ? "all" : prev === "all" ? "hidden" : "compact"));
      return;
    }
    if (key.ctrl && typed === "u") {
      setBuf(emptyInput());
      setHistoryIndex(-1);
      return;
    }
    if (key.ctrl && typed === "k") {
      setBuf(killToLineEnd);
      return;
    }
    if ((key.ctrl && typed === "a") || key.home) {
      setBuf(moveLineStart);
      return;
    }
    if (key.ctrl && typed === "e") {
      setBuf(moveLineEnd);
      return;
    }
    if (key.ctrl && typed === "j") {
      setBuf((state) => insertText(state, "\n"));
      setHistoryIndex(-1);
      return;
    }
    if (key.pageUp) {
      setScrollOffset((offset) => offset + Math.max(3, chatHeight - 2));
      return;
    }
    if (key.pageDown) {
      setScrollOffset((offset) => Math.max(0, offset - Math.max(3, chatHeight - 2)));
      return;
    }
    if (key.end) {
      if (scrollOffset > 0) setScrollOffset(0);
      else setBuf(moveLineEnd);
      return;
    }
    if (key.leftArrow) {
      setBuf(moveLeft);
      return;
    }
    if (key.rightArrow) {
      setBuf(moveRight);
      return;
    }
    if (open && key.tab) {
      if (highlighted) setInput(accepted(input, shown!, highlighted));
    } else if (open && (key.upArrow || key.downArrow)) {
      setPick(move(active, items.length, key.upArrow ? -1 : 1));
    } else if (!open && key.upArrow && historyRef.current.length > 0) {
      const next = historyIndex < 0 ? historyRef.current.length - 1 : Math.max(0, historyIndex - 1);
      if (historyIndex < 0) draftRef.current = input;
      setHistoryIndex(next);
      setInput(historyRef.current[next]!);
    } else if (!open && key.downArrow && historyIndex >= 0) {
      const next = historyIndex + 1;
      if (next >= historyRef.current.length) {
        setHistoryIndex(-1);
        setInput(draftRef.current);
      } else {
        setHistoryIndex(next);
        setInput(historyRef.current[next]!);
      }
    } else if (open && key.escape) {
      setDismissed(input);
    } else if (key.return) {
      if (key.shift) {
        setBuf((state) => insertText(state, "\n"));
        setHistoryIndex(-1);
        return;
      }
      const continued = continueWithBackslash(buf);
      if (continued) {
        setBuf(continued);
        setHistoryIndex(-1);
        return;
      }
      if (open && highlighted && enterAccepts(input, shown!, highlighted)) {
        setInput(accepted(input, shown!, highlighted));
        return;
      }
      const message = input.trim();
      setBuf(emptyInput());
      setHistoryIndex(-1);
      draftRef.current = "";
      setScrollOffset(0);
      if (message) {
        if (historyRef.current.at(-1) !== message) historyRef.current.push(message);
        submit(message);
      }
    } else if (key.backspace || key.delete) {
      setBuf(backspaceChar);
      setHistoryIndex(-1);
    } else if (card && input === "" && /^[1-9]$/.test(typed) && card.options[Number(typed) - 1]) {
      // With an empty input line, a digit answers the card on screen.
      answer({ optionId: card.options[Number(typed) - 1]!.id });
    } else if (typed && !key.ctrl && !key.meta && !key.escape && !key.tab) {
      setBuf((state) => insertText(state, typed));
      setHistoryIndex(-1);
    }
  });

  const now = Date.now();
  const list = [...workers.values()];
  const running = list.filter((w) => w.state === "running" || w.state === "starting").length;
  // Prioritize active/waiting workers at the top of the compact strip, then most recent others.
  const orderedWorkers = useMemo(() => {
    const activeStates = new Set<DisplayState>(["running", "starting", "stopping", "waiting"]);
    const activeList = list.filter((w) => activeStates.has(displayState(w)));
    const otherList = list.filter((w) => !activeStates.has(displayState(w))).reverse();
    return [...activeList, ...otherList];
  }, [list]);
  const shownWorkers = useMemo(() => {
    if (workersView === "hidden" || orderedWorkers.length === 0) return [];
    const cap = workersView === "all" ? Math.max(MAX_COMPACT_WORKERS, Math.floor(size.rows / 3)) : MAX_COMPACT_WORKERS;
    return orderedWorkers.slice(0, cap);
  }, [workersView, orderedWorkers, size.rows]);
  const workerStripRows = shownWorkers.length > 0 ? shownWorkers.length + 1 : 0;

  const chatWidth = Math.max(20, size.columns - 2);
  const cardLines = useMemo(() => {
    return card ? cardText(card, chatWidth, cards.length - 1, list) : [];
  }, [card, cards.length, chatWidth, list]);

  // The list of commands takes its rows from the chat area, so nothing below it moves while it is open.
  const popup = popupLines(input, shown, active, flows.agent ?? undefined, flows.workflows, size.columns - 2);
  const inputLines = useMemo(() => renderInputLines(buf).slice(-6), [buf]);
  const showToolLine = (conductor === "thinking" || conductor === "starting") && Boolean(conductorTool);
  const scrollHintRows = scrollOffset > 0 ? 1 : 0;
  const extraInputRows = Math.max(0, inputLines.length - 1) + (showToolLine ? 1 : 0);
  const chatHeight = Math.max(4, size.rows - 3 - stripRows - workerStripRows - (card ? cardLines.length + 2 : 0) - popup.length - scrollHintRows - extraInputRows);
  const allLines = useMemo(() => {
    const all: RenderLine[] = [];
    const push = (entry: Entry, index: number) => {
      if (index > 0 && (entry.who === "you" || entry.who === "conductor")) {
        const prev = entries[index - 1];
        if (prev && (prev.who === "you" || prev.who === "conductor" || prev.who === "block")) {
          all.push({ who: "info", spans: [{ text: "" }] });
        }
      }
      if (entry.who === "block") {
        // Drawn from current worker state on every render, so a workers block stays live.
        for (const text of blockLines(entry.block, workers.values(), chatWidth, theme.glyphs)) all.push({ who: "block", spans: [{ text }] });
        return;
      }
      if (entry.who === "conductor") {
        const rendered = renderMarkdown(entry.text, chatWidth, {
          prefix: { text: "conductor: ", style: "label" },
          bullet: theme.glyphs.bullet,
        });
        for (const line of rendered) all.push({ who: "conductor", spans: line.spans });
        return;
      }
      if (entry.who === "you") {
        const wrapped = wrap(`you: ${entry.text}`, chatWidth);
        wrapped.forEach((text, i) => {
          if (i === 0 && text.startsWith("you: ")) {
            all.push({ who: "you", spans: [{ text: "you: ", style: "label" }, { text: text.slice(5) }] });
          } else {
            all.push({ who: "you", spans: [{ text }] });
          }
        });
        return;
      }
      for (const text of wrap(entry.text, chatWidth)) all.push({ who: "info", spans: [{ text }] });
    };
    entries.forEach((entry, index) => push(entry, index));
    if (streaming.trim()) push({ who: "conductor", text: streaming }, entries.length);
    return all;
  }, [entries, streaming, workers, chatWidth, theme]);
  const maxScroll = Math.max(0, allLines.length - chatHeight);
  const effectiveScroll = Math.min(scrollOffset, maxScroll);
  const lines = useMemo(() => {
    const end = allLines.length - effectiveScroll;
    const start = Math.max(0, end - chatHeight);
    return allLines.slice(start, end);
  }, [allLines, effectiveScroll, chatHeight]);
  const thinking = motion !== "off" && (conductor === "thinking" || conductor === "starting");
  const bowing = motion !== "off" && bowAt !== undefined;
  const shownStates = list.map(displayState);
  // He counts quiet from the last activity or from when he last stopped working, whichever is later; the state flips are seen during render.
  const restful = mascotState({ workers: shownStates, conductor, bowing, msSinceActivity: -1, sleepAfterMs }) === "waiting";
  const restSince = useRef({ restful: true, at: Date.now() });
  if (restSince.current.restful !== restful) restSince.current = { restful, at: Date.now() };
  const quietSince = Math.max(lastActivity, restSince.current.at);
  const mascotNow = mascotState({ workers: shownStates, conductor, bowing, msSinceActivity: now - quietSince, sleepAfterMs });
  // Nothing redraws a quiet screen, so one timer, set once while he rests awake, repaints him asleep. It is not an interval.
  const [, setNudge] = useState(0);
  const resting = mascotNow === "waiting";
  useEffect(() => {
    if (!resting) return;
    const due = quietSince + sleepAfterMs;
    let timer: ReturnType<typeof setTimeout>;
    // A timer can fire a millisecond before the clock says it is due. A repaint then would find him still awake and
    // nothing would try again, so an early timer waits out the rest.
    const arm = () => {
      timer = setTimeout(() => (Date.now() < due ? arm() : setNudge((n) => n + 1)), Math.max(0, due - Date.now()));
      timer.unref();
    };
    arm();
    return () => clearTimeout(timer);
  }, [resting, quietSince, sleepAfterMs]);
  // The longest line that fits beside what is typed. The README lists everything either way; the shorter ones drop the status and with it the mascot.
  const dot = ` ${theme.glyphs.separator} `;
  // The same rule as the web GUI: the turn's age, and from 20 quiet seconds how long it has been quiet.
  const turn = thinking && thinkingSince > 0 ? turnClock(new Date(thinkingSince).toISOString(), new Date(Math.max(turnActivity.current, thinkingSince)).toISOString(), now) : undefined;
  const conductorText = turn ? `conductor ${conductor} ${turn.elapsed}${turn.quiet ? ` ${theme.glyphs.separator} ${turn.quiet}` : ""}` : `conductor ${conductor}`;
  const status = `${conductorText}${dot}${running} running${dot}${cards.length} card${cards.length === 1 ? "" : "s"}`;
  const hints = [
    { mascot: true, text: [status, "/ lists commands, Tab completes", "Ctrl+C quits"].join(dot) },
    { mascot: true, text: [status, "/ lists commands", "Ctrl+C quits"].join(dot) },
    { mascot: false, text: ["/ lists commands", "Ctrl+C quits"].join(dot) },
    { mascot: false, text: "/ for commands" },
  ];
  // The mascot is a fixed width, so fitting does not depend on which frame is showing.
  const lastInputLine = inputLines.at(-1);
  const lastInputWidth = (lastInputLine?.before.length ?? 0) + (lastInputLine?.cursorChar ? 1 : 0) + (lastInputLine?.after.length ?? 0);
  const hint = hints.find((h) => (h.mascot ? theme.mascot.width + 1 : 0) + h.text.length + lastInputWidth + [...theme.glyphs.prompt].length + 4 <= size.columns) ?? { mascot: false, text: "" };
  const mascotMoves = hint.mascot && mascotMoving(mascotNow, motion);
  const mascotBusy = mascotMoves && (mascotNow === "conducting" || mascotNow === "thinking" || mascotNow === "bow");
  // Ink's one shared timer redraws only while something is moving, so a quiet screen is never repainted.
  useAnimation({ interval: 80, isActive: motion !== "off" && !idle && (calmActive(workers.values(), conductor, finishes.size > 0) || mascotBusy) });
  // At full the blink and the z's need a redraw even at rest, but a slow one.
  useAnimation({ interval: 200, isActive: mascotMoves && !mascotBusy });
  const mascot = mascotFrame(theme.mascot, mascotNow, now, motion, bowAt);
  const mascotPaint = paint(theme, mascotRole(mascotNow, theme.mascot.role));
  const sceneShown = Boolean(theme.scene) && (stripRows > 0 || idle);
  const sceneSize = { columns: size.columns, rows: idle ? Math.max(1, size.rows - 2) : stripRows };
  const { time } = useAnimation({ interval: 125, isActive: sceneShown });
  let grid: ReturnType<Scene["draw"]> | undefined;
  if (sceneShown && theme.scene) {
    let held = sceneRef.current;
    if (!held || held.source !== theme.scene) {
      held = { source: theme.scene, scene: createScene(theme.scene, sceneSize, mountedAt.current >>> 0), ...sceneSize };
      sceneRef.current = held;
    } else if (held.columns !== sceneSize.columns || held.rows !== sceneSize.rows) {
      held.scene.resize(sceneSize);
      held.columns = sceneSize.columns;
      held.rows = sceneSize.rows;
    }
    grid = held.scene.draw();
  }
  // Advancing the scene changes it, so it is done after the render, once per animation step; the frame drawn is the one before.
  useEffect(() => {
    sceneShownRef.current = sceneShown;
    const held = sceneRef.current;
    if (!sceneShown || !held) {
      lastTime.current = 0;
      return;
    }
    // The timer's clock restarts at zero when it is switched back on; an effect with no new step adds nothing.
    const delta = time >= lastTime.current ? time - lastTime.current : time;
    lastTime.current = time;
    if (delta <= 0) return;
    held.scene.tick(delta, list.map((w) => ({ id: w.id, taskId: w.taskId, state: displayState(w) })), celebrate.current ? { celebrate: true } : undefined);
    celebrate.current = false;
  }, [time, sceneShown]);

  const edge = paint(theme, "border");
  const roleOf = (who: Entry["who"]) => paint(theme, who === "you" ? "accent" : who === "info" ? "textFaint" : "text");
  const spanProps = (who: Entry["who"], style: Span["style"]) => {
    switch (style) {
      case "label":
        return { ...paint(theme, who === "you" ? "accent" : "text"), bold: true };
      case "heading":
        return { ...paint(theme, "accent"), bold: true };
      case "bold":
        return { bold: true };
      case "italic":
        return { italic: true };
      case "code":
        return paint(theme, "accent");
      case "dim":
        return paint(theme, "textFaint");
      default:
        return {};
    }
  };
  const hiddenWorkers = list.length - shownWorkers.length;
  const workersTitle =
    workersView === "all"
      ? `Workers (${list.length} · Ctrl+W hides)`
      : hiddenWorkers > 0
        ? `Workers (${running} running · ${list.length} total · +${hiddenWorkers} more, Ctrl+W expands)`
        : `Workers (${running} running · ${list.length} total · Ctrl+W)`;

  if (idle && grid) {
    return (
      <ThemeContext.Provider value={theme}>
        <Box flexDirection="column" width={size.columns} height={size.rows - 1} backgroundColor={bg}>
          <GridRows grid={grid} />
          <Box paddingX={1}>
            <Text {...paint(theme, "textFaint")} wrap="truncate">
              <Text {...mascotPaint}>{mascot}</Text> {status}
            </Text>
          </Box>
        </Box>
      </ThemeContext.Provider>
    );
  }

  return (
    <ThemeContext.Provider value={theme}>
      <Box flexDirection="column" width={size.columns} height={size.rows - 1} backgroundColor={bg}>
        {grid && stripRows > 0 ? <GridRows grid={grid} /> : null}
        <Text {...edge} wrap="truncate">{titledRule(theme, title, size.columns)}</Text>
        <Box flexDirection="column" flexGrow={1} paddingX={1}>
          {lines.map((line, index) => (
            <Text key={index} {...roleOf(line.who)}>
              {line.spans.length === 0 || (line.spans.length === 1 && !line.spans[0]!.text)
                ? " "
                : line.spans.map((span, sIdx) => (
                    <Text key={sIdx} {...spanProps(line.who, span.style)}>
                      {span.text}
                    </Text>
                  ))}
            </Text>
          ))}
        </Box>
        {effectiveScroll > 0 ? (
          <Box paddingX={1}>
            <Text {...paint(theme, "textFaint")} wrap="truncate">
              ↑ {effectiveScroll} line{effectiveScroll === 1 ? "" : "s"} above bottom · PgUp/PgDn to scroll · End for latest
            </Text>
          </Box>
        ) : null}
        {shownWorkers.length > 0 ? (
          <Box flexDirection="column">
            <Text {...edge} wrap="truncate">{titledRule(theme, workersTitle, size.columns)}</Text>
            <Box flexDirection="column" paddingX={1}>
              {shownWorkers.map((worker) => {
                const shownState = displayState(worker);
                const row = workerRow(theme, worker, workerGlyph(theme, shownState, now, motion, finishes.get(worker.id)), Math.max(20, size.columns - 2), workerName(worker, list).label);
                const mark = paint(theme, row.role);
                return (
                  <Text key={worker.id} wrap="truncate">
                    <Text {...mark}>{row.glyph}</Text> {row.task} <Text {...mark}>{row.word}</Text> <Text {...paint(theme, "textFaint")}>{row.rest}</Text>
                  </Text>
                );
              })}
            </Box>
          </Box>
        ) : null}
        {card ? (
          <Box flexDirection="column" {...borderProps(theme, "warning")} borderLeft={false} borderRight={false} paddingX={1} backgroundColor={surface}>
            {cardLines.map((line, index) => (
              <Text key={index} bold={index === 0} {...(index === cardLines.length - 1 ? paint(theme, "textFaint") : {})}>
                {line || " "}
              </Text>
            ))}
          </Box>
        ) : null}
        <Popup lines={popup} background={surface} />
        {showToolLine && conductorTool ? (
          <Box paddingX={1}>
            <Text {...paint(theme, "textMuted")} wrap="truncate">
              <Text {...paint(theme, "accent")}>{theme.glyphs.separator}</Text> {conductorTool.title}
              {conductorTool.status ? ` (${conductorTool.status})` : ""}
            </Text>
          </Box>
        ) : null}
        <Box flexDirection="column" paddingX={1}>
          {inputLines.map((line, index) => {
            const isFirst = index === 0;
            const isLast = index === inputLines.length - 1;
            const lead = isFirst ? theme.glyphs.prompt : " ".repeat([...theme.glyphs.prompt].length);
            return (
              <Box key={index} justifyContent="space-between">
                <Text>
                  <Text {...paint(theme, "accent")}>{lead}</Text>
                  {line.before}
                  {line.cursorChar !== undefined ? <Text inverse>{line.cursorChar}</Text> : null}
                  {line.after}
                </Text>
                {isLast ? (
                  <Text {...paint(theme, thinking ? "textMuted" : "textFaint")}>
                    {hint.mascot ? <Text {...mascotPaint}>{mascot}</Text> : null}
                    {hint.mascot ? " " : ""}
                    {hint.text}
                  </Text>
                ) : null}
              </Box>
            );
          })}
        </Box>
      </Box>
    </ThemeContext.Provider>
  );
}
