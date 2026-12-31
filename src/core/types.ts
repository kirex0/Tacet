/** A named way to start an agent session: which agent, how to launch it, what it is good at. */
export interface AgentProfile {
  name: string;
  /** Agent family, e.g. "claude-code", "kiro", "mock". */
  agent: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /** Names of secrets passed to the agent as environment variables. */
  secrets?: string[];
  /** Shown by `tacet doctor` when the command is not installed. */
  installHint?: string;
  /** A workflow command, such as "/sdlc", that every worker on this profile is started with. */
  entry?: string;
  /** Capability tags used for routing, e.g. "frontend", "backend". */
  tags?: string[];
  /**
   * Globs, relative to the project, of files this agent loads by itself when a session starts. A rule whose file
   * matches one, and is in the worker's folder, is named in the brief as already loaded. Unset: nothing is treated as loaded.
   */
  loads?: string[];
  /** One line on what this agent is, shown to the conductor when it chooses an agent. */
  description?: string;
  /** At most this many workers open on this profile at once. Unset: only the global limit applies. */
  maxWorkers?: number;
  /**
   * The agent's own session mode Tacet selects when a session opens, so that its permission requests reach Tacet
   * (an agent in an auto-approving mode of its own never sends one). A string applies to every trust mode; an object is
   * looked up by Tacet's trust mode, and a missing key leaves the agent's mode alone. Unset: leave it alone.
   */
  sessionMode?: string | Partial<Record<"ask" | "standard" | "trust", string>>;
}

/**
 * starting: process and session are being set up
 * running:  a turn is in progress
 * idle:     the last turn ended; the session is open and can take another message
 * failed:   the session ended with an error
 * stopped:  the session was closed on request
 */
export type WorkerState = "starting" | "running" | "idle" | "failed" | "stopped";

/** What one check command did when the gateway ran it. */
export interface CheckResult {
  name: string;
  command: string;
  passed: boolean;
  exitCode: number | null;
  seconds: number;
  /** The end of its output. */
  output: string;
  timedOut?: boolean;
}

/**
 * What the conductor says "done" means for one worker, checked by the gateway and never by running anything.
 * - file: this path exists in the worker's working directory.
 * - changed: at least one file the worker changed matches the glob.
 * - only: every file the worker changed matches at least one of the globs.
 */
export type AcceptCondition = { file: string } | { changed: string } | { only: string[] };

/** What the gateway found for one condition. */
export interface AcceptResult {
  /** The condition in words, such as "file docs/plan.md exists". */
  condition: string;
  passed: boolean;
  /** Why it failed. */
  detail?: string;
}

/**
 * The gateway's own finding on a worker's branch, as opposed to the worker's account of it.
 * - passed / failed: the project's checks were run.
 * - skipped: there was nothing to check, for the reason in `note`.
 * - none: the project has no checks configured.
 */
export interface Verification {
  status: "running" | "passed" | "failed" | "skipped" | "none";
  checks: CheckResult[];
  /** One result per acceptance condition the worker was started with. Absent when it had none. */
  acceptance?: AcceptResult[];
  note?: string;
  /**
   * Project checks whose package.json script differs between the worker's base and its worktree. Information only:
   * it never fails a verification. Omitted when nothing changed.
   */
  changedChecks?: Array<{ name: string; script: string; from?: string; to?: string }>;
  at: string;
}

export interface WorkerReport {
  /** "stopped" is the report made when a worker is stopped part-way: where it got to and what it left. */
  status: "done" | "progress" | "blocked" | "stopped";
  summary: string;
  /** False when the worker ended its turn without calling `report` and its last message was used instead. */
  structured: boolean;
  at: string;
  /** What the gateway found when it checked the work this report describes. */
  verification?: Verification;
}

/** Characters, not tokens. */
export interface BriefSizes { fixed: number; rules: number; notes: number; task: number }
export type ChecksOutcome = "passed_first" | "passed_after_fix" | "failed" | "not_checked";
export type ReviewOutcome = "approved" | "changes_requested" | "unclear";
export interface WorkerMeasure {
  brief?: BriefSizes;
  peakContext?: number;
  calls?: { rule_read?: number; note?: number; recall?: number };
  /** The first report this worker made as done, and nothing after it. */
  checks?: ChecksOutcome;
  sentBack?: { checks?: number; accept?: number; rule?: number };
  reviews?: { rounds: number; first: ReviewOutcome; last: ReviewOutcome };
  failure?: "login" | "limit" | "crash";
  handedOff?: boolean;
}

/** The kinds of work an agent's record is kept by. A fixed list, so "ui" and "frontend" cannot become two records. */
export const WORK_KINDS = ["frontend", "backend", "tests", "docs", "bugfix", "refactor"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/**
 * How an agent came to be chosen in auto mode: it leads on this kind of work, it is given another try, the conductor picked it,
 * or there is not enough to go on yet.
 */
export type ChoiceWhy = "lead" | "retry" | "pick" | "learning";

export interface WorkerInfo {
  id: string;
  taskId: string;
  profile: string;
  agent: string;
  cwd: string;
  /** Branch of the worker's own git worktree, when it has one. */
  branch?: string;
  /** The commit the worker's branch was created from, when it has a branch of its own. */
  baseCommit?: string;
  /** False when the worker shares the main checkout because no worktree could be made. */
  isolated: boolean;
  /** True once a stopped worker's worktree was removed because it held no changes. */
  workspaceRemoved?: boolean;
  state: WorkerState;
  sessionId?: string;
  turns: number;
  startedAt: string;
  endedAt?: string;
  stopReason?: string;
  error?: string;
  lastReport?: WorkerReport;
  tags: string[];
  /** What kind of work this is, as the conductor saw it. Its result counts towards the agent's record for that kind. */
  kind?: WorkKind;
  /** Set only when Tacet or the conductor chose the agent in auto mode; `text` is the sentence people are shown. */
  choice?: { why: ChoiceWhy; text: string };
  phase?: string;
  model?: string;
  /** The MCP servers this worker was given, sorted. Fixed when it starts; a resume re-resolves them. Omitted when none. */
  mcp?: string[];
  /** Tools the human allowed this worker to call without a card each time ("Allow this tool for this worker"). */
  mcpGrants?: Array<{ server: string; tool: string }>;
  /** The schedule run whose turn started this worker. Its reports and questions belong to that run. */
  scheduleRun?: string;
  /** Set while the worker is waiting for an answer to a question it asked. */
  waitingOn?: string;
  /** The workflow command this worker was started on, when it runs one of the agent's own workflows. */
  command?: string;
  /** True while a worker that was stopped part-way is writing its summary. */
  stopping?: boolean;
  /** Who stopped this worker: the human (from the GUI or a stuck card), the conductor (worker_stop), or Tacet itself. Set for every stop. */
  stoppedBy?: "human" | "conductor" | "tacet";
  /** The gateway's latest check of this worker's branch. */
  verification?: Verification;
  /** What "done" means for this worker, as the conductor stated it when starting it. */
  accept?: AcceptCondition[];
  /** How this worker's work turned out: brief size, context peak, send-backs, checks, reviews. */
  measure?: WorkerMeasure;
  /** Ids of the rules this worker has read in full with rule_read. */
  rulesRead?: string[];
  /** Ids of the rules its brief pointed it at for some files, which its agent does not load by itself. Only these can send it back. */
  rulesPointed?: string[];
  /** True once it was sent back for changing files a rule covers without reading that rule. It happens once. */
  ruleSentBack?: boolean;
  /**
   * Set while its "done" report is held to be checked or to be looked at for the standing rules, and cleared once that
   * report is delivered or the worker is sent back. A gateway that stops during the hold runs the report through again on
   * restart. `checks` is whether the project's checks and the worker's conditions are part of the hold.
   */
  reportHeld?: { checks: boolean };
  /** How many times failing checks have been sent back to this worker to fix. */
  fixRounds?: number;
  /** What the conductor asked this worker to do, shortened. A reviewer is told this. */
  brief?: string;
  /** A few words for what this worker is for, at most 40 characters. Given by the conductor or derived; absent on older workers. */
  label?: string;
  /** The latest independent review of this worker's changes. Cleared when the worker changes them again. */
  review?: Review;
  /** Set on a reviewer: the worker whose changes it is reviewing. */
  reviewOf?: string;
  /** Files this worker has changed that another worker has changed too, before either was merged. */
  overlaps?: Array<{ with: string; files: string[] }>;
  /** Its changes are in the task's integration branch as of its last turn. */
  merged?: boolean;
  /** Set while the gateway thinks this worker is no longer getting anywhere. */
  stuck?: Stuck;
  /** What the agent last reported about its own consumption, when it reports any. */
  usage?: WorkerUsage;
  /** The worker this one's work was handed to, when it stopped and another agent took it over. */
  handedTo?: string;
  /** The worker whose work this one took over. It may share that worker's worktree and branch. */
  continues?: string;
}

export interface WorkerUsage {
  /** Tokens currently in the agent's context window, and the window's size. */
  contextUsed?: number;
  contextSize?: number;
  /** Cumulative cost of the session, in the agent's own currency or credits. */
  cost?: { amount: number; currency: string };
}

/** An agent's progress, reduced to the shapes every front end needs. */
export type WorkerUpdate =
  | { kind: "text"; text: string }
  | { kind: "thought"; text: string }
  | {
      kind: "tool";
      toolCallId: string;
      title?: string;
      toolKind?: string;
      status?: string;
      /** The call's arguments, shortened. */
      input?: string;
      /** Files the agent says this call touches, as it gave them. */
      paths?: string[];
      /** True when the call carried a diff, so it wrote to those files whatever its kind says. */
      wrote?: boolean;
      /** For a shell call: the command line and the agent's description of it, as its input gave them. */
      command?: string;
      /** True when the command line was longer than the update carries, so `command` is only its start. */
      commandTruncated?: boolean;
      description?: string;
      /** For a finished shell call: the tail of its output, and its exit code when the agent says it. */
      output?: string;
      exitCode?: number;
    }
  | { kind: "plan"; entries: Array<{ content: string; status?: string }> }
  | { kind: "usage"; usage: WorkerUsage }
  | { kind: "other"; name: string };

/** How a file is shown: a display class, not a MIME type. */
export type FileKind = "document" | "diagram" | "image" | "code" | "data" | "media" | "other";

/** One file a worker created, changed, deleted or declared. */
export interface WorkerFile {
  /** Stable for this worker and path: a short hash of the normalised path. */
  id: string;
  /** Relative to the worker's cwd, with forward slashes; the absolute path when outside it. */
  path: string;
  outside: boolean;
  change: "created" | "modified" | "deleted";
  kind: FileKind;
  /** How Tacet learned of it. More than one may apply. */
  sources: Array<"tool" | "git" | "scan" | "declared">;
  /** Set when a worker or the conductor declared it with the artifact tool. */
  artifact?: { title: string; description?: string };
  /** True for a row that stands for a whole folder too large to list. */
  folder?: boolean;
  size: number | null;
  binary: boolean;
  added: number | null;
  removed: number | null;
  updatedAt: string;
  /** Whether its content can still be read: the live file, a kept copy, or a branch. */
  available: boolean;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  /** allow_once | allow_always | reject_once | reject_always */
  kind: string;
}

export interface PermissionRequest {
  toolCallId: string;
  title?: string;
  toolKind?: string;
  options: PermissionOption[];
}

export type PermissionDecision =
  | { outcome: "selected"; optionId: string; reason: string }
  | { outcome: "cancelled"; reason: string };

/**
 * A standing instruction from the human.
 * Scope is "all", "tag:<name>", "agent:<name>" or "phase:<name>".
 * An instruction rule is written into matching workers' briefs.
 * A routing rule chooses the agent profile and/or model for matching workers.
 */
export interface Rule {
  id: string;
  text: string;
  /** Short name, up to 80 characters. */
  title?: string;
  /** A file in the project, as a relative path, read as the rule's full text. */
  doc?: string;
  /** When the rule applies. */
  when: RuleWhen;
  /** What an older release reads: derived by the store from `when`, never set by a caller. */
  scope: string;
  /** instruction: an order added to briefs. routing: picks the agent or model. lesson: a fact about the project a worker found out. */
  kind: "instruction" | "routing" | "lesson";
  agent?: string;
  model?: string;
  createdAt: string;
  /** Set on rules the deployer fixed. */
  source?: "company";
}

export type RuleRole = "worker" | "reviewer" | "conductor";

/** When a rule applies: every given field must fit, and any entry of a field is enough. Absent fields do not narrow it. */
export interface RuleWhen {
  /** Absent means worker and reviewer. */
  roles?: RuleRole[];
  tags?: string[];
  phases?: string[];
  agents?: string[];
  /** Globs matched against the files a worker changed. */
  paths?: string[];
  /** Workflow commands, without the leading slash. */
  commands?: string[];
}

/** What a caller gives to add or change a rule: a `when`, or an old scope string, or neither (every worker and reviewer). */
export type RuleInput = Omit<Rule, "id" | "createdAt" | "when" | "scope"> & { when?: RuleWhen; scope?: string };

export interface CardOption {
  id: string;
  label: string;
  /** A line about the option, such as an agent's record on this kind of work. */
  detail?: string;
  /** The one option whose record is clearly best. */
  lead?: true;
}

/** One model an agent offers: the id it is selected by, and what the agent calls it. */
export interface ModelChoice {
  /** What is sent to the agent to select it. Often an alias: Claude Code's newest Opus is just "opus". */
  id: string;
  /** The agent's own name for it, such as "Opus 5.5". This is what tells the human which model it really is. */
  name?: string;
  description?: string;
  /** The heading the agent lists it under, for agents that group models by provider. */
  group?: string;
}

/** A prompt the conductor is sent on a timer. */
/** Which models Tacet runs, and the names the human can use for them. A null model means the agent's own default. */
export interface ModelSettings {
  conductor: { profile: string | null; model: string | null };
  /** A null profile means "ask": the agent is chosen per task. */
  /** Workers have no model of Tacet's own: the agent's configuration decides unless a request or a routing rule names one. */
  worker: { profile: string | null };
  reviewModel: string | null;
  aliases: Record<string, string>;
}

export interface ScheduleInfo {
  name: string;
  prompt: string;
  /** In words: "every 2 hours", "at 09:00 on mon, tue". */
  when: string;
  /** When the timer last fired it. A run started with "run now" does not move this. */
  lastRun?: string;
  paused: boolean;
  /** When the timer will next fire it. Absent while paused. A time already past means it is due now. */
  nextDue?: string;
  /** How the newest run, started by the timer or by hand, stands. */
  lastRunStatus?: ScheduleRun["status"];
  /** How many runs are kept for it. */
  runs: number;
}

/** One time a schedule fired, and everything that came of it. */
export interface ScheduleRun {
  id: string;
  schedule: string;
  trigger: "timer" | "manual";
  startedAt: string;
  endedAt?: string;
  status: "running" | "needs_you" | "done" | "failed";
  /** What the conductor was sent. */
  prompt: string;
  /** What the conductor said, one entry per turn it spent on this run, each at most 4000 characters. */
  replies: string[];
  workers: Array<{ id: string; taskId: string; agent: string; model?: string; state: string; report?: { status: string; summary: string } }>;
  error?: string;
}

/** A pull request Tacet opened for a task and is watching. */
export interface PullRequest {
  task: string;
  number: number;
  url: string;
  branch: string;
  title: string;
  state: "open" | "merged" | "closed";
  /** Where its checks stand, as last read. */
  checks: "none" | "pending" | "passed" | "failed";
  openedAt: string;
}

/** An independent agent's verdict on a worker's finished changes. */
export interface Review {
  status: "running" | "approved" | "changes_requested" | "unclear";
  /** The reviewing worker. */
  by: string;
  agent: string;
  at: string;
  summary?: string;
}

/** Why the gateway thinks a running worker is no longer getting anywhere. */
export interface Stuck {
  reason: "repeating" | "silent" | "long_turn";
  detail: string;
  since: string;
}

/** A question or approval put to the human. Cards never block the chat. */
export interface Card {
  id: string;
  kind: "question" | "rule" | "permission" | "agent_choice" | "conductor" | "conductor_limit" | "budget" | "workflow" | "stuck" | "pull_request" | "merge_review" | "land" | "schedule" | "mcp_server" | "mcp_call" | "setup";
  title: string;
  body: string;
  options: CardOption[];
  /** The human may answer in their own words instead of picking an option. */
  allowText: boolean;
  recommendation?: string;
  /** The id of the option to focus first, when one is the safe choice. A front end may ignore it; it never answers for the human. */
  defaultOption?: string;
  workerId?: string;
  taskId?: string;
  /** The schedule run this card was raised for, so the run can say it is waiting on the human. */
  scheduleRun?: string;
  status: "open" | "answered" | "expired";
  answer?: { optionId?: string; text?: string };
  createdAt: string;
}

/** A structured block the conductor attached to a reply. Data only: front ends render every field as text. */
export type ChatBlock = { id: string } & (
  | { type: "workers"; task: string; title: string }
  | { type: "changes"; title: string; branch: string; files: Array<{ path: string; added: number | null; removed: number | null }>; truncated: boolean; /** Set when these are one worker's changes, so a row can open the file. */ workerId?: string }
  | { type: "artifact"; workerId: string; fileId: string; title: string; path: string; kind: FileKind }
  | { type: "mockup"; workerId: string; title: string; device: "desktop" | "tablet" | "phone" }
  | { type: "plan"; title: string; items: Array<{ text: string; status: "done" | "doing" | "todo" }> }
  | { type: "link"; title: string; url: string; source?: string; state?: string }
  | { type: "table"; title?: string; columns: string[]; rows: string[][] }
);

/**
 * ready: connected, tools known. starting: being connected. unavailable: not usable, for the reason given.
 * needs_approval: declared in the project and not yet allowed by the human. disabled: switched off in its entry.
 */
export type McpStatus = "ready" | "starting" | "unavailable" | "needs_approval" | "disabled";

/** One MCP server as the conductor, the GUI and the CLI see it. Never carries expanded environment values. */
export interface McpServerInfo {
  name: string;
  description: string;
  runs: "gateway" | "agent";
  /** Where it was declared: the deployer's settings, the project or the user file. The company's wins over both, and the project over the user file. */
  source: "company" | "project" | "user";
  status: McpStatus;
  reason?: string;
  attach?: "always" | { tags: string[] };
  roles: Array<"conductor" | "worker">;
  toolCount: number;
  /** Variables the person must supply themselves, never a shared value. */
  personalSecrets?: string[];
}

export type ConductorState = "off" | "starting" | "idle" | "thinking" | "failed";

export type GatewayEventBody =
  | { type: "worker.started"; worker: WorkerInfo }
  | { type: "worker.update"; workerId: string; update: WorkerUpdate }
  | { type: "worker.permission"; workerId: string; request: PermissionRequest; decision: PermissionDecision }
  | { type: "worker.log"; workerId: string; line: string }
  | { type: "worker.report"; workerId: string; report: WorkerReport }
  | { type: "worker.checks"; workerId: string; verification: Verification }
  /** A worker's file list changed. A signal only: the list is read from the API. */
  | { type: "worker.files"; workerId: string; total: number; artifacts: number }
  | { type: "worker.stuck"; workerId: string; stuck?: Stuck }
  | { type: "worker.review"; workerId: string; review?: Review }
  | { type: "pr.changed"; pr: PullRequest; note: string }
  | { type: "schedule.changed"; schedules: ScheduleInfo[]; actor?: Actor }
  | { type: "schedule.ran"; name: string; run: string }
  | { type: "schedule.run"; run: ScheduleRun; actor?: Actor }
  | { type: "models.changed"; models: ModelSettings; actor?: Actor }
  | { type: "mcp.status"; server: string; status: McpStatus; reason?: string }
  /** One MCP tool call that reached a decision. Never carries arguments or results. */
  | { type: "mcp.call"; caller: string; server: string; tool: string; decision: "allowed" | "carded" | "denied"; ms: number; isError: boolean }
  | { type: "notify.sent"; cardId: string; sent: boolean; error?: string }
  | { type: "worker.overlap"; workerId: string; overlaps: Array<{ with: string; files: string[] }>; fresh: string[] }
  | { type: "worker.turn_started"; worker: WorkerInfo }
  | { type: "worker.turn_ended"; worker: WorkerInfo }
  | { type: "worker.ended"; worker: WorkerInfo }
  | { type: "worker.recovered"; worker: WorkerInfo; how: "resumed" | "restarted" }
  | { type: "gateway.restarted"; workers: number; openCards: number }
  | { type: "chat.message"; from: "human" | "conductor"; text: string; actor?: Actor }
  | { type: "chat.delta"; text: string }
  | { type: "chat.block"; block: ChatBlock }
  /** The human started a new conversation. The conductor remembers nothing before this point. */
  | { type: "chat.cleared"; actor?: Actor }
  /** Tacet replaced a long, idle conductor session with a fresh one. The chat is not cleared; the human sees no break. */
  | { type: "conductor.rollover"; turns: number; reason: "turns" | "context" }
  | { type: "conductor.tool"; title: string; status?: string }
  | { type: "conductor.state"; state: ConductorState; error?: string }
  | { type: "card.raised"; card: Card }
  | { type: "card.resolved"; card: Card; actor?: Actor }
  | { type: "rule.changed"; rules: Rule[]; actor?: Actor }
  | { type: "question.asked"; workerId: string; questionId: string; text: string; category: string; route: "card" | "conductor" }
  | { type: "question.answered"; workerId: string; questionId: string; by: "human" | "conductor"; answer: string; actor?: Actor }
  /** A person sent a worker a message directly, through the API. */
  | { type: "worker.message"; workerId: string; text: string; actor?: Actor }
  /** A person asked for a worker to be stopped, through the API. */
  | { type: "worker.stop_requested"; workerId: string; now: boolean; actor?: Actor }
  | { type: "conductor.interrupt_requested"; actor?: Actor }
  /** Someone signed in: a pass was issued for them, or the redirect sign-in completed. */
  | { type: "session.started"; method: "pass" | "login"; actor: Actor }
  /** A person archived a task, or brought it back. */
  | { type: "task.archived"; task: string; archived: boolean; actor?: Actor }
  /** A task's integration branch was merged into the branch checked out in the project folder, after the human agreed on a card. */
  | { type: "task.landed"; task: string; branch: string; sha: string }
  /** Landing was agreed but did not happen: a conflict, a hook, a file in the way, or the folder changed since the card was raised. Nothing was changed unless `restored` is false. */
  | { type: "task.land_failed"; task: string; branch?: string; reason: string; files: string[]; restored: boolean }
  /** A person dismissed an item from the Needs you list. Cards are answered, not dismissed. */
  | { type: "attention.dismissed"; id: string; actor?: Actor };

export type TaskOutcome = "archived" | "active" | "waiting" | "landed" | "unlanded" | "quiet" | "ended";
/** Whether a task's work reached the main checkout's HEAD. nothing: there is no work to land. */
export type Landing = "landed" | "unlanded" | "nothing";
export type AttentionKind = "card" | "stuck" | "failed" | "checks" | "review" | "overlap" | "pr_checks" | "pr_ready" | "schedule_run" | "mcp" | "budget" | "quiet" | "checks_changed";
export interface AttentionItem {
  /** Stable for the state that raised it: the same problem again later gets a new id. */
  id: string;
  kind: AttentionKind;
  title: string;
  detail?: string;
  at: string;
  /** False for cards: they are answered, never dismissed. */
  dismissable: boolean;
  workerId?: string; otherWorkerId?: string; taskId?: string; cardId?: string;
  url?: string; runId?: string; schedule?: string; server?: string;
}
export interface Money { amount: number; currency: string }
/** A file a worker declared as an artifact, with the worker and task it came from. */
export interface ArtifactEntry { workerId: string; taskId: string; agent: string; file: WorkerFile }
export interface DashboardMetrics {
  workersOpen: number; workersWaiting: number; workersStuck: number;
  cardsOpen: number; turnsToday: number; maxTurnsPerDay?: number;
  /** Workers only; one entry per currency; empty when nothing was reported. */
  costToday: Money[];
  prsOpen: number; tasksQuiet: number;
}
export interface TaskSummary {
  task: string;
  goal?: string;
  phase?: string;
  nextStep?: string;
  workers: { open: number; done: number; failed: number; stopped: number };
  /** Newest first. */
  workerIds: string[];
  pr?: Pick<PullRequest, "number" | "url" | "state" | "checks">;
  landing: Landing;
  /** True when the task's work is not in the human's branch, it has an integration branch, and the folder is on a branch. */
  canLand: boolean;
  /** The branch the work would be merged into. Present when canLand is. */
  landBranch?: string;
  outcome: TaskOutcome;
  archived: boolean;
  lastActivity: string;
  /** Measured across the task's workers. Absent when none of them has a measure. */
  measure?: TaskMeasure;
}

/** The task's workers together: brief characters, the largest context peak, and the times they were sent back. */
export interface TaskMeasure { briefChars: number; peakContext?: number; sentBack: number }

/** One agent and model: how its ended workers turned out. Counts, not percentages. */
export interface OutcomeRow {
  agent: string;
  /** Absent: the agent's own default. */
  model?: string;
  /** Ended workers that are not reviewers. */
  workers: number;
  /** Of those, how many had checks or conditions run. */
  checked: number;
  passedFirst: number;
  /** Sent back at least once, for any reason. */
  sentBack: number;
  reviewed: number;
  approvedFirst: number;
  failed: number;
  medianPeakContext?: number;
  /** One entry per currency; empty when nothing was reported. */
  cost: Money[];
  small: boolean;
}

/** A worker that has neither failed nor been stopped. */
export const isOpen = (info: Pick<WorkerInfo, "state">): boolean => info.state !== "failed" && info.state !== "stopped";

/** The person behind a change that came through the API. Never set for the conductor, a worker, a timer or recovery. */
export interface Actor {
  userId: string;
  name?: string;
}

/** Every event carries a sequence number so a client can resume from the last one it saw. */
export type GatewayEvent = GatewayEventBody & { seq: number; at: string };
