# Dashboard, phases 0 and 1: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the GUI's Board with a Dashboard view. It shows what needs the human, what every worker is doing now, their artifacts, and how every task stands. It is fed by new server-side summaries.

**Architecture:** The data comes from pure functions in a new `src/dashboard/` folder: task summaries, attention items and the cost ledger. Two parts touch git or storage: a landing checker and a small store for archives and dismissals. A `DashboardService` puts these together over a narrow `DashboardSource` that the gateway supplies. `gateway.ts` only wires it in, and `api.ts` adds the routes. The GUI fetches the summaries and refetches them when an event it already receives could change them; no signal events are added. The view is built from the GUI's existing parts.

**Tech Stack:** TypeScript, Node ≥ 22.13, `node:test` through `tsx`, React 19 with Vite for the GUI, git through `execFile`. No new dependencies.

**Spec:** `design/2026-11-25-dashboard.md`. Read its Design section and its Decisions section first.

## Global Constraints

- **No new dependencies.** Node ≥ 22.13.
- **Tests.**
  - Tests are `node:test` files under `test/`, run with `node --import tsx --test`.
  - Every new test file is added to the `test` script in `package.json` (`docs/architecture.md`).
  - Gateway source imports use the `.js` extension (`../core/types.js`). GUI files follow their neighbours.
- **Shared types.** Types shared by gateway and GUI go in `src/core/types.ts`. GUI logic with no DOM goes in a `.ts` file and is tested without a DOM, as `gui/src/rules.ts` and `gui/src/files.ts` are.
- **`gateway.ts` only wires.** It is 4,500 lines. New logic lives in `src/dashboard/`.
- **Text is text.** Every string that came from an agent, a ticket or a report is rendered as text. No `dangerouslySetInnerHTML`. Markdown goes only through the existing `Prose`.
- **Cards are answered, never dismissed.** The Needs you section cannot be hidden.
- **Cost.** It shows `–` when nothing was measured, never `0`. Currencies are never added together. Cost counts workers only.
- **Days are UTC,** the same as `turnsToday`: `new Date().toISOString().slice(0, 10)`.
- **Constants:**

  | Name | Value |
  |---|---|
  | `QUIET_DAYS` | `7` |
  | `BUDGET_SHARE` | `0.8` |
  | Refetch debounce | 400 ms |
  | Background refetch | 60 s |
  | Artifacts | default limit 50, maximum 200 |

- **Only two new events,** `task.archived` and `attention.dismissed`. No signal events: the event log is never trimmed.
- **Copy.** British spelling and plain words in the UI and the docs, matching the existing copy ("customise", "colour").

## Review Focus

1. **A project with hundreds of old tasks.** The dashboard must still answer quickly. Landing checks make one `rev-parse` and one `for-each-ref` per round, and run `merge-base` only for tips not already cached. Pinned in Task 2: "a second round with the same tips runs no merge-base".
2. **A folder that is not a git repository, or a repository with no commits.** Every task's landing is `nothing`. No error reaches the page. Pinned in Task 2.
3. **Task ids with a slash, spaces or non-ASCII letters,** such as `PAY/12 retry ü`. They work in `POST /v1/tasks/<task>/archive` when encoded with `encodeURIComponent`. Pinned in Task 6.
4. **Two people on one shared gateway.** When one archives a task or dismisses an item, the other's page updates, and the event names who did it. Pinned in Task 6 (the event's actor) and Task 7 (`refreshesOn` maps both events).
5. **Agents that never report cost, or report in different currencies.** The pulse shows `–`, or the currencies side by side. Pinned in Task 4 and Task 7 (`formatMoney`).

---

### Task 1: Task summaries and outcomes

**Files:**
- Modify: `src/core/types.ts` (add the types below; add the two events to `GatewayEventBody`)
- Create: `src/dashboard/tasks.ts`
- Test: `test/dashboard-tasks.test.ts`; add it to `package.json` `test`

**Interfaces:**
- Consumes: `SnapshotTask` from `src/conductor/snapshot.ts` (the ledger entry shape), `WorkerInfo`, `PullRequest`, `Card`.
- Produces, in `src/core/types.ts`:

```ts
export type TaskOutcome = "archived" | "active" | "waiting" | "landed" | "unlanded" | "quiet" | "ended";
/** Whether a task's work reached the main checkout's HEAD. nothing: there is no work to land. */
export type Landing = "landed" | "unlanded" | "nothing";
export interface Money { amount: number; currency: string }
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
  outcome: TaskOutcome;
  archived: boolean;
  lastActivity: string;
}
// added to GatewayEventBody:
| { type: "task.archived"; task: string; archived: boolean; actor?: Actor }
| { type: "attention.dismissed"; id: string; actor?: Actor }
```

- Produces, in `src/dashboard/tasks.ts`:

```ts
export const QUIET_DAYS = 7;
export interface TaskInput {
  workers: WorkerInfo[];
  ledger: SnapshotTask[];
  pullRequests: PullRequest[];
  openCards: Card[];
  archived: ReadonlySet<string>;
  /** A task missing from this map has landing "nothing". */
  landing: ReadonlyMap<string, Landing>;
}
export function summariseTasks(input: TaskInput, now: number, quietDays?: number): TaskSummary[];
```

Rules the tests pin:

- **Which tasks.** One summary per task id found in the ledger, the workers or the pull requests. The list is sorted newest `lastActivity` first.
- **`lastActivity`.** The latest of each of the task's workers' `startedAt`, `endedAt`, `lastReport.at`, `verification.at` and `review.at`, the ledger entry's `updatedAt`, the PR's `openedAt`, and the `createdAt` of the task's open cards. A card belongs to a task by `taskId`, or by its `workerId`'s task.
- **Worker counts.**
  - open: `state` is `starting`, `running` or `idle`;
  - failed: `state === "failed"`;
  - done: `state === "stopped"` and `lastReport?.status === "done"`;
  - stopped: every other stopped worker.
- **Outcome.** The first rule that holds wins:
  1. `archived`: the task is in `archived`.
  2. `active`: it has an open worker.
  3. `waiting`: it has an open card.
  4. `landed`: `pr?.state === "merged"` or `landing === "landed"`.
  5. `unlanded`: `landing === "unlanded"` and `now - lastActivity < quietDays` days.
  6. `quiet`: `landing === "unlanded"`.
  7. `ended`: none of the above.

- [ ] **Step 1: Write the failing tests** in `test/dashboard-tasks.test.ts`. Build worker, ledger, PR and card fixtures with small factory helpers, as `test/gui-files.test.ts` does. Fix `now = Date.parse("2026-11-25T12:00:00Z")`.
  - `"an open worker makes a task active even when its work has landed"`: landing `landed` and one `running` worker. Expect outcome `active`.
  - `"a merged pull request makes a task landed"`: only stopped workers, landing `nothing`, PR `merged`. Expect `landed`.
  - `"work left on a branch is unlanded for seven days, then quiet"`: lastActivity 6 days before `now` gives `unlanded`; 8 days before gives `quiet`. With `quietDays = 3`, 4 days before gives `quiet`.
  - `"an archived task stays archived whatever else is true"`: archived, with a running worker. Expect `archived` and `archived: true`.
  - `"a task with only an open card is waiting"`: a card with `taskId: "T"` and stopped workers. Expect `waiting`. Also a card with only the `workerId` of a T worker. Expect `waiting`.
  - `"a task the ledger never recorded is built from its workers"`: a worker on `X-1` and no ledger entry. Expect one summary for `X-1` with `goal` undefined.
  - `"worker counts split open, done, failed and stopped"`: one `idle`, one stopped with a done report, one stopped with a progress report, one `failed`. Expect `{ open: 1, done: 1, failed: 1, stopped: 1 }`.
  - `"nothing to land and nothing open is ended"`: expect `ended`.
  - `"tasks come newest activity first, and lastActivity takes the latest timestamp"`.
- [ ] **Step 2: Run and see them fail.** `node --import tsx --test test/dashboard-tasks.test.ts`. Expected: FAIL, because `src/dashboard/tasks.ts` cannot be found.
- [ ] **Step 3: Implement** the types and `summariseTasks`. It is a pure function: no I/O, no `Date.now()`.
- [ ] **Step 4: Run the tests and `npm run typecheck`.** Expected: PASS, with no type errors.
- [ ] **Step 5: Commit.** `git add src/core/types.ts src/dashboard/tasks.ts test/dashboard-tasks.test.ts package.json && git commit -m "Summarise every task and work out its outcome"`

### Task 2: Landing checks against git

**Files:**
- Create: `src/dashboard/landed.ts`
- Test: `test/dashboard-landed.test.ts`; add it to `package.json` `test`

**Interfaces:**
- Consumes: `slug` from `src/git/worktree.ts`; `Landing` from Task 1.
- Produces:

```ts
export type GitRun = (cwd: string, args: string[]) => Promise<{ code: number; stdout: string }>;
/** execFile("git", ["-C", cwd, ...args]). Never throws: a missing git or a failing command gives a non-zero code. */
export const runGit: GitRun;
export type LandingWorker = Pick<WorkerInfo, "id" | "branch" | "baseCommit" | "cwd" | "isolated" | "workspaceRemoved">;
export class LandingChecker {
  constructor(projectRoot: string, run?: GitRun);
  /** One round for many tasks. Never throws. */
  checkAll(tasks: ReadonlyMap<string, LandingWorker[]>): Promise<Map<string, Landing>>;
}
```

The algorithm for one round:

1. **HEAD.** `rev-parse HEAD` in `projectRoot`. A non-zero code means every task is `nothing`; return.
2. **Branch tips.** `for-each-ref --format=%(refname:short)%09%(objectname) refs/heads/tacet/` gives a map from branch to tip.
3. **For each task:**
   - **Live worktrees.** A worker has one when it is `isolated`, `!workspaceRemoved` and `existsSync(cwd)`. Each live worktree with a non-empty `status --porcelain` counts as **dirty**.
   - **Worker refs.** These are the tips of the workers' `branch`es that are in the map and differ from the worker's `baseCommit`.
   - **Integration ref.** The tip of `tacet/${slug(task)}`, if present.
   - **Has work.** True if there is any worker ref, or anything dirty.
   - **Ancestry.** For each ref, `merge-base --is-ancestor <tip> <head>`. Code 0 is true; any other code is false. The result is cached by `"<tip>..<head>"` across rounds.
   - **Result:**
     - `unlanded` if anything is dirty, or any ref is not an ancestor;
     - else `landed` if the task has work;
     - else `nothing`.

- [ ] **Step 1: Write the failing tests.** Use a temporary repository on `main`, as `test/files-api.test.ts` sets one up. Make worker branches with `git worktree add -b tacet/<name> <dir>`. Pass `LandingWorker` records with `baseCommit` set to the commit the branch started from.
  - `"a worker branch merged into HEAD is landed"`.
  - `"a worker branch with commits that are not in HEAD is unlanded"`.
  - `"uncommitted changes in a live worktree are unlanded"`.
  - `"a branch with no commits of its own and a clean worktree is nothing"`.
  - `"a removed workspace is nothing"`: set `workspaceRemoved: true`, with the branch deleted.
  - `"an integration branch tacet/<slug> with commits not in HEAD is unlanded"`: task `"PAY 12"` and branch `tacet/pay-12`.
  - `"a folder that is not a git repository is nothing, not an error"`.
  - `"a repository with no commits is nothing"`.
  - `"a second round with the same tips runs no merge-base"`: wrap `runGit` in a counter. The second `checkAll` with unchanged tips runs `merge-base` 0 times, `rev-parse` once and `for-each-ref` once.
- [ ] **Step 2: Run and see them fail.** `node --import tsx --test test/dashboard-landed.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `runGit` and `LandingChecker` in `src/dashboard/landed.ts`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Check whether each task's work reached the current branch"`

### Task 3: What needs you

**Files:**
- Modify: `src/core/types.ts` (add `AttentionKind`, `AttentionItem`)
- Create: `src/dashboard/attention.ts`
- Test: `test/dashboard-attention.test.ts`; add it to `package.json` `test`

**Interfaces:**
- Consumes: `TaskSummary` from Task 1.
- Produces:

```ts
// src/core/types.ts
export type AttentionKind = "card" | "stuck" | "failed" | "checks" | "review" | "overlap" | "pr_checks" | "pr_ready" | "schedule_run" | "mcp" | "budget" | "quiet";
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
// src/dashboard/attention.ts
export const BUDGET_SHARE = 0.8;
export interface AttentionInput {
  workers: WorkerInfo[];
  openCards: Card[];
  pullRequests: Array<PullRequest & { headSha?: string }>;
  runs: ScheduleRun[];
  mcp: McpServerInfo[];
  turns: { today: number; maxPerDay?: number; date: string };
  /** Including archived ones, so their items can be left out. */
  tasks: TaskSummary[];
  dismissed: ReadonlySet<string>;
}
export function attentionItems(input: AttentionInput): AttentionItem[];
```

Each item, its id and when it applies. `h8(x)` is the first 8 hex digits of the SHA-1 of `x`, from `node:crypto`.

| Kind | When | id |
|---|---|---|
| card | every open card | `card:<card.id>` (`dismissable: false`) |
| stuck | `worker.stuck`, and no open card of kind `stuck` for that worker | `stuck:<id>:<stuck.since>` |
| failed | `state === "failed"` and no `handedTo` | `failed:<id>:<endedAt ?? startedAt>` |
| checks | `verification.status === "failed"` and the state is neither `starting` nor `running` | `checks:<id>:<verification.at>` |
| review | `review.status` is `changes_requested` or `unclear` | `review:<id>:<review.at>` |
| overlap | each `overlaps` entry where neither worker is `merged`; one item per pair, from the lower id | `overlap:<a>:<b>:<h8(sorted files joined by \n)>` |
| pr_checks | PR `open` with `checks === "failed"` | `pr-checks:<task>:<headSha ?? number>` |
| pr_ready | PR `open` with `checks === "passed"` | `pr-ready:<task>:<headSha ?? number>` |
| schedule_run | run `failed`, or `needs_you` with no open card whose `scheduleRun` is this run | `run:<run.id>:<status>` |
| mcp | server `status === "unavailable"` | `mcp:<name>:<h8(reason ?? "")>` |
| budget | `maxPerDay` is set and `today >= Math.ceil(BUDGET_SHARE * maxPerDay)` | `budget:<date>` |
| quiet | task outcome `quiet` | `quiet:<task>:<lastActivity>` |

Further rules:

- Worker, overlap, PR and quiet items are left out when their task's outcome is `archived` or `landed`. Cards never are.
- A dismissable item whose id is in `dismissed` is left out.
- Items are sorted by `at` ascending, then by `id`.
- Titles are short plain sentences, such as `Worker w-3a failed` or `Checks failing on w-3a's branch`.
- `detail` carries the worker's `error`, the names of the failed checks, the first four overlapping files, or the MCP reason.

- [ ] **Step 1: Write the failing tests** in `test/dashboard-attention.test.ts`:
  - `"every open card is an item that cannot be dismissed"`: a card id in `dismissed` still shows.
  - `"a stuck worker with an open stuck card shows once, as the card"`.
  - `"a dismissed failure stays hidden, and a new failure of the same worker comes back"`: dismissed `failed:w1:2026-11-20T10:00:00Z` hides that item. The same worker with `endedAt` `2026-11-21T10:00:00Z` shows.
  - `"a failed worker that was handed on is not an item"`.
  - `"items for archived or landed tasks are left out, but their cards are not"`.
  - `"failing checks count only when the worker is not working on them"`: `running` gives none; `idle` gives one.
  - `"an overlap shows once per pair"`.
  - `"a schedule run waiting on you shows only when no card is open for it"`.
  - `"the budget item appears at 80 % of the daily limit"`: max 200; 159 gives none; 160 gives `budget:2026-11-25`. With no max, none.
  - `"a quiet task is an item, and an unlanded one is not"`.
  - `"items come oldest first"`.
- [ ] **Step 2: Run and see them fail.** `node --import tsx --test test/dashboard-attention.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the types and `attentionItems`. It is a pure function.
- [ ] **Step 4: Run the tests and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Work out what needs the human, with ids that come back on a repeat"`

### Task 4: The cost ledger

**Files:**
- Create: `src/dashboard/usage.ts`
- Test: `test/dashboard-usage.test.ts`; add it to `package.json` `test`

**Interfaces:**
- Consumes: `StorageProvider`, `MemoryStorage`; `Money` from Task 1.
- Produces:

```ts
export interface UsageSample { workerId: string; agent: string; cost: Money; at: string }
export class UsageLedger {
  constructor(storage: StorageProvider);
  /** Reads collection "dashboard", id "usage". When there is none, builds it once from the event log and stores it. */
  load(agentOf: (workerId: string) => string | undefined): Promise<void>;
  /** Records one report of a session's running total. Returns the increase it added. Stores the ledger. */
  note(sample: UsageSample): number;
  /** Cost incurred on a UTC day (YYYY-MM-DD) by every agent: one entry per currency, sorted by currency. Empty when none. */
  day(date: string): Money[];
}
```

**Recording a report.** The key is `workerId|currency`. The increase is:

- the full `amount` when the key is new, or when `amount` is lower than the last total, because the session restarted;
- otherwise `amount - last`.

The increase is added under `at.slice(0, 10)`, then the agent, then the currency.

**Rebuilding from the log.** Go through `storage.listEvents()` once:

- `worker.started` maps a worker id to its agent;
- `worker.update` with `update.kind === "usage"` and a `usage.cost` is a sample, with the event's `at`;
- `agentOf` is the fallback when no `worker.started` was seen.

- [ ] **Step 1: Write the failing tests** in `test/dashboard-usage.test.ts`:
  - `"the first report counts in full and later ones count the increase"`: 1.5 USD, then 2.0 USD, on one day. Expect `day(...)` to be `[{ amount: 2, currency: "USD" }]`.
  - `"a lower total means the session restarted, and it counts in full"`: 3.0, then 0.5. Expect 3.5.
  - `"currencies are kept apart"`: 1 USD and 300 credits. Expect two entries, sorted by currency.
  - `"cost lands on the UTC day it was reported"`: reports at `2026-11-24T23:59:00Z` and `2026-11-25T00:01:00Z`.
  - `"with nothing stored, load rebuilds from the event log once"`. Append `worker.started` and two usage `worker.update` events to a `MemoryStorage`, then `load` and check `day`. Then append another usage event. A fresh `UsageLedger` on the same storage loads the stored ledger and does not count the new event.
  - `"a day with no reports is an empty list"`.
- [ ] **Step 2: Run and see them fail.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `UsageLedger`. Store with `void storage.put("dashboard", "usage", state)` after each `note`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Keep a ledger of cost incurred per day, agent and currency"`

### Task 5: The store and the service

**Files:**
- Modify: `src/core/types.ts` (add `ArtifactEntry`, `DashboardMetrics`)
- Create: `src/dashboard/store.ts`, `src/dashboard/service.ts`
- Test: `test/dashboard-service.test.ts`; add it to `package.json` `test`

**Interfaces:**
- Consumes: `summariseTasks`, `QUIET_DAYS` (Task 1); `LandingChecker`, `LandingWorker` (Task 2); `attentionItems` (Task 3); `UsageLedger` (Task 4).
- Produces:

```ts
// src/core/types.ts
export interface ArtifactEntry { workerId: string; taskId: string; agent: string; file: WorkerFile }
export interface DashboardMetrics {
  workersOpen: number; workersWaiting: number; workersStuck: number;
  cardsOpen: number; turnsToday: number; maxTurnsPerDay?: number;
  /** Workers only; one entry per currency; empty when nothing was reported. */
  costToday: Money[];
  prsOpen: number; tasksQuiet: number;
}
// src/dashboard/store.ts: collection "dashboard", ids "archived" and "dismissed", each Record<string, { at: string; by?: Actor }>
export class DashboardStore {
  constructor(storage: StorageProvider);
  load(): Promise<void>;
  archived(): ReadonlySet<string>;
  dismissed(): ReadonlySet<string>;
  setArchived(task: string, archived: boolean, actor?: Actor): Promise<void>;
  dismiss(id: string, actor?: Actor): Promise<void>;
}
// src/dashboard/service.ts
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
export class DashboardService {
  constructor(source: DashboardSource, landing?: LandingChecker);
  load(): Promise<void>;
  noteUsage(worker: WorkerInfo, usage: WorkerUsage, at: string): void;
  tasks(options?: { since?: string; archived?: boolean; quietDays?: number }): Promise<TaskSummary[]>;
  attention(): Promise<AttentionItem[]>;
  artifacts(options?: { limit?: number; before?: string }): ArtifactEntry[];
  metrics(): Promise<DashboardMetrics>;
  /** False when no task has that id. Emits task.archived. */
  setArchived(task: string, archived: boolean, actor?: Actor): Promise<boolean>;
  /** "unknown": no current item has that id. "card": cards are answered, not dismissed. Emits attention.dismissed. */
  dismiss(id: string, actor?: Actor): Promise<"dismissed" | "unknown" | "card">;
}
```

Rules:

- **`load`** loads the store and the usage ledger. `agentOf` comes from `source.workers()`.
- **`noteUsage`** records only when `usage.cost` is present.
- **`tasks`**:
  - groups `source.workers()` by `taskId` for `checkAll`, then calls `summariseTasks`;
  - drops archived tasks unless `archived` is true;
  - drops tasks whose `lastActivity < since`.
- **`attention`** uses `tasks({ archived: true })`. `turns.date` is today's UTC date.
- **`artifacts`**:
  - collects the files with `artifact` set from every worker's `source.files(id)`;
  - sorts them by `updatedAt`, newest first;
  - keeps those with `updatedAt < before` when `before` is given;
  - caps the count at `limit`: default 50, at most 200.
- **`metrics`**:
  - *open* means `state` is neither `stopped` nor `failed`;
  - *waiting* means open with `waitingOn`;
  - *stuck* means open with `stuck`;
  - `costToday` is `usage.day(today)`;
  - `tasksQuiet` counts the outcome `quiet` among non-archived tasks.

- [ ] **Step 1: Write the failing tests** in `test/dashboard-service.test.ts`. Use a fake `DashboardSource` built from plain arrays, an `emit` that collects events, and a `LandingChecker` over a `GitRun` stub that answers like a non-repository.
  - `"archiving hides a task from the default list, keeps it under archived, and emits task.archived with the actor"`.
  - `"archiving an unknown task returns false and emits nothing"`.
  - `"dismissing an item hides it and emits attention.dismissed; a card id is refused as card; an unknown id as unknown"`.
  - `"artifacts are the declared files of every worker, newest first, capped at 200"`: ask for `limit: 500` and expect 200.
  - `"metrics count open, waiting and stuck workers and report cost as an empty list when none was reported"`.
  - `"noteUsage with a cost shows in costToday"`.
  - `"dismissals and archives survive a new service on the same storage"`.
- [ ] **Step 2: Run and see them fail.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `DashboardStore` and `DashboardService`.
- [ ] **Step 4: Run the tests and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Put the dashboard's data behind one service"`

### Task 6: Wire into the gateway, add the routes, document them

**Files:**
- Modify: `src/gateway.ts`. Add the field `readonly dashboard: DashboardService`. Build it in the constructor after `this.files`, call `await this.dashboard.load()` in `listen()` just after `await this.recover()`, and call `noteUsage` where `update.kind === "usage"` is handled (about line 2792).
- Modify: `src/server/api.ts` (routes in `route()`)
- Modify: `docs/http-api.md` (a new "Dashboard" section after "Workers and files")
- Test: `test/dashboard-api.test.ts`; add it to `package.json` `test`

**Interfaces:**
- Consumes: `DashboardService` (Task 5).
- The source closures:
  - `workers`: `[...this.live.values()].map((w) => w.info)`;
  - `openCards`: the open entries of `this.cards`;
  - `pullRequests`: `[...this.prs.values()]` (`WatchedPr` carries `headSha`);
  - `ledger`: `[...this.ledger.values()]`;
  - `scheduleRuns`: `[...this.runs.values()]`;
  - `mcpServers`: `this.listMcpServers()`;
  - `turns`: `{ today: this.turnsToday(), maxPerDay: this.options.budget?.maxTurnsPerDay }`;
  - `files`: `(id) => this.files.list(id)`;
  - `emit`: `(body) => this.emit(body)`.
- Produces these routes. Ids in the path go through the existing `decodeSegment`.

| Route | Result |
|---|---|
| `GET /v1/tasks?since=&archived=1&quietDays=` | `TaskSummary[]` |
| `POST /v1/tasks/<task>/archive`, `/unarchive` | `{ archived }`; 404 `no task "<task>"` |
| `GET /v1/attention` | `AttentionItem[]` |
| `POST /v1/attention/<id>/dismiss` | `{ dismissed: true }`; 404 `nothing that needs you has id "<id>"`; 400 `a card is answered, not dismissed` |
| `GET /v1/artifacts?limit=&before=` | `ArtifactEntry[]` |
| `GET /v1/metrics` | `DashboardMetrics` |

- [ ] **Step 1: Write the failing tests** in `test/dashboard-api.test.ts`. Use a real gateway on a temporary repository, with a stand-in adapter, as in `test/files-api.test.ts`. One stand-in session's `prompt()` rejects with `Error("boom")`, so that its worker fails.
  - `"GET /v1/tasks lists a running worker's task as active"`, for task `"PAY/12 retry ü"`.
  - `"a task id with a slash, a space and an umlaut can be archived through its encoded path"`: `POST /v1/tasks/${encodeURIComponent(task)}/archive` returns 200. The task leaves `GET /v1/tasks` and is back with `?archived=1`. A `task.archived` event carries an `actor` with a `userId`.
  - `"archiving an unknown task is 404"`.
  - `"a failed worker needs you; dismissing it removes it and emits attention.dismissed"`.
  - `"dismissing a card id is 400 and an unknown id is 404"`.
  - `"GET /v1/artifacts returns a file a worker declared"`: declare it with `gateway.handleTool(caller, "artifact", { title, path })`.
  - `"GET /v1/metrics reports a usage update's cost under costToday"`: call `session.options.hooks.onUpdate({ kind: "usage", usage: { cost: { amount: 1.25, currency: "USD" } } })`. Expect `costToday` to be `[{ amount: 1.25, currency: "USD" }]`.
- [ ] **Step 2: Run and see them fail.** `node --import tsx --test test/dashboard-api.test.ts`. Expected: FAIL with 404 `not found`.
- [ ] **Step 3: Wire the gateway and add the routes.**
- [ ] **Step 4: Run these tests, then `npm test` and `npm run typecheck`.** Expected: all PASS.
- [ ] **Step 5: Document the routes and events** in `docs/http-api.md`, as a table in the style of the others. Note that cards are not dismissable.
- [ ] **Step 6: Commit.** `git commit -m "Serve task summaries, what needs you, artifacts and metrics"`

### Task 7: GUI logic, with no DOM

**Files:**
- Create: `gui/src/dashboard.ts`
- Modify: `gui/src/reducer.ts`. Add `turnStarts: Record<string, string>`, set from `worker.turn_started` (`event.at`). Add `fileCounts: Record<string, { total: number; artifacts: number }>`, from `worker.files`. Add `refresh: Record<Refresh, number>`: for each kind `refreshesOn(event)` returns, the seq of the latest event.
- Test: `test/gui-dashboard.test.ts`; add it to `package.json` `test`

**Interfaces:**
- Produces, in `gui/src/dashboard.ts`:

```ts
export type Refresh = "tasks" | "attention" | "metrics" | "artifacts";
export function refreshesOn(event: GatewayEvent): Refresh[];
export function doingNow(worker: WorkerInfo, plan?: Array<{ content: string; status?: string }>, tools?: Array<{ title: string; status: string }>): string;
export function groupWorkers(workers: WorkerInfo[], by: "task" | "phase"): Array<{ key: string; label: string; workers: WorkerInfo[] }>;
export function formatMoney(costs: Money[]): string;
export function turnLabel(today: number, max?: number): string;
export function contextShare(usage?: WorkerUsage): number | undefined;
export function askText(item: AttentionItem): string;
export const OUTCOME_LABEL: Record<TaskOutcome, string>;
export const OPEN_OUTCOMES: readonly TaskOutcome[];
```

**`refreshesOn`:**

| Event | Refreshes |
|---|---|
| `worker.started`, `.turn_started`, `.turn_ended`, `.ended`, `.recovered`, `.report`, `.checks`, `.review`, `.stuck`, `.overlap` | tasks, attention, metrics |
| `worker.update` with kind `usage` | metrics |
| any other `worker.update` | nothing |
| `worker.files` | artifacts |
| `card.raised`, `card.resolved` | tasks, attention, metrics |
| `question.asked`, `question.answered` | attention, metrics |
| `pr.changed` | tasks, attention, metrics |
| `schedule.run`, `mcp.status`, `attention.dismissed` | attention |
| `task.archived` | tasks, attention, metrics |
| everything else | `[]` |

**`doingNow`.** The first rule that holds wins:

1. `stopping` gives `"Writing its summary"`.
2. `waitingOn` gives `"Waiting for an answer"`.
3. `starting` gives `"Starting"`.
4. While `running`:
   - the first plan entry with status `in_progress`, as its content;
   - else the last tool whose status is neither `completed` nor `failed`, as its title;
   - else `"Thinking"`.
5. Otherwise:
   - the first line of `lastReport.summary`, cut to 120 characters with `…`;
   - else `error`;
   - else `PHASE_LABEL[phaseOf(worker)]`.

**`groupWorkers`.**

- By task: groups keyed by `taskId`, ordered by their newest `startedAt` first.
- By phase: the Board's four lanes in this order, empty lanes kept:
  - Working (`working`);
  - Waiting on you (`waiting`);
  - Reported (`ready`);
  - Closed (`stopped` and `failed`).

**`formatMoney`:**

- `[]` gives `"–"`.
- USD, EUR and GBP become `$`, `€` and `£` with 2 decimals.
- Any other currency becomes `"<amount rounded to 2> <currency>"`.
- Several entries are joined with `" · "`.

**The other functions:**

- **`turnLabel`:** `"41 / 200"`, or `"41"` when there is no max.
- **`contextShare`:** the rounded percentage of `contextUsed / contextSize`; undefined when either is missing or the size is 0.
- **`OUTCOME_LABEL`:**

  | Outcome | Label |
  |---|---|
  | archived | Archived |
  | active | Active |
  | waiting | Waiting on you |
  | landed | Landed |
  | unlanded | Not landed |
  | quiet | Quiet |
  | ended | Ended |

- **`OPEN_OUTCOMES`:** `["active", "waiting", "unlanded", "quiet"]`.
- **`askText`:**

  | Item | Text |
  |---|---|
  | failed | `Worker <workerId> on <taskId> failed: <detail>. What do you suggest?` |
  | quiet | `Task <taskId> has work that has not landed, and nothing has happened on it for a while. What should we do with it?` |
  | anything else | `About "<title>" on the dashboard: what do you suggest?` |

- [ ] **Step 1: Write the failing tests** in `test/gui-dashboard.test.ts`:
  - `"refreshesOn maps each event to what it can change"`. Include `task.archived` and `attention.dismissed`.
  - `"doingNow prefers the plan step in progress, then an unfinished tool, then thinking"`.
  - `"doingNow shows the report's first line once a worker has stopped"`.
  - `"groupWorkers keeps the Board's four lanes when grouping by phase"`.
  - `"formatMoney shows a dash for nothing and keeps currencies apart"`: `[{1.5,"USD"},{310,"credits"}]` gives `"$1.50 · 310 credits"`.
  - `"contextShare is undefined without a window size"`.
  - `"the reducer records turn starts, file counts and the seq each refresh last moved at"`.
- [ ] **Step 2: Run and see them fail.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `gui/src/dashboard.ts` and the reducer fields, and extend `initial` with them.
- [ ] **Step 4: Run these tests, `test/gui-files.test.ts` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Add the dashboard's GUI logic and reducer state"`

### Task 8: The Dashboard view replaces the Board

**Files:**
- Create: `gui/src/dashboard-data.ts` (the data hook), `gui/src/dashboard.tsx` (the view)
- Modify:
  - `gui/src/App.tsx`: `View` gets `"dashboard"` instead of `"board"`. The nav entry is `["dashboard", "Dashboard", "board", attentionCount]`. Remove `Board`. The `/board` command case becomes `dashboard`.
  - `src/core/commands.ts`: rename the `board` command to `dashboard`, with description `"Open the dashboard"` and usage `/dashboard`.
  - `gui/src/styles.css`
  - `docs/cli.md`: `/board` becomes `/dashboard`.
  - `docs/README.md`: add a row for the new page.
  - `CHANGELOG.md`: under Unreleased → Added.
- Create: `docs/dashboard.md`
- Test: `test/commands.test.ts` if it names `board`; `npm run typecheck`; `npm run build:gui`; a screenshot check.

**Interfaces:**
- Consumes: everything Task 7 produces, `State`, `api`, `DecisionCard`, `StatusDot`, `Icon`, `whenLabel` (from `gui/src/files.ts`) and `PHASE_TONE`.
- Produces:

```ts
// gui/src/dashboard-data.ts
export interface DashboardData { tasks?: TaskSummary[]; attention?: AttentionItem[]; metrics?: DashboardMetrics; artifacts?: ArtifactEntry[]; error?: string }
export function useDashboardData(refresh: Record<Refresh, number>, ready: boolean, archived: boolean): DashboardData;
// gui/src/dashboard.tsx
export function Dashboard(props: {
  state: State; data: DashboardData; showArchived: boolean; onShowArchived: (on: boolean) => void;
  onOpenWorker: (workerId: string) => void; onOpenFile: (workerId: string, fileId: string) => void;
  onView: (view: "conversation" | "schedules" | "settings", schedule?: string) => void;
}): JSX.Element;
```

**The hook.**

- It runs in `App`, so the nav count is always current.
- Once `ready`, it fetches the four endpoints, with `archived=1` when `archived` is on.
- When a `refresh` seq moves, it refetches only that endpoint, 400 ms after the last move.
- Every 60 s it refetches tasks, attention and metrics.
- It drops a response that is older than one already applied, using a request counter per endpoint.

**The view, top to bottom.** It follows the sketch in the spec's "The default dashboard".

1. **Pulse:**
   - the conductor's state;
   - `metrics.workersOpen`, `workersWaiting` and `workersStuck`;
   - `turnLabel(turnsToday, maxTurnsPerDay)`;
   - `formatMoney(costToday)`, labelled "workers";
   - `prsOpen`.
2. **Needs you** and **Workers now**, side by side on wide screens and stacked on narrow ones.
   - **Needs you.** Card items render the matching `DecisionCard` from `state.cards`. Derived items have these actions:

     | Item | Actions |
     |---|---|
     | stuck | Open, Stop (`POST /workers/<id>/stop`) |
     | failed | Open, Ask the conductor |
     | checks, review | Open |
     | overlap | Open, Open other |
     | PR items | Open PR, as an external link with `rel="noreferrer"` |
     | schedule_run | `onView("schedules", item.schedule)` |
     | mcp, budget | `onView("settings")` |
     | quiet | Open latest worker, Ask the conductor, Archive |

     Every derived item also has Dismiss. "Ask the conductor" posts `askText(item)` to `/chat/messages`, then calls `onView("conversation")`. An empty queue says "Nothing needs you."
   - **Workers now.** By task by default, with a Task and Phase toggle. Task grouping shows open workers. Phase grouping shows all workers, as the Board did. Each row shows:
     - `StatusDot`, agent and model;
     - `doingNow(...)`;
     - the time since `turnStarts[id]` while it is running;
     - check and review badges;
     - `fileCounts`;
     - `contextShare` as a thin bar.

     A click calls `onOpenWorker`.
3. **Artifacts:** the latest 12, with a kind icon, title (`file.artifact.title`), task and `whenLabel`. A click calls `onOpenFile`.
4. **Tasks and older work:** one row per `TaskSummary`, giving task, `OUTCOME_LABEL`, phase, next step, worker counts, PR and its checks, and `whenLabel(lastActivity)`.
   - The filter is Open (`OPEN_OUTCOMES`) or All, and "Show archived" toggles `showArchived`.
   - The range is 7 days, 30 days (the default) or all, applied to `lastActivity` on the page.
   - Each row has Archive or Unarchive.

- [ ] **Step 1: Write the hook and the view; replace the Board in `App.tsx`; rename the command.** Use the existing `.page`, `.page-head`, `.label`, `.card` and `.count` styles and the theme's colour tokens. No hard-coded colours.
- [ ] **Step 2: Run `npm test`, `npm run typecheck` and `npm run build:gui`.** Expected: all PASS. If `test/commands.test.ts` names `board`, update it to `dashboard` in this step.
- [ ] **Step 3: See it working.**
  - Use the `run` skill to launch the gateway in a scratch git repository with `--conductor mock --worker mock --trust ask`. `ask` makes the mock's permission request raise a card.
  - Start two workers by sending chat messages containing `[mock:start-worker PAY-1] …` and `[mock:start-worker DOCS-2] …`.
  - Open the Dashboard and take screenshots in light and dark mode at 1280 and 390 px wide.

  Expected:
  - Needs you lists the mock's permission card, answerable inline.
  - Workers now shows both workers with a "doing now" line.
  - Tasks lists PAY-1 and DOCS-2 as Active.
  - The nav badge equals the Needs you count.
  - Nothing scrolls sideways at 390 px.
- [ ] **Step 4: Write `docs/dashboard.md`.** Cover:
  - what each section shows;
  - how an item leaves Needs you;
  - task outcomes, including the known gap that a squash merge made outside a pull request shows as Quiet until archived;
  - how cost is counted.

  Then update `docs/cli.md`, `docs/README.md` and `CHANGELOG.md`.
- [ ] **Step 5: Commit.** `git commit -m "Replace the Board with a Dashboard"`
