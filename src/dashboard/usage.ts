/** A ledger of cost incurred per UTC day, agent and currency. Agents report a running total per session; this keeps the increases. */
import type { Money } from "../core/types.js";
import type { StorageProvider } from "../providers/storage.js";

export interface UsageSample { workerId: string; agent: string; cost: Money; at: string }

interface LedgerState {
  /** date -> agent -> currency -> amount incurred. */
  days: Record<string, Record<string, Record<string, number>>>;
  /** `workerId|currency` -> the last running total reported. */
  last: Record<string, number>;
}

export class UsageLedger {
  private state: LedgerState = { days: {}, last: {} };

  constructor(private readonly storage: StorageProvider) {}

  /** Reads the stored ledger. When there is none, builds it once from the event log and stores it. */
  async load(agentOf: (workerId: string) => string | undefined): Promise<void> {
    const stored = await this.storage.get<LedgerState>("dashboard", "usage");
    if (stored) {
      this.state = stored;
      return;
    }
    this.state = { days: {}, last: {} };
    const agents = new Map<string, string>();
    const pageSize = 500;
    const types = ["worker.started", "worker.update"];
    let cursor = 0;
    for (;;) {
      const page = await this.storage.listEventsPage(cursor, pageSize, { types });
      if (page.length === 0) break;
      for (const event of page) {
        if (event.type === "worker.started") agents.set(event.worker.id, event.worker.agent);
        else if (event.type === "worker.update" && event.update.kind === "usage" && event.update.usage.cost) {
          const agent = agents.get(event.workerId) ?? agentOf(event.workerId);
          if (agent === undefined) continue;
          this.record({ workerId: event.workerId, agent, cost: event.update.usage.cost, at: event.at });
        }
      }
      cursor = page[page.length - 1]!.seq;
      if (page.length < pageSize) break;
    }
    await this.storage.put("dashboard", "usage", this.state);
  }

  /** Records one report of a session's running total. Returns the increase it added. Stores the ledger. */
  note(sample: UsageSample): number {
    const increase = this.record(sample);
    void this.storage.put("dashboard", "usage", this.state);
    return increase;
  }

  /** Cost incurred on a UTC day (YYYY-MM-DD) by every agent: one entry per currency, sorted by currency. */
  day(date: string): Money[] {
    const totals = new Map<string, number>();
    for (const currencies of Object.values(this.state.days[date] ?? {})) {
      for (const [currency, amount] of Object.entries(currencies)) totals.set(currency, (totals.get(currency) ?? 0) + amount);
    }
    return [...totals]
      .map(([currency, amount]) => ({ amount, currency }))
      .sort((a, b) => (a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0));
  }

  private record({ workerId, agent, cost, at }: UsageSample): number {
    const key = `${workerId}|${cost.currency}`;
    const last = this.state.last[key];
    const increase = last === undefined || cost.amount < last ? cost.amount : cost.amount - last;
    this.state.last[key] = cost.amount;
    const byAgent = (this.state.days[at.slice(0, 10)] ??= {});
    const byCurrency = (byAgent[agent] ??= {});
    byCurrency[cost.currency] = (byCurrency[cost.currency] ?? 0) + increase;
    return increase;
  }
}
