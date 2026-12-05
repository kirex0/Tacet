/** The dashboard's data behind one object, over a narrow view of the gateway so it can be tested with a fake. */
import type { SnapshotTask } from "../conductor/snapshot.js";
import type {
  Actor, ArtifactEntry, AttentionItem, Card, DashboardMetrics, GatewayEventBody, Landing, McpServerInfo, OutcomeRow, PullRequest,
  ScheduleRun, TaskSummary, WorkerFile, WorkerInfo, WorkerUsage,
} from "../core/types.js";
import type { StorageProvider } from "../providers/storage.js";
import { attentionItems } from "./attention.js";
import { LandingChecker, type LandingWorker } from "./landed.js";
import { outcomeRows } from "./outcomes.js";
import { QUIET_DAYS, summariseTasks } from "./tasks.js";
import { DashboardStore } from "./store.js";
import { UsageLedger, type UsageSample } from "./usage.js";

export interface DashboardSource {
  projectRoot: string;
  storage: StorageProvider;
  workers(): WorkerInfo[];
  openCards(): Card[];
  pullRequests(): Array<PullRequest & { headSha?: string }>;
  ledger(): SnapshotTask[];
  scheduleRuns(): ScheduleRun[];
  mcpServers(): McpServerInfo[];
  turns(): { today: number; maxPerDay?: number };
  files(workerId: string): { files: WorkerFile[]; truncated: boolean };
  emit(body: GatewayEventBody): void;
}

const DEFAULT_ARTIFACTS = 50;
const MAX_ARTIFACTS = 200;
/** One refresh of the page reads tasks, what needs you and metrics at once; they share one landing round. */
const LANDING_TTL_MS = 2_000;
const today = () => new Date().toISOString().slice(0, 10);

/** A landing round, and what it was run for: the same workers in the same states give the same answer. */
interface Round { key: string; result: Promise<Map<string, Landing>>; done?: number }
type TaskOptions = { since?: string; archived?: boolean; quietDays?: number };

export class DashboardService {
  private readonly store: DashboardStore;
  private readonly usage: UsageLedger;
  private readonly landing: LandingChecker;
  private round?: Round;
  /** The latest landing round's git work, settled or not. */
  private running?: Promise<void>;
  /** Usage reported before the ledger was read: held, so that reading it neither drops nor repeats them. */
  private held?: UsageSample[] = [];

  constructor(private readonly source: DashboardSource, landing?: LandingChecker) {
    this.store = new DashboardStore(source.storage);
    this.usage = new UsageLedger(source.storage);
    this.landing = landing ?? new LandingChecker(source.projectRoot);
  }

  async load(): Promise<void> {
    await this.store.load();
    const agents = new Map(this.source.workers().map((w) => [w.id, w.agent]));
    await this.usage.load((id) => agents.get(id));
    const held = this.held ?? [];
    this.held = undefined;
    for (const sample of held) this.usage.note(sample);
  }

  noteUsage(worker: WorkerInfo, usage: WorkerUsage, at: string): void {
    if (!usage.cost) return;
    const sample = { workerId: worker.id, agent: worker.agent, cost: usage.cost, at };
    if (this.held) this.held.push(sample);
    else this.usage.note(sample);
  }

  /**
   * The landing of every task. A round that is running, or finished less than LANDING_TTL_MS ago, for the same workers
   * in the same states, is shared rather than run again. `anyAge` takes the latest round however old, for a count
   * that can wait for the next refresh.
   */
  private landings(workers: WorkerInfo[], anyAge = false): Promise<Map<string, Landing>> {
    const key = JSON.stringify(workers.map((w) => [w.taskId, w.id, w.state, w.branch, w.baseCommit, w.isolated, w.workspaceRemoved, w.merged, w.endedAt]));
    const last = this.round;
    const fresh = last && last.key === key && (last.done === undefined || Date.now() - last.done < LANDING_TTL_MS);
    if (last && (fresh || anyAge)) return last.result;
    const byTask = new Map<string, LandingWorker[]>();
    for (const w of workers) {
      const list = byTask.get(w.taskId);
      if (list) list.push(w);
      else byTask.set(w.taskId, [w]);
    }
    const round: Round = { key, result: this.landing.checkAll(byTask) };
    const done = () => void (round.done = Date.now());
    this.round = round;
    // Kept apart from `round`, which `refreshLanding` forgets while its git may still be running.
    this.running = round.result.then(done, done);
    return round.result;
  }

  /** Forget the last landing round, so the next read looks at git again: used when the main checkout has just changed. */
  refreshLanding(): void {
    this.round = undefined;
  }

  /**
   * Resolves once no landing round is running. A round runs git in the project folder and may have been started by a
   * read that did not wait for it, so shutting down waits here: otherwise a git process can outlive the gateway and
   * still hold the folder (on Windows it then cannot be removed).
   */
  async idle(): Promise<void> {
    await this.running;
  }

  async tasks(options: TaskOptions = {}): Promise<TaskSummary[]> {
    const workers = this.source.workers();
    return this.summaries(workers, await this.landings(workers), options);
  }

  private summaries(workers: WorkerInfo[], landing: ReadonlyMap<string, Landing>, options: TaskOptions = {}): TaskSummary[] {
    const all = summariseTasks({
      workers,
      ledger: this.source.ledger(),
      pullRequests: this.source.pullRequests(),
      openCards: this.source.openCards(),
      archived: this.store.archived(),
      landing,
      land: this.landing.landTargets,
    }, Date.now(), options.quietDays ?? QUIET_DAYS);
    return all.filter((t) => (options.archived || !t.archived) && (!options.since || t.lastActivity >= options.since));
  }

  async attention(): Promise<AttentionItem[]> {
    return attentionItems({
      workers: this.source.workers(),
      openCards: this.source.openCards(),
      pullRequests: this.source.pullRequests(),
      runs: this.source.scheduleRuns(),
      mcp: this.source.mcpServers(),
      turns: { ...this.source.turns(), date: today() },
      tasks: await this.tasks({ archived: true }),
      dismissed: this.store.dismissed(),
    });
  }

  artifacts(options: { limit?: number; before?: string } = {}): ArtifactEntry[] {
    const limit = Math.min(options.limit ?? DEFAULT_ARTIFACTS, MAX_ARTIFACTS);
    const out: ArtifactEntry[] = [];
    for (const w of this.source.workers()) {
      for (const file of this.source.files(w.id).files) {
        if (file.artifact) out.push({ workerId: w.id, taskId: w.taskId, agent: w.agent, file });
      }
    }
    const { before } = options;
    return out
      .filter((a) => before === undefined || updatedAt(a) < before)
      .sort((a, b) => (updatedAt(a) < updatedAt(b) ? 1 : updatedAt(a) > updatedAt(b) ? -1 : 0))
      .slice(0, Math.max(0, limit));
  }

  outcomes(): OutcomeRow[] {
    return outcomeRows(this.source.workers());
  }

  async metrics(): Promise<DashboardMetrics> {
    const workers = this.source.workers();
    const open = workers.filter((w) => w.state !== "stopped" && w.state !== "failed");
    const turns = this.source.turns();
    // Metrics are read again on every cost report; the quiet count takes the latest round rather than running one.
    const tasks = this.summaries(workers, await this.landings(workers, true));
    return {
      workersOpen: open.length,
      workersWaiting: open.filter((w) => w.waitingOn).length,
      workersStuck: open.filter((w) => w.stuck).length,
      cardsOpen: this.source.openCards().length,
      turnsToday: turns.today,
      ...(turns.maxPerDay !== undefined ? { maxTurnsPerDay: turns.maxPerDay } : {}),
      costToday: this.usage.day(today()),
      prsOpen: this.source.pullRequests().filter((p) => p.state === "open").length,
      tasksQuiet: tasks.filter((t) => t.outcome === "quiet").length,
    };
  }

  async setArchived(task: string, archived: boolean, actor?: Actor): Promise<boolean> {
    if (!(await this.tasks({ archived: true })).some((t) => t.task === task)) return false;
    await this.store.setArchived(task, archived, actor);
    this.source.emit({ type: "task.archived", task, archived, ...(actor ? { actor } : {}) });
    return true;
  }

  async dismiss(id: string, actor?: Actor): Promise<"dismissed" | "unknown" | "card"> {
    if (id.startsWith("card:")) return "card";
    if (!(await this.attention()).some((item) => item.id === id)) return "unknown";
    await this.store.dismiss(id, actor);
    this.source.emit({ type: "attention.dismissed", id, ...(actor ? { actor } : {}) });
    return "dismissed";
  }
}

const updatedAt = (a: ArtifactEntry): string => a.file.updatedAt;
