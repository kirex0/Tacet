import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { complete, parseCommand, type CompletionItem } from "../../src/core/commands.ts";
import type { ModelSettings, Rule, RuleRole, ScheduleInfo, WorkerInfo } from "../../src/core/types.ts";
import { Block } from "./blocks.tsx";
import { Dashboard } from "./dashboard.tsx";
import { useDashboardData } from "./dashboard-data.ts";
import { FilesScreen, InspectorTabs, useFileLists, WorkerPanels, type InspectorTab, type Reading } from "./files.tsx";
import { accepted, enterAccepts, helpRows, knownWorkflows, LIST_ID, OPTION_ID, Suggestions, usageLine, useWorkflows } from "./complete.tsx";
import { DOWN_HELP, DOWN_NOTE, RESTARTED_NOTE } from "./connection.ts";
import { COMPOSER_DRAFT, useDraft, workerDraft } from "./draft.ts";
import { NavStrip } from "./navstrip.tsx";
import { HEADLESS_NOTICE, initialView, navVisible, showComposer } from "./headless.ts";
import { unknownCommand, unknownCommandLine } from "./slash.ts";
import { modelNames, ModelPicker, useCatalogue } from "./modelpick.tsx";
import { clock, ConfirmButton, DecisionCard, Icon, PHASE_TONE, phaseOf, Prose, RestMark, StatusDot, StopWorker, STATUS_LABEL, stoppedPhrase, stoppedWho, Tile, useAction, type IconName } from "./parts.tsx";

const REVIEW_LABEL = { running: "in progress", approved: "approved", changes_requested: "changes requested", unclear: "no clear verdict" } as const;
import { finishedSince, readSeen, Schedules, writeSeen } from "./schedules.tsx";
import { RecentSteps } from "./steps.tsx";
import { canRemoveRule, emptyRuleForm, listField, ruleFormValues, ruleLabel, whenFromForm } from "./rules.ts";
import { api, useGateway, type Line, type Settings, type State, type ThemeEntry } from "./store.ts";
import { AppearanceSection, brokenNote, NO_PREVIEW, useAppearance, type Preview } from "./appearance.tsx";
import { ConductorStatus } from "./mascot.tsx";
import { nameLine, nameSpoken, workerName } from "./worker-name.ts";
import { TurnLine } from "./turn-status.tsx";
import { changedCheckPhrase } from "../../src/core/verification.ts";
import { MotionContext, SceneBand, WorkerGlyph } from "./scene.tsx";
import type { AppearanceState, Appearance, ResolvedPalette } from "../../src/theme/appearance.ts";
import { calmActive } from "../../src/theme/motion.ts";

type View = "conversation" | "dashboard" | "files" | "rules" | "schedules" | "settings";

const STARTERS = ["Start on a ticket: paste its link", "Run two tasks in parallel", "From now on, always…", "What is everyone working on?"];

export function App() {
  const { state, settings, connection, restarted, themes, setAppearance } = useGateway();
  const [view, setView] = useState<View>("conversation");
  /** Headless settings arrive after the first render: the Dashboard opens once, unless a person has already moved. */
  const navigated = useRef(false);
  const modeKnown = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  /** A file asked to be opened in the inspector, from a list, a chat row or a chat card. */
  const [reading, setReading] = useState<Reading | undefined>();
  /** A schedule to show open when the Schedules screen is reached through a /schedules command. */
  const [expand, setExpand] = useState<string | undefined>();
  /** Set once /motion is typed here: an explicit choice beats the device's reduced-motion setting. */
  const [explicitMotion, setExplicitMotion] = useState(false);
  const [preview, setPreview] = useState<Preview>(NO_PREVIEW);
  const { theme, mode, motion } = useAppearance(state.appearance, explicitMotion, themes, preview);
  /** Whether the Dashboard's task list asks for archived tasks too. */
  const [showArchived, setShowArchived] = useState(false);
  // Read here, not on the Dashboard, so its count in the side nav is current on every screen.
  const dashboard = useDashboardData(state.refresh, state.ready, showArchived);
  const motionValue = useMemo(
    () => ({ theme, motion, calm: motion !== "off" && calmActive(Object.values(state.workers), state.conductor, false), finishes: state.finishes }),
    [theme, motion, state.workers, state.conductor, state.finishes],
  );
  const sceneSize = state.appearance?.appearance.scene ?? "off";
  // Not before the stream says it has replayed history: the scene then starts from the workers as they are, and nobody "leaves" that left long ago.
  const band =
    state.ready && motion === "full" && sceneSize !== "off" && theme?.scene ? (
      <SceneBand rows={sceneSize === "tall" ? 8 : 4} workers={Object.values(state.workers)} theme={theme} celebrations={state.celebrations} />
    ) : null;
  const waiting = state.cards.length;
  const [seen, setSeen] = useState(readSeen);
  const unseenRuns = finishedSince(state.runs, seen);

  useEffect(() => {
    document.title = waiting ? `(${waiting}) Tacet` : "Tacet";
  }, [waiting]);

  // While the Schedules screen is open, what finishes is seen: the count on its nav entry starts again from now.
  useEffect(() => {
    if (view !== "schedules" || !unseenRuns) return;
    const now = new Date().toISOString();
    writeSeen(now);
    setSeen(now);
  }, [view, unseenRuns]);
  useEffect(() => {
    writeSeen(seen);
  }, [seen]);

  useEffect(() => {
    if (!settings || modeKnown.current) return;
    modeKnown.current = true;
    if (!navigated.current) setView(initialView(settings.mode));
  }, [settings]);

  const switchMode = () => {
    setAppearance({ mode: mode === "dark" ? "light" : "dark" }).catch(() => {});
  };

  if (connection === "signed-out") {
    return (
      <Gate title="Not signed in">
        {restarted && <p>{RESTARTED_NOTE}</p>}
        <p>
          In the Tacet terminal, type <code>/ui</code> and press Enter. It opens a one-time sign-in link for this browser.
        </p>
        <p>
          From a terminal in the project, <code>tacet open</code> opens a sign-in link too, and <code>tacet serve</code> prints one when it starts.
        </p>
      </Gate>
    );
  }
  if (!settings) {
    return (
      <Gate title={connection === "loading" ? "Connecting…" : "Tacet is not running"}>
        {connection !== "loading" && (
          <p>
            Start it with <code>tacet</code> and this page will reconnect.
          </p>
        )}
      </Gate>
    );
  }

  const workers = Object.values(state.workers);
  const inspecting = selected ? state.workers[selected] : undefined;
  const go = (next: View, schedule?: string) => {
    navigated.current = true;
    setView(next);
    setExpand(schedule);
    if (next !== "conversation") setSelected(null);
  };
  const nav: Array<[View, string, IconName, number]> = [
    ["conversation", "Conversation", "chat", waiting],
    ["dashboard", "Dashboard", "board", dashboard.attention?.length ?? 0],
    ["files", "Files", "folder", 0],
    ["rules", "Rules", "rules", state.rules.length],
    ["schedules", "Schedules", "clock", unseenRuns],
    ["settings", "Settings", "settings", 0],
  ].filter(([id]) => navVisible(id as View, settings.mode)) as Array<[View, string, IconName, number]>;

  return (
    <MotionContext.Provider value={motionValue}>
    <div className={inspecting ? (reading?.workerId === inspecting.id ? "shell inspecting reading" : "shell inspecting") : "shell"} data-link={connection}>
      <aside className="side">
        <div className="brand">
          <Tile tone="accent">
            <RestMark size={20} />
          </Tile>
          <span className="wordmark">Tacet</span>
        </div>

        <NavStrip current={view} smooth={motion !== "off"}>
          {nav.map(([id, label, icon, count]) => (
            <button key={id} className="nav" aria-current={view === id ? "page" : undefined} onClick={() => go(id)}>
              <Icon name={icon} />
              <span>{label}</span>
              {count > 0 && <span className={id === "conversation" || id === "dashboard" ? "count needs" : "count"}>{count}</span>}
            </button>
          ))}
        </NavStrip>

        <WorkerList
          workers={workers}
          lastKnown={connection === "down"}
          selected={selected}
          onSelect={(id) => {
            setSelected(id === selected ? null : id);
            setView("conversation");
          }}
        />

        <footer className="side-foot">
          <ConductorStatus workers={state.workers} conductor={state.conductor} tool={state.conductorTool} turn={state.conductorTurn} bowAt={state.bowAt} connected={connection === "live"} down={connection === "down"} ready={state.ready} lines={state.lines} cards={state.cards} streaming={state.streaming} />
          <button className="icon-button" onClick={switchMode} aria-label={`Switch to ${mode === "dark" ? "light" : "dark"} mode`}>
            <Icon name={mode === "dark" ? "sun" : "moon"} />
          </button>
        </footer>
      </aside>

      <main className="stage">
        {(connection === "reconnecting" || connection === "down") && (
          <div className="link-banner" role="status" data-link={connection}>
            {connection === "down" ? (
              <>
                <strong>{DOWN_NOTE}</strong>
                <span>{DOWN_HELP}</span>
              </>
            ) : (
              <strong>Reconnecting to the gateway…</strong>
            )}
          </div>
        )}
        {view === "conversation" && <Conversation
            state={state}
            linked={connection === "live"}
            composer={showComposer(settings.mode)}
            models={state.models ?? settings.models}
            workers={workers}
            schedules={state.schedules}
            themes={themes}
            band={band}
            onAppearance={setAppearance}
            onExplicitMotion={() => setExplicitMotion(true)}
            onPreviewTheme={(themeId) => setPreview((now) => (now.themeId === themeId ? now : { ...now, themeId }))}
            onView={go}
            onOpenWorker={setSelected}
            onOpenFile={(workerId, file) => {
              setSelected(workerId);
              setReading({ workerId, ...file });
            }}
          />}
        {view === "dashboard" && (
          <Dashboard
            state={state}
            data={dashboard}
            showArchived={showArchived}
            onShowArchived={setShowArchived}
            onOpenWorker={(id) => {
              setSelected(id);
              setView("conversation");
            }}
            onOpenFile={(workerId, fileId) => {
              setSelected(workerId);
              setReading({ workerId, id: fileId });
            }}
            onView={go}
            lastKnown={connection === "down"}
          />
        )}
        {view === "files" && (
          <FilesScreen
            onConversation={() => go("conversation")}
            workers={workers}
            filesSeq={state.filesSeq}
            onOpen={(workerId, file) => {
              setSelected(workerId);
              setReading({ workerId, id: file.id });
            }}
            onOpenWorker={(id) => {
              setSelected(id);
              setReading(undefined);
            }}
          />
        )}
        {view === "rules" && <Rules rules={state.rules} settings={settings} />}
        {view === "schedules" && (
          <Schedules
            schedules={state.schedules}
            runs={state.runs}
            workers={state.workers}
            expand={expand}
            onOpenWorker={(id) => {
              setSelected(id);
              setView("conversation");
            }}
          />
        )}
        {view === "settings" && <SettingsView settings={settings} appearance={state.appearance} themes={themes} mode={mode} onAppearance={setAppearance} onExplicitMotion={() => setExplicitMotion(true)} onPreviewAccent={(accent) => setPreview((now) => ({ ...now, accent }))} onPreviewPalette={(palette) => setPreview((now) => ({ ...now, palette }))} />}
      </main>

      {inspecting && (
        <Inspector
          key={inspecting.id}
          worker={inspecting}
          tools={state.tools[inspecting.id] ?? []}
          state={state}
          reading={reading?.workerId === inspecting.id ? reading : undefined}
          onRead={(file) => setReading(file ? { workerId: inspecting.id, id: file.id } : undefined)}
          onClose={() => {
            setSelected(null);
            setReading(undefined);
          }}
        />
      )}
    </div>
    </MotionContext.Provider>
  );
}

function Gate({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="gate">
      <Tile tone="accent">
        <RestMark size={22} />
      </Tile>
      <h1>{title}</h1>
      {children}
    </main>
  );
}

function WorkerList({ workers, selected, lastKnown, onSelect }: { workers: WorkerInfo[]; selected: string | null; /** The gateway is not running: the states shown are the last it said. */ lastKnown: boolean; onSelect: (id: string) => void }) {
  const byId = useMemo(() => Object.fromEntries(workers.map((worker) => [worker.id, worker])), [workers]);
  const tasks = useMemo(() => {
    const byTask = new Map<string, WorkerInfo[]>();
    for (const worker of workers) byTask.set(worker.taskId, [...(byTask.get(worker.taskId) ?? []), worker]);
    // Tasks that are still open come first; within that, newest first.
    const live = (list: WorkerInfo[]) => list.some((w) => w.state !== "stopped" && w.state !== "failed");
    return [...byTask.entries()].reverse().sort((a, b) => Number(live(b[1])) - Number(live(a[1])));
  }, [workers]);

  return (
    <section className="tasks" aria-label="Tasks" data-last-known={lastKnown ? "" : undefined}>
      <h2 className="label">Tasks</h2>
      {lastKnown && <p className="last-known">Last known: the gateway is not running.</p>}
      {tasks.length === 0 && <p className="quiet">Nothing has been started.</p>}
      {tasks.map(([task, list]) => (
        <div key={task} className="task">
          <div className="task-name">{task}</div>
          {list.map((worker) => {
            const phase = phaseOf(worker);
            const name = workerName(worker, byId);
            const stopped = stoppedPhrase(worker);
            return (
              // The stop control sits beside the row's button, not in it: a button cannot hold a button.
              <div key={worker.id} className="worker-row">
                <button className="worker" aria-pressed={selected === worker.id} data-phase={phase} onClick={() => onSelect(worker.id)} title={stopped} aria-label={stopped ? `${nameSpoken(name)}, ${stopped.toLowerCase()}` : undefined}>
                  <StatusDot phase={phase} />
                  <span className="worker-name" title={nameLine(name)}>
                    <span className="worker-text">
                      <span className="worker-label">{name.label ?? name.agent}</span>
                      {name.label && <span className="worker-agent">{name.agent}</span>}
                    </span>
                    <WorkerGlyph worker={worker} />
                  </span>
                  <span className="worker-phase">{worker.stopping ? "Stopping" : worker.stuck ? "Stuck?" : worker.verification?.status === "running" ? "Checking" : STATUS_LABEL[phase]}</span>
                </button>
                {!lastKnown && <StopWorker worker={worker} label={name.label} />}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}

/** What a command said. Kept only on this screen and never sent to the conductor, so it is gone after a reload. */
type Local = { id: number; after: number } & ({ kind: "info"; text: string } | { kind: "help" });

function Conversation({
  state,
  models,
  workers,
  schedules,
  themes,
  band,
  onAppearance,
  onExplicitMotion,
  onPreviewTheme,
  onView,
  onOpenWorker,
  onOpenFile,
  linked,
  composer,
}: {
  state: State;
  /** False in headless mode: there is no conductor to message. */
  composer: boolean;
  /** The page is in touch with the gateway: only then does a turn's clock mean anything. */
  linked: boolean;
  models: ModelSettings;
  workers: WorkerInfo[];
  schedules: ScheduleInfo[];
  themes: ThemeEntry[];
  /** The scene band, when motion and the chosen theme allow one. */
  band: ReactNode;
  onAppearance: (change: Partial<Appearance>) => Promise<AppearanceState>;
  onExplicitMotion: () => void;
  /** Paints a theme for as long as it is highlighted in the command list; null puts the chosen one back. */
  onPreviewTheme: (themeId: string | null) => void;
  onView: (view: View, schedule?: string) => void;
  onOpenWorker: (workerId: string) => void;
  onOpenFile: (workerId: string, file: { id?: string; path?: string }) => void;
}) {
  // Kept outside this screen: opening Settings unmounts it, and the draft has to be there when it comes back.
  const [text, setText] = useDraft(COMPOSER_DRAFT);
  const [local, setLocal] = useState<Local[]>([]);
  const [pick, setPick] = useState({ forInput: "", hi: 0 });
  /** The text Esc closed the list for; it stays closed until the text changes. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  const lastSeq = useRef(0);
  const localId = useRef(0);
  lastSeq.current = state.lastSeq;
  const [confirming, setConfirming] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);
  const { error, run } = useAction();
  const end = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // A draft that comes back with several lines needs the box tall again.
  useEffect(() => {
    if (field.current && text) grow(field.current);
  }, []);
  const first = state.cards[0];
  const live = useMemo(
    () => ({ plans: state.plans, tools: state.tools, filesSeq: state.filesSeq, turnStarts: state.turnStarts, ready: state.ready }),
    [state.plans, state.tools, state.filesSeq, state.turnStarts, state.ready],
  );

  // Braces matter: newer browsers return a promise from scrollIntoView, and React would treat a returned value as a cleanup function.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [state.lines.length, state.streaming, state.cards.length]);

  // As in the terminal: with nothing typed, a digit answers the decision on screen.
  useEffect(() => {
    if (!first) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const typing = target.tagName === "INPUT" || target.tagName === "SELECT" || (target.tagName === "TEXTAREA" && (target as HTMLTextAreaElement).value !== "");
      const option = first.options[Number(event.key) - 1];
      if (typing || event.ctrlKey || event.metaKey || event.altKey || !/^[1-9]$/.test(event.key) || !option) return;
      event.preventDefault();
      void api("POST", `/cards/${first.id}/answer`, { optionId: option.id }).catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [first]);

  const thinking = state.conductor === "thinking" || state.conductor === "starting";
  // Nothing counts as live until the stream has replayed everything stored, and not while the gateway is out of reach.
  const turn = linked && state.ready && state.conductor === "thinking" ? state.conductorTurn : null;
  const slash = text.startsWith("/");
  const flows = useWorkflows(slash);
  const conductorProfile = models.conductor.profile;
  const catalogue = useCatalogue(/^\/models?\s/i.test(text) && Boolean(conductorProfile));
  const completion = useMemo(
    () =>
      complete(text, {
        surface: "gui",
        workflows: flows.workflows,
        workflowAgent: flows.agent ?? undefined,
        models: catalogue && catalogue !== "failed" && conductorProfile ? (catalogue[conductorProfile] ?? []) : [],
        modelNames: catalogue && catalogue !== "failed" ? modelNames(conductorProfile) : {},
        schedules: schedules.map((s) => ({ name: s.name, paused: s.paused })),
        workers: workers.filter((w) => w.state !== "stopped" && w.state !== "failed").map((w) => ({ id: w.id, taskId: w.taskId, state: w.state })),
        hasTextCard: state.cards.some((card) => card.allowText),
        themes: themes.filter((t) => t.file).map((t) => ({ id: t.id, name: t.name })),
      }),
    [text, flows, catalogue, conductorProfile, schedules, workers, state.cards, themes],
  );
  // Esc closes the list for this text only: any change to the text opens it again, even back to the same words.
  useEffect(() => {
    setDismissed(null);
  }, [text]);
  const closed = dismissed === text;
  const items = closed ? [] : (completion?.items ?? []);
  const open = items.length > 0;
  const hi = open && pick.forInput === text ? Math.min(pick.hi, items.length - 1) : 0;
  const usage = completion && !closed && items.length === 0 ? usageLine(text, flows.workflows) : undefined;

  // While the list is open on /theme, the highlighted theme is painted instead; closing the list, moving off a theme or Esc puts the chosen one back.
  // Nothing is sent to the gateway until the command is submitted.
  const highlightedTheme = open && /^\/theme\s/i.test(text) ? themes.find((t) => t.file && t.id === items[hi]?.label)?.id ?? null : null;
  useEffect(() => {
    onPreviewTheme(highlightedTheme);
  }, [highlightedTheme]);
  useEffect(() => () => onPreviewTheme(null), []);

  const tell = (line: string) => setLocal((all) => [...all, { id: localId.current++, after: lastSeq.current, kind: "info", text: line }]);
  const choose = (item: CompletionItem) => {
    if (completion) setText(accepted(text, completion, item));
    field.current?.focus();
  };

  /** Runs a Tacet command. False when the text is not one, and then it goes to the conductor as it is (workflows included). */
  const command = (message: string): boolean => {
    const parsed = parseCommand(message, "gui");
    if (!parsed) return false;
    const { args } = parsed;
    const fail = (problem: Error) => tell(problem.message);
    switch (parsed.command.name) {
      case "clear":
        if (args) return false;
        clear();
        return true;
      case "help":
      case "dashboard":
      case "rules":
      case "settings": {
        if (args) return false;
        const name = parsed.command.name;
        if (name === "help") setLocal((all) => [...all, { id: localId.current++, after: lastSeq.current, kind: "help" }]);
        else onView(name);
        return true;
      }
      case "theme":
      case "motion":
      case "scene": {
        const name = parsed.command.name;
        const usage = parsed.command.usage;
        const [word, second, ...extra] = args.split(/\s+/).filter(Boolean);
        const change = (patch: Partial<Appearance>, done: (next: AppearanceState) => string) =>
          onAppearance(patch)
            .then((next) => tell(done(next)))
            .catch((problem: Error) => tell(`${problem.message}\nUsage: ${usage}`));
        if (name === "theme" && !word) {
          const rows = themes.filter((t) => t.file).flatMap((t) => [`${t.id === state.appearance?.theme.id ? "•" : " "} ${t.id} (${t.name}, ${t.source})`, ...(brokenNote(t) ? [`    ${brokenNote(t)}`] : [])]);
          tell(`${rows.join("\n")}\nSwitch with ${usage}, or /theme mode auto|dark|light. The Settings screen shows them too.`);
        } else if (name === "theme" && word === "mode") {
          const next = second as Appearance["mode"];
          if (!["auto", "dark", "light"].includes(next) || extra.length) tell("Usage: /theme mode auto|dark|light");
          else change({ mode: next }, () => `Mode is now ${next}.`);
        } else if (name === "theme") {
          if (second) tell(`Usage: ${usage}`);
          else change({ theme: word! }, (next) => `Theme is now ${next.theme.file.name}.`);
        } else {
          const allowed = name === "motion" ? ["off", "calm", "full"] : ["off", "small", "tall"];
          if (!word || !allowed.includes(word) || second) tell(`Usage: ${usage}`);
          else {
            change({ [name]: word } as Partial<Appearance>, () => {
              if (name === "motion") onExplicitMotion();
              return `${name[0]!.toUpperCase()}${name.slice(1)} is now ${word}.`;
            });
          }
        }
        return true;
      }
      case "model": {
        const [who, ...words] = args.split(/\s+/).filter(Boolean);
        const model = words.join(" ");
        if (!who) {
          const { profile, model: current } = models.conductor;
          tell(profile ? `The conductor runs on ${profile}, ${current ?? "the agent's default model"}.` : "The conductor asks which agent to use each time.");
        } else if (who.toLowerCase() !== "conductor" || !model) {
          tell("Usage: /model conductor <name>. Use default to go back to the agent's own model.");
        } else {
          const standard = model.toLowerCase() === "default";
          api("PUT", "/models", { conductorModel: standard ? null : model })
            .then(() => tell(`The conductor now uses ${standard ? "the agent's default model" : model}.${thinking ? " It applies after the current turn." : ""}`))
            .catch(fail);
        }
        return true;
      }
      case "schedules": {
        const [first, ...rest] = args.split(/\s+/).filter(Boolean);
        const action = first === "run" || first === "pause" || first === "resume" ? first : undefined;
        const target = (action ? rest : first ? [first, ...rest] : []).join(" ");
        if (!action && !target) {
          onView("schedules");
          return true;
        }
        if (action && !target) {
          tell(`Usage: /schedules ${action} <name>`);
          return true;
        }
        const found = schedules.find((s) => s.name.toLowerCase() === target.toLowerCase());
        if (!found) {
          tell(`No schedule named "${target}".`);
          return true;
        }
        if (!action) {
          onView("schedules", found.name);
          return true;
        }
        api("POST", `/schedules/${encodeURIComponent(found.name)}/${action}`)
          .then(() => tell(action === "run" ? `Schedule "${found.name}" is running now. See it with /schedules ${found.name}.` : `Schedule "${found.name}" ${action === "pause" ? "paused" : "resumed"}.`))
          .catch(fail);
        return true;
      }
      case "stop": {
        const [id, option] = args.split(/\s+/);
        const worker = id ? workers.find((w) => w.id.toLowerCase() === id.toLowerCase()) : undefined;
        if (!id) tell("Usage: /stop <worker> [now]");
        else if (!worker) tell(`No worker "${id}".`);
        else if (worker.state === "stopped" || worker.state === "failed") tell(`Worker ${worker.id} is already closed.`);
        else {
          const now = option === "now";
          api("POST", `/workers/${worker.id}/stop`, now ? { now: true } : {})
            .then(() => tell(now ? `Worker ${worker.id} is stopping now.` : `Stopping worker ${worker.id}. It writes a summary first; /stop ${worker.id} now skips it.`))
            .catch(fail);
        }
        return true;
      }
      case "a": {
        const card = state.cards.findLast((c) => c.allowText);
        if (!args) tell("Usage: /a <text>");
        else if (!card) tell("There is no open card that takes a typed answer.");
        else {
          api("POST", `/cards/${card.id}/answer`, { text: args })
            .then(() => tell(`Answered: ${card.title}`))
            .catch(fail);
        }
        return true;
      }
      default:
        return false;
    }
  };

  const send = (message: string) => {
    if (!message.trim()) return;
    setText("");
    if (field.current) field.current.style.height = "";
    const typed = message.trim();
    if (command(typed)) return;
    const chat = () => run(api("POST", "/chat/messages", { text: typed }));
    // "/" and a word: a command, or a mistyped one. The agent's workflows are read first, since one of them may be the word.
    if (!/^\/[A-Za-z]/.test(typed)) return chat();
    void knownWorkflows().then((list) => {
      const unknown = unknownCommand(typed, list);
      if (unknown) tell(unknownCommandLine(unknown));
      else chat();
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (open && completion) {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step) {
        event.preventDefault();
        setPick({ forInput: text, hi: (hi + step + items.length) % items.length });
        return;
      }
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        choose(items[hi]!);
        return;
      }
      if (event.key === "Escape") {
        // Closes the list only; the worker panel also listens for Escape on the window.
        event.preventDefault();
        event.stopPropagation();
        setDismissed(text);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && enterAccepts(text, completion, items[hi]!)) {
        event.preventDefault();
        choose(items[hi]!);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send(text);
    }
  };
  const grow = (element: HTMLTextAreaElement) => {
    element.style.height = "";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  };
  // Everything up to the latest divider is from a conversation the conductor no longer remembers.
  // It is hidden, so a new conversation looks new, and one click brings it back.
  const divider = state.lines.findLastIndex((line) => line.who === "divider");
  const earlierCount = state.lines.slice(0, divider + 1).filter((line) => line.who === "you" || line.who === "conductor").length;
  const hidden = showEarlier ? 0 : divider + 1;
  const empty = state.lines.length - hidden === 0 && !state.streaming.trim() && state.cards.length === 0 && local.length === 0;
  // What commands said sits after the last event that had happened when it was shown.
  const merged: Array<{ line: Line; index: number } | { local: Local }> = [];
  let next = 0;
  state.lines.forEach((line, index) => {
    while (next < local.length && local[next]!.after < line.seq) merged.push({ local: local[next++]! });
    merged.push({ line, index });
  });
  while (next < local.length) merged.push({ local: local[next++]! });
  const current = state.lines.slice(divider + 1).some((line) => line.who === "you" || line.who === "conductor");
  const canClear = current || thinking || Boolean(state.streaming.trim());
  const clear = () => {
    setConfirming(false);
    setShowEarlier(false);
    setLocal([]);
    run(api("POST", "/chat/clear"));
  };

  return (
    <div className="conversation">
      <div>
      {band}
      <div className="conversation-head">
        {confirming ? (
          <div className="confirm" role="alertdialog" aria-label="Start a new conversation">
            <span>The conductor is working. Stop it and start a new conversation?</span>
            <button type="button" onClick={clear}>
              Start new
            </button>
            <button type="button" className="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        ) : (
          canClear && (
            <button type="button" className="ghost" onClick={() => (thinking ? setConfirming(true) : clear())}>
              New conversation
            </button>
          )
        )}
      </div>
      </div>
      <div className="scroll">
        <div className="column">
          {earlierCount > 0 && (
            <button type="button" className="earlier-toggle" aria-expanded={showEarlier} onClick={() => setShowEarlier((shown) => !shown)}>
              {showEarlier ? "Hide earlier conversation" : `Show earlier conversation · ${earlierCount} message${earlierCount === 1 ? "" : "s"}`}
            </button>
          )}
          {empty ? (
            <div className="welcome">
              <Tile tone="accent">
                <RestMark size={26} />
              </Tile>
              <h1>What should get done?</h1>
              <p>Tacet hands it to your coding agents and stays quiet until there is a result, or a decision only you can make.</p>
              {earlierCount > 0 && (
                // Only after a clear: what that did and did not do. The gateway keeps workers, cards, rules and the ledger,
                // and gives the new conversation a summary of them, but none of the earlier messages.
                <p className="welcome-kept">
                  Your workers keep running, in the sidebar and on the Dashboard. The conductor starts fresh and does not remember the earlier messages, which are one click away under Show earlier conversation.
                </p>
              )}
              <div className="starters">
                {STARTERS.map((starter) => (
                  <button
                    key={starter}
                    className="starter"
                    onClick={() => {
                      setText(starter.replace(/…$/, " ").replace(/: paste its link$/, ": "));
                      field.current?.focus();
                    }}
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <ol className="thread">
              {merged.map((entry) => {
                if ("local" in entry) {
                  const item = entry.local;
                  return item.kind === "help" ? (
                    <li key={`local-${item.id}`} className="card local-help">
                      <div className="local-help-head">
                        <h3 className="label">Commands you can type here</h3>
                        <span className="local-tag">Not sent</span>
                      </div>
                      <ul>
                        {helpRows().map((row) => (
                          <li key={row.usage}>
                            <code>{row.usage}</code>
                            <span>{row.description}</span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ) : (
                    <li key={`local-${item.id}`} className="note local">
                      <span>{item.text}</span>
                      <span className="local-tag">Not sent</span>
                    </li>
                  );
                }
                const { line, index } = entry;
                return index < hidden ? null : line.who === "block" ? (
                  <Block key={line.seq} block={line.block} workers={workers} live={live} onOpen={onOpenWorker} onOpenFile={onOpenFile} />
                ) : line.who === "divider" ? (
                  <li key={line.seq} className="divider">
                    <div className="divider-rule">
                      <strong>New conversation</strong>
                      <time>{clock(line.at)}</time>
                    </div>
                    <p>The conductor does not remember anything above this line.</p>
                  </li>
                ) : line.who === "info" ? (
                  <li key={line.seq} className="note" data-error={line.error ? "" : undefined}>
                    <span>{line.text}</span>
                    <time>{clock(line.at)}</time>
                  </li>
                ) : line.who === "you" ? (
                  <li key={line.seq} className={index < divider ? "msg you earlier" : "msg you"}>
                    <div className="bubble">{line.text}</div>
                    <time>{clock(line.at)}</time>
                  </li>
                ) : (
                  <li key={line.seq} className={index < divider ? "msg conductor earlier" : "msg conductor"}>
                    <Tile tone="accent" size="sm">
                      <RestMark size={15} />
                    </Tile>
                    <div>
                      <div className="msg-head">
                        <strong>Conductor</strong>
                        <time>{clock(line.at)}</time>
                      </div>
                      <Prose text={line.text} />
                    </div>
                  </li>
                );
              })}
              {state.streaming.trim() ? (
                <li className="msg conductor live">
                  <Tile tone="accent" size="sm">
                    <RestMark size={15} />
                  </Tile>
                  <div>
                    <div className="msg-head">
                      <strong>Conductor</strong>
                    </div>
                    <Prose text={state.streaming} />
                    {turn && (
                      <div className="typing turn-line">
                        <TurnLine turn={turn} />
                      </div>
                    )}
                  </div>
                </li>
              ) : thinking ? (
                <li className="msg conductor">
                  <Tile tone="accent" size="sm">
                    <RestMark size={15} />
                  </Tile>
                  <div className="typing" aria-label="The conductor is working">
                    <span />
                    <span />
                    <span />
                    {state.conductorTool && <em>{state.conductorTool.replace(/_/g, " ")}</em>}
                    {turn && <TurnLine turn={turn} />}
                  </div>
                </li>
              ) : null}
            </ol>
          )}
          {state.cards.map((card, index) => (
            <DecisionCard key={card.id} card={card} hotkeys={index === 0} />
          ))}
          <div ref={end} />
        </div>
      </div>

      {!composer ? (
        <div className="composer-wrap">
          <p className="card quiet composer-notice">{HEADLESS_NOTICE}</p>
        </div>
      ) : (
      <div className="composer-wrap">
        {(open || usage) && (
          <div className="suggest-anchor">
            {open ? (
              <Suggestions items={items} highlighted={hi} agent={flows.agent} onPick={choose} />
            ) : (
              <p className="suggest-usage card quiet">{usage}</p>
            )}
          </div>
        )}
        <form
          className="composer main"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            send(text);
          }}
        >
          <textarea
            ref={field}
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              grow(e.target);
            }}
            onKeyDown={onKeyDown}
            placeholder="Tell the conductor what you want done"
            aria-label="Message the conductor"
            role="combobox"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? LIST_ID : undefined}
            aria-activedescendant={open ? OPTION_ID(hi) : undefined}
            autoFocus
          />
          {state.conductor === "thinking" && (
            <button type="button" className="ghost" onClick={() => run(api("POST", "/chat/interrupt"))}>
              Interrupt
            </button>
          )}
          <button type="submit" className="send" disabled={!text.trim()} aria-label="Send">
            <Icon name="send" />
          </button>
        </form>
        <div className="composer-hint">
          {error ? <span className="error">{error}</span> : <span>Enter to send · Shift+Enter for a new line · / for commands{first ? " · number keys answer the decision above" : ""}</span>}
          <ModelPicker models={models} busy={state.conductor === "thinking" || state.conductor === "starting"} />
        </div>
      </div>
      )}
    </div>
  );
}

function Inspector({
  worker,
  tools,
  state,
  reading,
  onRead,
  onClose,
}: {
  worker: WorkerInfo;
  tools: State["tools"][string];
  state: State;
  reading: Reading | undefined;
  onRead: (file: { id: string } | null) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<InspectorTab>("details");
  const tab = reading ? "files" : chosen;
  const list = useFileLists([worker.id], state.filesSeq)[worker.id];
  const [output, setOutput] = useState("");
  const [text, setText] = useDraft(workerDraft(worker.id));
  const { error, busy, run } = useAction();
  const phase = phaseOf(worker);
  const name = workerName(worker, state.workers);
  const stopName = `${name.label ? `${name.label} ` : ""}on ${worker.taskId} (${worker.agent})`;
  // From the gateway state, not the phase: a worker stopped after reporting done reads as reported but takes no more messages.
  const open = worker.state !== "stopped" && worker.state !== "failed";

  // The transcript is fetched, not streamed: refresh it whenever the worker's state or turn changes.
  useEffect(() => {
    let current = true;
    api<{ recentOutput: string }>("GET", `/workers/${worker.id}`)
      .then((read) => current && setOutput(read.recentOutput))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [worker.id, worker.state, worker.turns, worker.lastReport?.at]);

  useEffect(() => {
    // Escape closes the open file first, and then the inspector.
    const onKey = (event: globalThis.KeyboardEvent) => event.key === "Escape" && (reading ? onRead(null) : onClose());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onRead, reading]);

  const usage = worker.usage;
  return (
    <aside className="inspector" aria-label={`Worker${name.label ? ` ${name.label}` : ""} on ${worker.taskId}`}>
      <header>
        <Tile tone={PHASE_TONE[phase]}>
          <Icon name="agent" size={22} />
        </Tile>
        <div>
          <div className="label">{worker.stopping ? "Stopping · writing its summary" : (stoppedPhrase(worker) ?? STATUS_LABEL[phase])}</div>
          <h2>{name.label ?? worker.taskId}</h2>
          {name.label && (
            <div className="quiet inspector-sub">
              {worker.taskId} · {name.agent}
            </div>
          )}
        </div>
        <button className="icon-button" onClick={onClose} aria-label="Close worker details">
          <Icon name="close" />
        </button>
      </header>

      <InspectorTabs
        tab={tab}
        onTab={(next) => {
          setChosen(next);
          if (next !== "files") onRead(null);
        }}
        counts={{ details: 0, files: list?.files.length ?? 0, plan: state.plans[worker.id]?.length ?? 0, reports: state.reports[worker.id]?.length ?? 0 }}
      />
      {tab !== "details" && (
        <WorkerPanels
          tab={tab}
          worker={worker}
          list={list}
          plan={state.plans[worker.id]}
          reports={state.reports[worker.id]}
          reading={reading}
          onRead={(file) => onRead(file)}
          workers={state.workers}
          onDetails={() => {
            setChosen("details");
            onRead(null);
          }}
        />
      )}
      <div className="inspector-body" hidden={tab !== "details"} role="tabpanel" id={tab === "details" ? "inspector-panel" : undefined} aria-labelledby="inspector-tab-details">
        {worker.error && <p className="error block">{worker.error}</p>}

        <dl className="card facts">
          {name.label && (
            <>
              <dt>Label</dt>
              <dd>{name.label}</dd>
            </>
          )}
          <dt>Agent</dt>
          <dd>
            {worker.agent}
            {worker.model ? ` · ${worker.model}` : ""}
          </dd>
          {worker.command && (
            <>
              <dt>Workflow</dt>
              <dd className="mono">{worker.command}</dd>
            </>
          )}
          <dt>Branch</dt>
          <dd className="mono">{worker.workspaceRemoved ? "removed, no changes" : (worker.branch ?? "main checkout")}</dd>
          {worker.mcp && worker.mcp.length > 0 && (
            <>
              <dt>MCP servers</dt>
              <dd>{worker.mcp.join(", ")}</dd>
            </>
          )}
          {worker.tags.length > 0 && (
            <>
              <dt>Tags</dt>
              <dd>{worker.tags.join(", ")}</dd>
            </>
          )}
          {stoppedWho(worker) && (
            <>
              <dt>Stopped by</dt>
              <dd>{stoppedWho(worker)}</dd>
            </>
          )}
          <dt>Turns</dt>
          <dd>{worker.turns}</dd>
          {usage?.contextSize ? (
            <>
              <dt>Context</dt>
              <dd>{Math.round(((usage.contextUsed ?? 0) / usage.contextSize) * 100)}% used</dd>
            </>
          ) : null}
          {usage?.cost && (
            <>
              <dt>Cost</dt>
              <dd>
                {usage.cost.amount} {usage.cost.currency}
              </dd>
            </>
          )}
        </dl>

        {worker.stuck && (
          <section>
            <h3 className="label">May be stuck</h3>
            <div className="card">
              <Prose text={worker.stuck.detail} />
            </div>
          </section>
        )}

        {worker.overlaps?.map((overlap) => (
          <section key={overlap.with}>
            <h3 className="label">Also changed by worker {overlap.with}</h3>
            <ul className="card steps">
              {overlap.files.map((file) => (
                <li key={file} data-status="failed">
                  <span className="mono">{file}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}

        {worker.reviewOf && (
          <section>
            <h3 className="label">Reviewer</h3>
            <div className="card">
              <Prose text={`This worker is reviewing the changes of worker ${worker.reviewOf}. It does not change files.`} />
            </div>
          </section>
        )}

        {worker.review && (
          <section>
            <h3 className="label">
              Review · {REVIEW_LABEL[worker.review.status]} · by {worker.review.agent} worker {worker.review.by}
            </h3>
            {worker.review.summary && (
              <div className="card">
                <Prose text={worker.review.summary} />
              </div>
            )}
          </section>
        )}

        {worker.verification && worker.verification.status !== "none" && (
          <section>
            <h3 className="label">Checks · run by Tacet on this branch</h3>
            <ul className="card steps">
              {worker.verification.status === "running" && (
                <li data-status="in_progress">
                  <span>Running the project's checks</span>
                  <span className="step-status">running</span>
                </li>
              )}
              {worker.verification.checks.map((check) => (
                <li key={check.name} data-status={check.passed ? "completed" : "failed"}>
                  <span>
                    {check.name} <span className="quiet mono">{check.command}</span>
                  </span>
                  <span className="step-status">{check.passed ? `passed · ${check.seconds}s` : check.timedOut ? "timed out" : `failed · exit ${check.exitCode}`}</span>
                </li>
              ))}
              {worker.verification.status === "skipped" && (
                <li>
                  <span>Not checked: {worker.verification.note}</span>
                </li>
              )}
            </ul>
            {worker.verification.changedChecks && worker.verification.changedChecks.length > 0 && (
              // Information, not a failure: the checks may pass while running less than they did. Script text is shown as typed.
              <div className="card checks-changed" role="note">
                <strong>This worker changed what {worker.verification.changedChecks.length === 1 ? "a check runs" : "some checks run"}</strong>
                <ul>
                  {worker.verification.changedChecks.map((c) => (
                    <li key={c.name}>
                      <span className="mono">{changedCheckPhrase(c)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {worker.verification.checks
              .filter((check) => !check.passed)
              .map((check) => (
                <pre key={check.name} className="card output">
                  {check.output}
                </pre>
              ))}
          </section>
        )}

        {worker.lastReport && (
          <section>
            <h3 className="label">Latest report · {worker.lastReport.status}</h3>
            <div className="card">
              <Prose text={worker.lastReport.summary} />
            </div>
          </section>
        )}

        {tools.length > 0 && (
          <section>
            <h3 className="label">Recent steps</h3>
            <RecentSteps steps={tools} />
          </section>
        )}

        {output && (
          <section>
            <h3 className="label">Recent output</h3>
            <pre className="card output">{output}</pre>
          </section>
        )}
      </div>

      {open && !reading && (
        <footer>
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              if (!text.trim()) return;
              run(api("POST", `/workers/${worker.id}/messages`, { text: text.trim() }));
              setText("");
            }}
          >
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message this worker directly" aria-label="Message this worker directly" />
            <button type="submit" disabled={!text.trim()}>
              Send
            </button>
          </form>
          <div className="inspector-actions">
            {error ? (
              <span className="error">{error}</span>
            ) : (
              <span className="quiet">{worker.stopping ? "It is summarising where it got to." : "Stopping asks it for a summary first."}</span>
            )}
            {worker.stopping ? (
              <ConfirmButton label="Stop now" ask="Stop now?" name={stopName} busy={busy} onConfirm={() => run(api("POST", `/workers/${worker.id}/stop`, { now: true }))} />
            ) : (
              <ConfirmButton label="Stop worker" ask="Stop?" name={stopName} busy={busy} onConfirm={() => run(api("POST", `/workers/${worker.id}/stop`, {}))} />
            )}
          </div>
        </footer>
      )}
    </aside>
  );
}

function Rules({ rules, settings }: { rules: Rule[]; settings: Settings }) {
  /** The rule being edited in place, if any. */
  const [editing, setEditing] = useState<string | null>(null);
  const { error, busy, run } = useAction();

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>Standing rules</h1>
        <p>Say it once. Tacet writes each matching rule into every worker's brief, so it never depends on the conductor remembering.</p>
      </header>

      <h2 className="label">Active · {rules.length}</h2>
      {rules.length === 0 ? (
        <div className="card empty">No rules yet. Tell the conductor "from now on…", or write one below.</div>
      ) : (
        <ul className="rows">
          {rules.map((rule) =>
            editing === rule.id ? (
              // Saved rules come back as a `rule.changed` event, which the list is rebuilt from: nothing to refresh here.
              <li key={rule.id} className="card">
                <RuleForm settings={settings} rule={rule} onDone={() => setEditing(null)} />
              </li>
            ) : (
              <li key={rule.id} className="card row">
                <Tile tone={rule.kind === "routing" ? "green" : "accent"}>
                  <Icon name={rule.kind === "routing" ? "agent" : "rules"} size={22} />
                </Tile>
                <div className="row-main">
                  <div className="label">{ruleLabel(rule)}</div>
                  {rule.title && <strong>{rule.title}</strong>}
                  {rule.title ? <div>{rule.text}</div> : <strong>{rule.text}</strong>}
                  {rule.doc && <small className="rule-doc">Full text in {rule.doc}</small>}
                </div>
                {canRemoveRule(rule) && (
                  <div className="row-actions">
                    <button type="button" className="ghost" aria-label={`Edit rule: ${rule.text}`} onClick={() => setEditing(rule.id)}>
                      Edit
                    </button>
                    <ConfirmButton label="Remove" ask="Really remove?" name={`rule: ${rule.text}`} busy={busy} onConfirm={() => run(api("DELETE", `/rules/${rule.id}`))} />
                  </div>
                )}
              </li>
            ),
          )}
        </ul>
      )}
      {error && <p className="error">{error}</p>}

      <h2 className="label">Write a rule</h2>
      <RuleForm settings={settings} card />
    </div>
  );
}

/** The fields of a rule. Adding clears them on success; with a `rule` it edits that one, saved with PUT. */
function RuleForm({ settings, rule, card = false, onDone }: { settings: Settings; rule?: Rule; /** Drawn as its own card; inside a list item the item is the card. */ card?: boolean; onDone?: () => void }) {
  const initial = ruleFormValues(rule);
  const [text, setText] = useState(initial.text);
  const [title, setTitle] = useState(initial.title);
  const [doc, setDoc] = useState(initial.doc);
  const [roles, setRoles] = useState<RuleRole[]>(initial.roles);
  const [tags, setTags] = useState(initial.tags);
  const [phases, setPhases] = useState(initial.phases);
  const [agents, setAgents] = useState(initial.agents);
  const [paths, setPaths] = useState(initial.paths);
  const [commands, setCommands] = useState(initial.commands);
  const [agent, setAgent] = useState(initial.agent);
  const [model, setModel] = useState(initial.model);
  const { error, busy, run } = useAction();
  const routing = Boolean(agent || model);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const when = whenFromForm({ roles, tags, phases, agents, paths, commands });
    const body = { text, title, doc, when, kind: routing ? "routing" : "instruction", agent, model };
    run(
      (rule ? api("PUT", `/rules/${rule.id}`, body) : api("POST", "/rules", body)).then(() => {
        if (!rule) {
          const empty = emptyRuleForm();
          setText(empty.text);
          setTitle(empty.title);
          setDoc(empty.doc);
          setRoles(empty.roles);
          setTags(empty.tags);
          setPhases(empty.phases);
          setAgents(empty.agents);
          setPaths(empty.paths);
          setCommands(empty.commands);
          setAgent(empty.agent);
          setModel(empty.model);
        }
        onDone?.();
      }),
    );
  };

  const form = (
    <>
      <label className="wide">
        <span>Rule</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Only use Angular Material for UI" rows={4} maxLength={4000} required autoFocus={Boolean(rule)} />
      </label>
      <label className="wide">
        <span>Title (optional)</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="UI style" maxLength={80} />
      </label>
      <label className="wide">
        <span>Read this file as the rule's full text (optional)</span>
        <input value={doc} onChange={(e) => setDoc(e.target.value)} placeholder="docs/ui-style.md" />
        <small>A path inside the project.</small>
      </label>
      <fieldset className="wide rule-roles">
        <legend>Applies to</legend>
        {(
          [
            ["worker", "Workers"],
            ["reviewer", "Reviewers"],
            ["conductor", "The conductor"],
          ] as const
        ).map(([role, name]) => (
          <label key={role} className="check">
            <input type="checkbox" checked={roles.includes(role)} onChange={(e) => setRoles(e.target.checked ? [...roles, role] : roles.filter((r) => r !== role))} />
            <span>{name}</span>
          </label>
        ))}
        <small>Leave all three clear for workers and reviewers. Leave the lists below empty to apply everywhere.</small>
      </fieldset>
      <label>
        <span>Tags</span>
        <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="frontend, ui" />
      </label>
      <label>
        <span>Phases</span>
        <input value={phases} onChange={(e) => setPhases(e.target.value)} placeholder="analysis" />
      </label>
      <label>
        <span>Agents</span>
        <input value={agents} onChange={(e) => setAgents(e.target.value)} placeholder="kiro" />
      </label>
      <label>
        <span>Files (globs)</span>
        <input value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="gui/**" />
      </label>
      <label>
        <span>Workflow commands</span>
        <input value={commands} onChange={(e) => setCommands(e.target.value)} placeholder="/review" />
      </label>
      <label>
        <span>Route to agent</span>
        <select value={agent} onChange={(e) => setAgent(e.target.value)}>
          <option value="">Don't route</option>
          {settings.profiles.map((profile) => (
            <option key={profile.name} value={profile.name}>
              {profile.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Route to model</span>
        <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Optional model id" />
      </label>
      <div className="wide form-end">
        {error && <span className="error">{error}</span>}
        {rule && (
          <button type="button" className="ghost" onClick={onDone}>
            Cancel
          </button>
        )}
        <button type="submit" disabled={busy || !text.trim()}>
          {rule ? "Save rule" : "Add rule"}
        </button>
      </div>
    </>
  );
  // An edit sits inside the list's own card; a new rule is its own.
  return (
    <form className={card ? "card rule-form" : "rule-form"} onSubmit={submit} aria-label={rule ? `Edit rule: ${rule.text}` : "Write a rule"}>
      {form}
    </form>
  );
}

function SettingsView({
  settings,
  appearance,
  themes,
  mode,
  onAppearance,
  onExplicitMotion,
  onPreviewAccent,
  onPreviewPalette,
}: {
  settings: Settings;
  appearance: AppearanceState | null;
  themes: ThemeEntry[];
  mode: "dark" | "light";
  onAppearance: (change: Partial<Appearance>) => Promise<AppearanceState>;
  onExplicitMotion: () => void;
  onPreviewAccent: (accent: string | null) => void;
  onPreviewPalette: (palette: ResolvedPalette | null) => void;
}) {
  const [permission, setPermission] = useState(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  const budget = settings.budget;
  const facts: Array<[string, string]> = [
    ["Conductor", settings.conductorProfile ?? "none"],
    ["Workers", settings.defaultWorkerProfile ?? "Ask me each time"],
    ["Trust", settings.trustMode],
    ["Always ask me about", settings.alwaysHuman.map((c) => c.replace(/_/g, " ")).join(", ")],
    ["Worker limit", `${settings.maxWorkers} at once`],
    [
      "Notifications",
      settings.notify
        ? `Sent when a card has waited ${settings.notify.afterSeconds} seconds${settings.notify.includeBody ? ", with the card's text" : ", title only"}`
        : "Off. Set notify.url in the config, or TACET_NOTIFY_URL.",
    ],
    [
      "Review before merge",
      settings.review === "required"
        ? "Required: nothing is merged without an approving review"
        : settings.review === "off"
          ? "Off"
          : "When the conductor judges the work needs it",
    ],
    [
      "Stuck workers",
      [
        settings.watch.repeatLimit > 0 ? `interrupted after ${settings.watch.repeatLimit} identical tool calls` : "",
        settings.watch.silentMinutes > 0 ? `asked about after ${settings.watch.silentMinutes} min of silence` : "",
        settings.watch.maxTurnMinutes > 0 ? `or a ${settings.watch.maxTurnMinutes} min turn` : "",
      ]
        .filter(Boolean)
        .join(", ") || "Not watched",
    ],
    ["Checks before done", settings.checks.length ? settings.checks.map((c) => c.command).join(" · ") : "None configured: a worker's done is not verified"],
    [
      "Turn budget",
      `${budget.maxTurnsPerDay ? `${settings.turnsToday} of ${budget.maxTurnsPerDay} used today` : `${settings.turnsToday} used today, no daily limit`}${budget.maxTurnsPerTask ? ` · ${budget.maxTurnsPerTask} per task` : ""}`,
    ],
  ];

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>Settings</h1>
        <p>
          Project settings are set when Tacet starts, in <code>.tacet/config.json</code> or by flags.
        </p>
      </header>

      <ModelsGroup />

      {appearance && <AppearanceSection state={appearance} themes={themes} mode={mode} onChange={onAppearance} onExplicitMotion={onExplicitMotion} onPreviewAccent={onPreviewAccent} onPreviewPalette={onPreviewPalette} />}

      <h2 className="label">This browser</h2>
      <div className="rows">
        <div className="card row">
          <Tile tone="green">
            <Icon name="bell" size={22} />
          </Tile>
          <div className="row-main">
            <strong>Notify me about decisions</strong>
            <p>
              {permission === "denied"
                ? "Blocked for this site in your browser settings."
                : permission === "unsupported"
                  ? "This browser does not support notifications."
                  : "A desktop notification when something needs you and this tab is in the background."}
            </p>
          </div>
          <button
            className="switch"
            role="switch"
            aria-checked={permission === "granted"}
            aria-label="Notify me about decisions"
            disabled={permission !== "default"}
            onClick={() => void Notification.requestPermission().then(setPermission)}
          />
        </div>
      </div>

      <h2 className="label">Project</h2>
      <div className="rows">
        <div className="card row">
          <Tile tone="neutral">
            <Icon name="folder" size={22} />
          </Tile>
          <div className="row-main">
            <strong>{settings.projectRoot.split(/[\\/]/).filter(Boolean).pop()}</strong>
            <p className="mono">{settings.projectRoot}</p>
          </div>
        </div>
        <dl className="card facts wide-facts">
          {facts.map(([name, value]) => (
            <FactRow key={name} name={name} value={value} />
          ))}
        </dl>
      </div>

      <h2 className="label">Agents</h2>
      <ul className="rows">
        {settings.profiles.map((profile) => (
          <li key={profile.name} className="card row" data-off={!profile.available}>
            <Tile tone={profile.available ? "green" : "neutral"}>
              <Icon name="agent" size={22} />
            </Tile>
            <div className="row-main">
              <strong>{profile.name}</strong>
              <p>{profile.tags.join(", ") || "no tags"}</p>
            </div>
            <span className="state">{profile.available ? "Ready" : "Not set up"}</span>
          </li>
        ))}
      </ul>
      <p className="quiet">
        Run <code>tacet doctor</code> to see what each one needs.
      </p>
    </div>
  );
}

const FactRow = ({ name, value }: { name: string; value: string }) => (
  <>
    <dt>{name}</dt>
    <dd>{value}</dd>
  </>
);

function ModelsGroup() {
  return (
    <>
      <h2 className="label">Models</h2>
      <p className="quiet">
        The conductor's model is chosen under the message box on the Conversation screen. Workers have no model setting here. Each one runs on whatever your agent and your workflows are already set up to use, unless you name a model for a piece of work ("write the doc with fable, then review it with sonnet") or a routing rule on the Rules screen names one.
      </p>
    </>
  );
}
