/** The dashboard's data behind one object, over a narrow view of the gateway so it can be tested with a fake. */
import type { SnapshotTask } from "../conductor/snapshot.js";
import type {
  Actor, ArtifactEntry, AttentionItem, Card, DashboardMetrics, GatewayEventBody, McpServerInfo, PullRequest,
  ScheduleRun, TaskSummary, WorkerFile, WorkerInfo, WorkerUsage,
} from "../core/types.js";
import type { StorageProvider } from "../providers/storage.js";
import { attentionItems } from "./attention.js";
import { LandingChecker, type LandingWorker } from "./landed.js";
import { QUIET_DAYS, summariseTasks } from "./tasks.js";
import { DashboardStore } from "./store.js";
import { UsageLedger } from "./usage.js";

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
const today = () => new Date().toISOString().slice(0, 10);

export class DashboardService {
  private readonly store: DashboardStore;
  private readonly usage: UsageLedger;
  private readonly landing: LandingChecker;

  constructor(private readonly source: DashboardSource, landing?: LandingChecker) {
    this.store = new DashboardStore(source.storage);
    this.usage = new UsageLedger(source.storage);
    this.landing = landing ?? new LandingChecker(source.projectRoot);
  }

  async load(): Promise<void> {
    await this.store.load();
    const agents = new Map(this.source.workers().map((w) => [w.id, w.agent]));
    await this.usage.load((id) => agents.get(id));
  }

  noteUsage(worker: WorkerInfo, usage: WorkerUsage, at: string): void {
    if (!usage.cost) return;
    this.usage.note({ workerId: worker.id, agent: worker.agent, cost: usage.cost, at });
  }

  async tasks(options: { since?: string; archived?: boolean; quietDays?: number } = {}): Promise<TaskSummary[]> {
    const workers = this.source.workers();
    const byTask = new Map<string, LandingWorker[]>();
    for (const w of workers) {
      const list = byTask.get(w.taskId);
      if (list) list.push(w);
      else byTask.set(w.taskId, [w]);
    }
    const landing = await this.landing.checkAll(byTask);
    const all = summariseTasks({
      workers,
      ledger: this.source.ledger(),
      pullRequests: this.source.pullRequests(),
      openCards: this.source.openCards(),
      archived: this.store.archived(),
      landing,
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

  async metrics(): Promise<DashboardMetrics> {
    const open = this.source.workers().filter((w) => w.state !== "stopped" && w.state !== "failed");
    const turns = this.source.turns();
    const tasks = await this.tasks();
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
