/** What the person has set aside on the dashboard: archived tasks and dismissed attention items. */
import type { Actor } from "../core/types.js";
import type { StorageProvider } from "../providers/storage.js";

type Marks = Record<string, { at: string; by?: Actor }>;

export class DashboardStore {
  private archivedMarks: Marks = {};
  private dismissedMarks: Marks = {};

  constructor(private readonly storage: StorageProvider) {}

  async load(): Promise<void> {
    this.archivedMarks = (await this.storage.get<Marks>("dashboard", "archived")) ?? {};
    this.dismissedMarks = (await this.storage.get<Marks>("dashboard", "dismissed")) ?? {};
  }

  archived(): ReadonlySet<string> {
    return new Set(Object.keys(this.archivedMarks));
  }

  dismissed(): ReadonlySet<string> {
    return new Set(Object.keys(this.dismissedMarks));
  }

  async setArchived(task: string, archived: boolean, actor?: Actor): Promise<void> {
    if (archived) this.archivedMarks[task] = mark(actor);
    else delete this.archivedMarks[task];
    await this.storage.put("dashboard", "archived", this.archivedMarks);
  }

  async dismiss(id: string, actor?: Actor): Promise<void> {
    this.dismissedMarks[id] = mark(actor);
    await this.storage.put("dashboard", "dismissed", this.dismissedMarks);
  }
}

function mark(actor?: Actor): { at: string; by?: Actor } {
  return { at: new Date().toISOString(), ...(actor ? { by: actor } : {}) };
}
