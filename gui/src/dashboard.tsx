/**
 * The Dashboard: the project's pulse, what needs you, what each worker is doing now, the latest artifacts, every task
 * with its outcome, and how work turned out by agent and model. The four lists come from `useDashboardData`; workers, cards, plans and tools from the event stream.
 */
import { useContext, useEffect, useState, type ReactNode } from "react";
import type { ArtifactEntry, AttentionItem, AttentionKind, ConductorState, DashboardMetrics, FileKind, OutcomeRow, PullRequest, Review, TaskOutcome, TaskSummary, WorkerInfo } from "../../src/core/types.ts";
import { askText, contextShare, doingNow, formatMoney, groupWorkers, isPlainDetail, OPEN_OUTCOMES, OUTCOME_LABEL, turnLabel } from "./dashboard.ts";
import { nameLine, nameSpoken, workerName } from "./worker-name.ts";
import type { DashboardData } from "./dashboard-data.ts";
import { externalLink, fileName, whenLabel } from "./files.ts";
import { outcomeCells, taskMeasureLine } from "./outcomes.ts";
import { landButton, landRowKey, outcomeTitle, visibleLandProblem, type LandRequest } from "./land.ts";
import { MotionContext } from "./scene.tsx";
import { DecisionCard, EmptyHint, Icon, phaseOf, Prose, StatusDot, StopWorker, stoppedPhrase, Tile, useAction, type IconName, type Tone } from "./parts.tsx";
import { api, type State } from "./store.ts";

type Place = "conversation" | "schedules" | "settings";
type OnView = (view: Place, schedule?: string) => void;

export function Dashboard({
  state,
  data,
  showArchived,
  onShowArchived,
  onOpenWorker,
  onOpenFile,
  onView,
  lastKnown,
}: {
  state: State;
  data: DashboardData;
  showArchived: boolean;
  onShowArchived: (on: boolean) => void;
  onOpenWorker: (workerId: string) => void;
  onOpenFile: (workerId: string, fileId: string) => void;
  onView: OnView;
  /** The gateway is not running: what is shown for workers is the last it said. */
  lastKnown: boolean;
}) {
  const { motion } = useContext(MotionContext);
  /** The card a person was just sent to, shown for a moment. View state only: which card is open is the gateway's. */
  const [spotlight, setSpotlight] = useState<string>();
  useEffect(() => {
    if (!spotlight) return;
    // The card may never be listed (answered meanwhile): stop looking for it.
    const timer = setTimeout(() => setSpotlight(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [spotlight]);
  return (
    <div className="page dash" data-motion={motion}>
      <header className="page-head">
        <h1>Dashboard</h1>
        <Pulse conductor={state.conductor} metrics={data.metrics} />
        {data.error && <p className="error">Part of the dashboard could not be read: {data.error}</p>}
      </header>
      <div className="dash-split">
        <NeedsYou items={data.attention} problem={data.failed.attention} state={state} onOpenWorker={onOpenWorker} onView={onView} spotlight={spotlight} onSpotlightDone={() => setSpotlight(undefined)} smooth={motion !== "off"} />
        <WorkersNow state={state} onOpenWorker={onOpenWorker} onView={onView} lastKnown={lastKnown} />
      </div>
      <Artifacts artifacts={data.artifacts} onOpenFile={onOpenFile} onView={onView} />
      <Tasks tasks={data.tasks} state={state} showArchived={showArchived} onShowArchived={onShowArchived} lastKnown={lastKnown} onShowCard={setSpotlight} />
      <Outcomes rows={data.outcomes} problem={data.outcomesProblem} />
    </div>
  );
}

function Tag({ tone, title, children }: { tone: Tone; title?: string; children: ReactNode }) {
  return (
    <span className="dash-tag" data-tone={tone} title={title}>
      {children}
    </span>
  );
}

/** A section's heading, with whatever controls sit beside it. */
function Head({ id, title, children }: { id: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="dash-head">
      <h2 className="label" id={id}>
        {title}
      </h2>
      {children}
    </div>
  );
}

const CONDUCTOR: Record<ConductorState, string> = { off: "Off", starting: "Starting", idle: "Ready", thinking: "Thinking", failed: "Stopped" };

function Pulse({ conductor, metrics: m }: { conductor: ConductorState; metrics?: DashboardMetrics }) {
  const stats: Array<[string, ReactNode]> = [
    ["Conductor", <><StatusDot phase={conductor} /> {CONDUCTOR[conductor]}</>],
    ["Workers", m ? `${m.workersOpen} open · ${m.workersWaiting} waiting on you · ${m.workersStuck} stuck` : "–"],
    ["Turns today", m ? turnLabel(m.turnsToday, m.maxTurnsPerDay) : "–"],
    ["Cost today · workers", m ? formatMoney(m.costToday) : "–"],
    ["Open pull requests", m ? m.prsOpen : "–"],
  ];
  return (
    <dl className="card pulse" aria-label="Pulse">
      {stats.map(([name, value]) => (
        <div key={name}>
          <dt className="label">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

type Derived = Exclude<AttentionKind, "card">;

/** Cards are answered in place; this is how every other kind of item is shown. */
const ITEM: Record<Derived, { icon: IconName; tone: Tone }> = {
  stuck: { icon: "bell", tone: "amber" },
  failed: { icon: "close", tone: "red" },
  checks: { icon: "check", tone: "red" },
  review: { icon: "question", tone: "amber" },
  overlap: { icon: "copy", tone: "amber" },
  pr_checks: { icon: "link", tone: "red" },
  pr_ready: { icon: "link", tone: "green" },
  schedule_run: { icon: "clock", tone: "amber" },
  mcp: { icon: "shield", tone: "amber" },
  budget: { icon: "gauge", tone: "amber" },
  quiet: { icon: "clock", tone: "amber" },
  checks_changed: { icon: "shield", tone: "amber" },
};

/** Always shown: nothing here can be hidden, so nothing can be missed. */
function NeedsYou({ items, problem, state, onOpenWorker, onView, spotlight, onSpotlightDone, smooth }: { items?: AttentionItem[]; problem?: string; state: State; onOpenWorker: (workerId: string) => void; onView: OnView; spotlight?: string; onSpotlightDone: () => void; smooth: boolean }) {
  // Brings a card to the person: into view, focus on it, and a mark that fades. It runs again when the list changes, in case the card is not listed yet.
  useEffect(() => {
    if (!spotlight) return;
    const element = document.getElementById(`dash-card-${spotlight}`);
    if (!element) return;
    element.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
    element.focus({ preventScroll: true });
    const timer = setTimeout(onSpotlightDone, 2200);
    return () => clearTimeout(timer);
  }, [spotlight, items]);
  return (
    <section className="dash-section" aria-labelledby="dash-needs">
      <Head id="dash-needs" title={<>Needs you {items && <span className="count">{items.length}</span>}</>} />
      {!items ? (
        // Never read: say so, rather than look as if it were still reading. It is read again on the next event or minute.
        problem ? <p className="error">What needs you could not be read: {problem}</p> : <p className="quiet">Reading what needs you…</p>
      ) : items.length === 0 ? (
        <div className="card empty">Nothing needs you.</div>
      ) : (
        <div className="needs">
          {items.map((item) => {
            if (item.kind !== "card") return <NeedsItem key={item.id} item={item} workers={state.workers} onOpenWorker={onOpenWorker} onView={onView} />;
            const card = state.cards.find((c) => c.id === item.cardId);
            // The card's event can arrive a moment after the list: its title, until it does.
            return card ? (
              <div key={item.id} id={`dash-card-${card.id}`} className="needs-card" tabIndex={-1} data-spot={spotlight === card.id ? "" : undefined}>
                <DecisionCard card={card} />
              </div>
            ) : (
              <div key={item.id} className="card needs-item">
                <Tile tone="amber" size="sm">
                  <Icon name="question" size={16} />
                </Tile>
                <strong className="needs-main">{item.title}</strong>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function NeedsItem({ item, workers, onOpenWorker, onView }: { item: AttentionItem; workers: Record<string, WorkerInfo>; onOpenWorker: (workerId: string) => void; onView: OnView }) {
  const { error, busy, run } = useAction();
  const kind = item.kind as Derived;
  const { workerId, otherWorkerId, taskId } = item;
  /** A button that goes somewhere, and one that asks the gateway for something and shows its error here. */
  const go = (label: string, onClick: () => void) => <button className="ghost" onClick={onClick}>{label}</button>;
  const act = (label: string, work: () => Promise<unknown>) => <button className="ghost" disabled={busy} onClick={() => run(work())}>{label}</button>;
  const open = (id: string | undefined, label = "Open") => id && go(label, () => onOpenWorker(id));
  const ask = act("Ask the conductor", () => api("POST", "/chat/messages", { text: askText(item) }).then(() => onView("conversation")));
  const link = item.url ? externalLink(item.url) : undefined;
  const pr = link?.type === "external" && <a className="button ghost" href={link.url} target="_blank" rel="noreferrer">Open PR</a>;
  const latest = Object.values(workers)
    .filter((w) => w.taskId === taskId)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  const actions: Record<Derived, ReactNode> = {
    // The same two-step Stop as the sidebar and the worker cards: a stuck worker may only be slow, so it is never one slip.
    stuck: <>{open(workerId)}{workerId && workers[workerId] && <StopWorker worker={workers[workerId]} label={workerName(workers[workerId], workers).label} />}</>,
    failed: <>{open(workerId)}{ask}</>,
    checks: open(workerId),
    checks_changed: open(workerId),
    review: open(workerId),
    overlap: <>{open(workerId)}{open(otherWorkerId, "Open other")}</>,
    pr_checks: pr,
    pr_ready: pr,
    schedule_run: go("Open run", () => onView("schedules", item.schedule)),
    mcp: go("Open settings", () => onView("settings")),
    budget: go("Open settings", () => onView("settings")),
    quiet: <>{open(latest?.id, "Open latest worker")}{ask}{taskId && act("Archive", () => api("POST", `/tasks/${encodeURIComponent(taskId)}/archive`))}</>,
  };
  return (
    <div className="card needs-item">
      <Tile tone={ITEM[kind].tone} size="sm">
        <Icon name={ITEM[kind].icon} size={16} />
      </Tile>
      <div className="needs-main">
        <div className="needs-title">
          <strong>{item.title}</strong>
          <span className="quiet">{whenLabel(item.at)}</span>
        </div>
        {/* Script text is shown as typed: the Markdown renderer would eat its asterisks, underscores and backticks. */}
        {item.detail && (isPlainDetail(item.kind) ? <p className="needs-script">{item.detail}</p> : <Prose text={item.detail} />)}
        <div className="dash-actions">
          {actions[kind]}
          {act("Dismiss", () => api("POST", `/attention/${encodeURIComponent(item.id)}/dismiss`))}
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}

const isOpen = (w: WorkerInfo) => w.state !== "stopped" && w.state !== "failed";

function WorkersNow({ state, onOpenWorker, onView, lastKnown }: { state: State; onOpenWorker: (workerId: string) => void; onView: OnView; lastKnown: boolean }) {
  const [by, setBy] = useState<"task" | "phase">("task");
  const all = Object.values(state.workers);
  // By task: the open workers. By phase: every worker, newest first in each lane, as the Board had them.
  const groups = groupWorkers(by === "task" ? all.filter(isOpen) : [...all].reverse(), by).filter((group) => group.workers.length);
  return (
    <section className="dash-section" aria-labelledby="dash-workers">
      <Head id="dash-workers" title="Workers now">
        {lastKnown && <span className="quiet">Last known: the gateway is not running</span>}
        <div className="segmented" role="group" aria-label="Group workers by">
          <button aria-pressed={by === "task"} onClick={() => setBy("task")}>
            Task
          </button>
          <button aria-pressed={by === "phase"} onClick={() => setBy("phase")}>
            Phase
          </button>
        </div>
      </Head>
      {groups.length === 0 &&
        (all.length ? (
          <div className="card empty">No worker is open.</div>
        ) : (
          <EmptyHint action="Go to the conversation" onAction={() => onView("conversation")}>
            No work has been started. Tell the conductor what you want done; the workers it starts show up here.
          </EmptyHint>
        ))}
      {groups.map((group) => (
        <section key={group.key} className="lane">
          <h3 className="label">
            {group.label} <span>{group.workers.length}</span>
          </h3>
          {group.workers.map((worker) => (
            <WorkerRow key={worker.id} worker={worker} workers={state.workers} state={state} showTask={by === "phase"} onOpen={() => onOpenWorker(worker.id)} />
          ))}
        </section>
      ))}
    </section>
  );
}

const CHECKS: Partial<Record<string, [string, Tone]>> = { running: ["checking", "accent"], passed: ["checks pass", "green"], failed: ["checks failing", "red"] };
const REVIEW: Record<Review["status"], [string, Tone]> = {
  running: ["in review", "accent"],
  approved: ["review approved", "green"],
  changes_requested: ["changes asked for", "amber"],
  unclear: ["review unclear", "amber"],
};
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function WorkerRow({ worker, workers, state, showTask, onOpen }: { worker: WorkerInfo; workers: Record<string, WorkerInfo>; state: State; showTask: boolean; onOpen: () => void }) {
  const phase = phaseOf(worker);
  const name = workerName(worker, workers);
  const since = worker.state === "running" ? state.turnStarts[worker.id] : undefined;
  const checks = worker.verification && CHECKS[worker.verification.status];
  const review = worker.review && REVIEW[worker.review.status];
  const files = state.fileCounts[worker.id];
  const share = contextShare(worker.usage);
  const model = worker.model ? ` · ${worker.model}` : "";
  const facts = [
    worker.stuck && <Tag key="stuck" tone="amber">stuck?</Tag>,
    checks && <Tag key="checks" tone={checks[1]}>{checks[0]}</Tag>,
    review && <Tag key="review" tone={review[1]}>{review[0]}</Tag>,
    files && files.total > 0 && <span key="files">{plural(files.total, "file") + (files.artifacts ? ` · ${plural(files.artifacts, "artifact")}` : "")}</span>,
    share !== undefined && (
      <span key="context" className="dash-context" title={`Context ${share}% used`}>
        <span className="dash-bar" data-high={share >= 80 ? "true" : undefined}>
          <span style={{ width: `${Math.min(100, share)}%` }} />
        </span>
        context {share}%
      </span>
    ),
  ].filter(Boolean);
  const stopped = stoppedPhrase(worker);
  const stoppable = isOpen(worker) && !worker.stopping;
  return (
    // The stop control is beside the card, not inside it: a button cannot hold a button.
    <div className="work-item" data-stoppable={stoppable ? "" : undefined}>
      <button className="card work" data-phase={phase} onClick={onOpen} title={stopped} aria-label={stopped ? `${nameSpoken(name)} on ${worker.taskId}, ${stopped.toLowerCase()}` : undefined}>
        <span className="work-head">
          <StatusDot phase={phase} />
          <strong title={nameLine(name)}>{showTask ? worker.taskId : (name.label ?? worker.agent)}</strong>
          <span className="work-meta">{showTask ? nameLine(name) + model : [name.label && worker.agent, worker.model].filter(Boolean).join(" · ")}</span>
          {since && <Elapsed since={since} />}
        </span>
        <span className="work-doing">{doingNow(worker, state.plans[worker.id], state.tools[worker.id])}</span>
        {facts.length > 0 && <span className="work-meta dash-facts">{facts}</span>}
      </button>
      <StopWorker worker={worker} label={name.label} />
    </div>
  );
}

/** Time in the current turn, read again every 15 seconds while it is shown. */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (Number.isNaN(minutes)) return null;
  return (
    <span className="work-meta dash-elapsed" title="Time in this turn">
      {minutes < 1 ? "under 1m" : minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`}
    </span>
  );
}

const KIND_ICON: Record<FileKind, IconName> = { document: "file", diagram: "board", image: "spark", code: "rules", data: "rules", media: "file", other: "file" };

function Artifacts({ artifacts, onOpenFile, onView }: { artifacts?: ArtifactEntry[]; onOpenFile: (workerId: string, fileId: string) => void; onView: OnView }) {
  return (
    <section className="dash-section" aria-labelledby="dash-artifacts">
      <Head id="dash-artifacts" title="Artifacts" />
      {!artifacts ? (
        <p className="quiet">Reading the artifacts…</p>
      ) : artifacts.length === 0 ? (
        <EmptyHint action="Go to the conversation" onAction={() => onView("conversation")}>
          No worker has handed over an artifact yet. Ask the conductor for something to read or look at, such as a plan, a diagram or a mockup.
        </EmptyHint>
      ) : (
        <div className="card dash-artifacts">
          {artifacts.slice(0, 12).map(({ workerId, taskId, file }) => (
            <button key={`${workerId}:${file.id}`} className="file-row" onClick={() => onOpenFile(workerId, file.id)}>
              <span className="file-icon">
                <Icon name={KIND_ICON[file.kind]} size={16} />
              </span>
              <span className="dash-artifact">
                <strong>{file.artifact?.title ?? fileName(file.path)}</strong>
                <span className="quiet">
                  {taskId} · {whenLabel(file.updatedAt)}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

const OUTCOME_TONE: Record<TaskOutcome, Tone> = { archived: "neutral", active: "accent", waiting: "amber", landed: "green", unlanded: "neutral", quiet: "amber", ended: "neutral" };
const PR_CHECKS: Record<PullRequest["checks"], string> = { none: "", pending: " · checks running", passed: " · checks pass", failed: " · checks failing" };
const RANGES: Array<[number, string]> = [
  [7, "7 days"],
  [30, "30 days"],
  [Infinity, "All time"],
];
const DAY_MS = 86_400_000;

/** What each agent and model got done, as counts. It sits below the task list, apart from it, because it is about workers, not tasks. */
function Outcomes({ rows, problem }: { rows?: OutcomeRow[]; problem?: string }) {
  return (
    <section className="dash-section" aria-labelledby="dash-outcomes">
      <Head id="dash-outcomes" title="How work turned out" />
      {!rows ? (
        <p className={problem ? "error" : "quiet"}>{problem ? `This could not be read: ${problem}` : "Reading how work turned out…"}</p>
      ) : rows.length === 0 ? (
        <div className="card empty">No worker has finished yet.</div>
      ) : (
        <div className="card dash-outcomes">
          <table>
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Model</th>
                <th scope="col">Workers</th>
                <th scope="col">Checks passed first time</th>
                <th scope="col">Sent back</th>
                <th scope="col">Approved first time</th>
                <th scope="col">Median peak context (tokens)</th>
                <th scope="col">Cost</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const cells = outcomeCells(row);
                return (
                  <tr key={`${row.agent}\u0000${row.model ?? ""}`}>
                    <th scope="row">{cells.agent}</th>
                    <td>{cells.model}</td>
                    <td>{cells.workers}</td>
                    <td>{cells.passedFirst}</td>
                    <td>{cells.sentBack}</td>
                    <td>{cells.approvedFirst}</td>
                    <td>{cells.peak}</td>
                    <td>{cells.cost}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="quiet">Agents get different work, so these rows are not like for like. Rows marked (few) rest on fewer than five workers.</p>
    </section>
  );
}

function Tasks({ tasks, state, showArchived, onShowArchived, lastKnown, onShowCard }: { tasks?: TaskSummary[]; state: State; showArchived: boolean; onShowArchived: (on: boolean) => void; lastKnown: boolean; onShowCard: (cardId: string) => void }) {
  const [filter, setFilter] = useState<"open" | "all">("open");
  const [days, setDays] = useState(30);
  const from = Date.now() - days * DAY_MS;
  const shown = (tasks ?? []).filter((t) => (filter === "all" || OPEN_OUTCOMES.includes(t.outcome)) && (days === Infinity || Date.parse(t.lastActivity) >= from));
  return (
    <section className="dash-section" aria-labelledby="dash-tasks">
      <Head id="dash-tasks" title="Tasks and older work">
        <div className="dash-tools">
          <div className="segmented" role="group" aria-label="Which tasks">
            <button aria-pressed={filter === "open"} onClick={() => setFilter("open")}>
              Open
            </button>
            <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              All
            </button>
          </div>
          <div className="segmented" role="group" aria-label="Last active within">
            {RANGES.map(([value, label]) => (
              <button key={label} aria-pressed={days === value} onClick={() => setDays(value)}>
                {label}
              </button>
            ))}
          </div>
          <label className="dash-switch">
            {/* Archived tasks are never open, so showing them shows all. */}
            <button
              className="switch"
              role="switch"
              aria-checked={showArchived}
              onClick={() => {
                onShowArchived(!showArchived);
                if (!showArchived) setFilter("all");
              }}
            />
            Show archived
          </label>
        </div>
      </Head>
      {!tasks ? (
        <p className="quiet">Reading the tasks…</p>
      ) : shown.length === 0 ? (
        <div className="card empty">{tasks.length ? "No task matches." : "No work has been started."}</div>
      ) : (
        <ul className="card dash-tasks">
          {shown.map((task) => (
            <TaskRow key={task.task} task={task} state={state} lastKnown={lastKnown} onShowCard={onShowCard} />
          ))}
        </ul>
      )}
    </section>
  );
}

function TaskRow({ task: t, state, lastKnown, onShowCard }: { task: TaskSummary; state: State; lastKnown: boolean; onShowCard: (cardId: string) => void }) {
  const { error, busy, run } = useAction();
  const [request, setRequest] = useState<LandRequest>({ phase: "idle" });
  const [problem, setProblem] = useState<{ text: string; key: string }>();
  const land = landButton(t, request, state.landSeen[t.task], lastKnown);
  const refused = visibleLandProblem(problem, landRowKey(t));
  const askToLand = () => {
    const since = state.lastSeq;
    setProblem(undefined);
    setRequest({ phase: "sending" });
    api<{ pending_card?: string; checking?: boolean }>("POST", `/tasks/${encodeURIComponent(t.task)}/land`).then(
      (result) => {
        // A card was raised, or one was already open: take the person to it. Otherwise the checks are running and the card follows.
        if (result.pending_card) {
          setRequest({ phase: "idle" });
          onShowCard(result.pending_card);
        } else setRequest({ phase: "checking", sinceSeq: since });
      },
      (failure: Error) => {
        setRequest({ phase: "idle" });
        setProblem({ text: failure.message, key: landRowKey(t) });
      },
    );
  };
  const counts = (["open", "done", "failed", "stopped"] as const).filter((k) => t.workers[k]).map((k) => `${t.workers[k]} ${k}`);
  const about = [t.goal, t.phase, t.nextStep && `next: ${t.nextStep}`].filter(Boolean).join(" · ");
  const link = t.pr && externalLink(t.pr.url);
  const measureLine = taskMeasureLine(t.measure);
  return (
    <li className="dash-task">
      <div className="dash-task-main">
        <span className="dash-task-name">
          <strong>{t.task}</strong>
          <Tag tone={OUTCOME_TONE[t.outcome]} title={outcomeTitle(t)}>{OUTCOME_LABEL[t.outcome]}</Tag>
        </span>
        {about && <p>{about}</p>}
        {measureLine && <p className="quiet">{measureLine}</p>}
        {error && <p className="error">{error}</p>}
        {refused && <p className="quiet land-note" role="status">{refused}</p>}
      </div>
      <span className="dash-task-facts">
        <span>{counts.length ? counts.join(" · ") : "no workers"}</span>
        {t.pr && (
          <span>
            {link?.type === "external" ? <a href={link.url} target="_blank" rel="noreferrer">PR #{t.pr.number}</a> : `PR #${t.pr.number}`}
            {` · ${t.pr.state}${PR_CHECKS[t.pr.checks]}`}
          </span>
        )}
      </span>
      <span className="quiet dash-task-when">{whenLabel(t.lastActivity)}</span>
      {land.show && (
        <button className="ghost land-button" disabled={land.disabled} aria-label={land.name} onClick={askToLand}>
          {land.label}
        </button>
      )}
      <button className="ghost" disabled={busy} onClick={() => run(api("POST", `/tasks/${encodeURIComponent(t.task)}/${t.archived ? "unarchive" : "archive"}`))}>
        {t.archived ? "Unarchive" : "Archive"}
      </button>
    </li>
  );
}
