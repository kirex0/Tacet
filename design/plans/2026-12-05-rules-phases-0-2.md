# Rules, phases 0 to 2: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record how each worker's work turned out, give rules a richer shape (`when`, title, long text, a file), and deliver them to workers by file path, to reviewers and to the conductor, without handing an agent a file it already loads.

**Architecture:** New logic lives in small pure modules: `src/measure/` (what is recorded per worker), `src/rules/when.ts` (matching and the old-scope conversion), `src/rules/deliver.ts` (what a brief says about each rule), `src/rules/doc.ts` (reading a rule's file) and `src/rules/conductor.ts`. `src/gateway.ts` only wires them in. The record lives on `WorkerInfo`, which is already stored and already reaches the dashboard, so no new store is added.

**Tech Stack:** TypeScript, Node ≥ 22.13, `node:test` through `tsx`, React 19 with Vite for the GUI, git through `execFile`. No new dependencies.

**Spec:** `design/2026-12-05-rules-and-memory.md`. This plan covers its phases 0, 1 and 2. Phases 3 and 4 (notes) get their own plan. Read the spec's sections 1, 2 and 5, and "Calls made here", before starting.

## Global Constraints

- **No new dependencies.** Node ≥ 22.13.
- **Tests.**
  - `node:test` files under `test/`, run with `node --import tsx --test test/<file>.test.ts`.
  - Every new test file is added to the `test` script in `package.json`.
  - Gateway tests follow `test/lessons.test.ts`: a fake `AgentAdapter`, `MemoryStorage`, a temporary git repository.
  - `npm run typecheck` passes at the end of every task.
- **Imports.** Gateway source imports use the `.js` extension. Shared types go in `src/core/types.ts`. GUI logic with no DOM goes in a `.ts` file under `gui/src/` and is tested without a DOM.
- **`gateway.ts` only wires.** It is over 5,000 lines. New logic goes in the modules named in each task.
- **Lessons stay as they are in this plan.** `kind: "lesson"` remains, the `lesson` tool and its card are untouched, and a lesson is stored with a `when` like any rule. The notes plan removes it.
- **A new rule still needs the human's confirmation on a card** when the conductor proposes it. Company rules still come first and cannot be edited or removed.
- **Nothing reads the recorded figures to make a decision.** The conductor brief's line "Never tell the human one agent is better than another unless they asked" stays.
- **Tacet never writes, moves or deletes a file in an agent's own folders.**
- **Limits, copied from the spec:**

  | Name | Value |
  |---|---|
  | Rule `text` | at most 4,000 characters; a lesson stays at 400 |
  | Rule `title` | one line, at most 80 characters (this plan's call) |
  | `SHORT_PATH_RULE` | 300 characters: a path rule this short is written into the brief |
  | `DOC_LIMIT` | 20,000 characters returned by `rule_read`, and per `doc` given to the conductor |
  | Rule send-back | at most once per worker |
  | `SMALL_COUNT` | a table row with fewer than 5 workers is marked |
  | Rules file | `"version": 2` |

- **Copy.** British spelling and plain words in the UI and the docs. Text from a rule, a title or a file is rendered as text, never as HTML.

## Review Focus

Conditions the spec implies and a person will meet. Each has a test in the task named.

1. **A rule's `doc` that cannot be read as asked:** missing, a folder, over 20,000 characters, an absolute path, a path with `..`, or a symlink that leaves the project. `rule_read` answers in words, cuts long files and says so, and never reads outside the project. The worker is not sent back over a rule it could not read. (Task 8)
2. **A rules file that is not what either format expects:** a rule with neither `scope` nor `when`, a `when` that is a string, a file an older Tacet saved that has `when` but no `version`. The gateway starts and a worker starts; the bad rule is skipped and named in the log. (Task 5)
3. **A worker whose changed files cannot be known:** it shares the main checkout, has no base commit, or git fails. No send-back happens and nothing loops; the path rule was already named in its brief. (Task 9)
4. **Many or long rules for the conductor:** rules and their files longer than the snapshot's 12,000-character limit. Rules are never among what is dropped to fit; a `doc` is cut at `DOC_LIMIT` and the text says it was cut. (Task 11)
5. **Titles that collide or carry markup:** two rules titled "UI style", a title with a quote, a backtick or a newline. A title is stored as one line; `rule_read` by a title two rules share fails and lists both ids. (Tasks 5 and 8)

---

## Phase 0: Measure

### Task 1: The per-worker record

**Files:**
- Create: `src/measure/record.ts`
- Modify: `src/core/types.ts` (add types; `WorkerInfo.measure?: WorkerMeasure`)
- Test: `test/measure.test.ts`

**Interfaces:**
- Produces, in `src/core/types.ts`:

```ts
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
```

- Produces, in `src/measure/record.ts` (all pure; each returns a new object):

```ts
export function measureBrief(text: string, sections: { rules?: string; notes?: string; task: string }): BriefSizes;
export function notePeak(m: WorkerMeasure | undefined, contextUsed: number | undefined): WorkerMeasure;
export function noteSentBack(m: WorkerMeasure | undefined, why: "checks" | "accept" | "rule"): WorkerMeasure;
export function noteVerified(m: WorkerMeasure | undefined, status: Verification["status"]): WorkerMeasure;
export function noteReview(m: WorkerMeasure | undefined, status: ReviewOutcome): WorkerMeasure;
export function noteCall(m: WorkerMeasure | undefined, tool: "rule_read" | "note" | "recall"): WorkerMeasure;
```

- [ ] **Step 1: Write the failing tests** in `test/measure.test.ts`

```ts
test("a brief's sizes add up to its length", () => {
  const sizes = measureBrief("INTRO\n\nRULES\n\nNOTES\n\nTASK", { rules: "RULES", notes: "NOTES", task: "TASK" });
  assert.deepEqual(sizes, { fixed: 11, rules: 5, notes: 5, task: 4 });
});
test("the peak only rises", () => {
  assert.equal(notePeak(notePeak(notePeak(undefined, 100), 900), 300).peakContext, 900);
  assert.equal(notePeak(undefined, undefined).peakContext, undefined);
});
test("checks passed the first time, after a fix, failed, and not checked", () => {
  assert.equal(noteVerified(undefined, "passed").checks, "passed_first");
  assert.equal(noteVerified(noteSentBack(undefined, "checks"), "passed").checks, "passed_after_fix");
  assert.equal(noteVerified(noteSentBack(undefined, "accept"), "passed").checks, "passed_after_fix");
  assert.equal(noteVerified(undefined, "failed").checks, "failed");
  assert.equal(noteVerified(undefined, "skipped").checks, "not_checked");
  assert.equal(noteVerified(undefined, "none").checks, "not_checked");
});
test("only the first verified report sets the outcome", () => {
  assert.equal(noteVerified(noteVerified(undefined, "failed"), "passed").checks, "failed");
});
test("a rule send-back does not turn passed_first into passed_after_fix", () => {
  assert.equal(noteVerified(noteSentBack(undefined, "rule"), "passed").checks, "passed_first");
});
test("reviews keep the first and the last verdict", () => {
  const m = noteReview(noteReview(undefined, "changes_requested"), "approved");
  assert.deepEqual(m.reviews, { rounds: 2, first: "changes_requested", last: "approved" });
});
test("calls are counted by tool", () => {
  assert.deepEqual(noteCall(noteCall(undefined, "rule_read"), "rule_read").calls, { rule_read: 2 });
});
```

- [ ] **Step 2: Run** `node --import tsx --test test/measure.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Add the types and implement the six functions.** `measureBrief`: `fixed` is the text's length less the three sections' lengths; a section left out counts 0. `noteVerified` ignores `"running"`.
- [ ] **Step 4: Run the test.** Expected: PASS. Add the file to the `test` script in `package.json`.
- [ ] **Step 5: Commit** `git commit -m "Add the per-worker record of brief size, context and outcome"`

### Task 2: Record it in the gateway

**Files:**
- Modify: `src/conductor/briefs.ts` (export the section builders), `src/gateway.ts` (wiring only)
- Test: `test/measure-gateway.test.ts`

**Interfaces:**
- Consumes: Task 1's functions.
- Produces: `WorkerInfo.measure` filled in as a worker runs, saved with `saveWorker`.
- Produces, in `src/conductor/briefs.ts`: `export function rulesSection(rules: string[]): string | undefined` and `export function lessonsSection(lessons: string[]): string | undefined`, returning exactly the text `workerBrief` and `workflowBrief` already write for them. Both builders call these.

Where each value is set in `src/gateway.ts`:

| Value | Where |
|---|---|
| `measure.brief` | `requestWorker`, from the brief it builds. `task` is the task text plus the contract and any handover. A reviewer's brief (`rawBrief`) is all `task` in this task; Task 10 gives it a `rules` part. |
| `measure.peakContext` | the `update.kind === "usage"` branch of the worker update handler |
| `measure.sentBack` | `verifyThenDeliver`, where `fixRequest` is enqueued: `"accept"` when a condition is unmet, otherwise `"checks"` |
| `measure.checks` | `verifyThenDeliver`, where the verified report is delivered |
| `measure.reviews` | `recordReview`, on the worker under review, when a verdict is recorded |
| `measure.failure` | `failWorker`, from `classifyFailure` |
| `measure.handedOff` | `handoffWorker`, on the worker handed over |

- [ ] **Step 1: Write the failing tests** in `test/measure-gateway.test.ts`, with a gateway built as in `test/lessons.test.ts` and checks as in `test/verify.test.ts`:

```ts
test("a worker's brief sizes are recorded and add up", async () => {
  // one instruction rule, scope "all", text "Use Vitest"
  const info = gateway.listWorkers().find((w) => w.id === id)!;
  assert.equal(info.measure!.brief!.fixed + info.measure!.brief!.rules + info.measure!.brief!.notes + info.measure!.brief!.task, brief.length);
  assert.ok(info.measure!.brief!.rules >= "Use Vitest".length);
});
test("the largest context is kept", async () => {
  // the fake session reports usage { contextUsed: 500 } then { contextUsed: 200 }
  assert.equal(info.measure!.peakContext, 500);
});
test("a worker sent back once whose checks then pass is passed_after_fix", async () => {
  assert.equal(info.measure!.checks, "passed_after_fix");
  assert.equal(info.measure!.sentBack!.checks, 1);
});
test("a review verdict is recorded on the reviewed worker", async () => {
  assert.deepEqual(info.measure!.reviews, { rounds: 1, first: "approved", last: "approved" });
});
test("the record survives a restart", async () => {
  // shut the gateway down, start another on the same storage
  assert.equal(again.listWorkers().find((w) => w.id === id)!.measure!.checks, "passed_first");
});
```

- [ ] **Step 2: Run it.** Expected: FAIL, `measure` is undefined.
- [ ] **Step 3: Export the two section builders and wire the seven values.** Every change to `info.measure` goes through a Task 1 function and is followed by the `saveWorker` call that path already makes.
- [ ] **Step 4: Run** `node --import tsx --test test/measure-gateway.test.ts test/verify.test.ts test/review.test.ts test/lessons.test.ts`. Expected: PASS. Add the new file to `package.json`.
- [ ] **Step 5: Commit** `git commit -m "Record brief sizes, peak context and outcomes as workers run"`

### Task 3: Show it

**Files:**
- Create: `src/dashboard/outcomes.ts`, `gui/src/outcomes.ts`
- Modify: `src/core/types.ts`, `src/dashboard/service.ts`, `src/dashboard/tasks.ts`, `src/server/api.ts`, `gui/src/dashboard.tsx`, `docs/dashboard.md`, `docs/http-api.md`, `CHANGELOG.md`
- Test: `test/dashboard-outcomes.test.ts`, `test/gui-outcomes.test.ts`; extend `test/dashboard-api.test.ts`, `test/dashboard-tasks.test.ts`

**Interfaces:**
- Produces, in `src/core/types.ts`:

```ts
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
export interface TaskMeasure { briefChars: number; peakContext?: number; sentBack: number }
```

- `TaskSummary` gains `measure?: TaskMeasure`: the sum of its workers' brief sizes, the largest of their peaks, and the sum of their send-backs. Absent when none of its workers has a `measure`.
- `src/dashboard/outcomes.ts`: `export const SMALL_COUNT = 5; export function outcomeRows(workers: WorkerInfo[]): OutcomeRow[]`. Rows are sorted by `workers`, largest first, then by agent and model.
- `DashboardService.outcomes(): OutcomeRow[]`, and the route `GET /v1/dashboard/outcomes`.
- `gui/src/outcomes.ts`: `export function outcomeCells(row: OutcomeRow): { agent: string; model: string; workers: string; passedFirst: string; sentBack: string; approvedFirst: string; peak: string; cost: string }`. A share is written `"7 of 9"`, never a bare percentage; a share with nothing under it is `"–"`; `model` absent reads `"agent's default"`; `small` adds `" (few)"` to `workers`.

- [ ] **Step 1: Write the failing tests**

```ts
// test/dashboard-outcomes.test.ts
test("rows are by agent and model, and leave reviewers and open workers out", () => {
  const rows = outcomeRows([
    ended("kiro", undefined, { checks: "passed_first" }),
    ended("kiro", undefined, { checks: "passed_after_fix", sentBack: { checks: 1 } }),
    ended("codex", "gpt", { checks: "failed" }),
    { ...ended("kiro", undefined, {}), reviewOf: "w1" },
    { ...ended("kiro", undefined, {}), state: "running" },
  ]);
  assert.deepEqual(rows.map((r) => [r.agent, r.model, r.workers, r.checked, r.passedFirst, r.sentBack]), [
    ["kiro", undefined, 2, 2, 1, 1],
    ["codex", "gpt", 1, 1, 0, 0],
  ]);
});
test("fewer than five workers is small", () => {
  assert.equal(outcomeRows([ended("kiro", undefined, {})])[0]!.small, true);
  assert.equal(outcomeRows(Array.from({ length: 5 }, () => ended("kiro", undefined, {})))[0]!.small, false);
});
test("the median peak ignores workers that reported none", () => { /* peaks 100, 300, undefined -> 200 */ });
test("cost is summed per currency and never across currencies", () => { /* USD 1 + USD 2, EUR 1 -> [EUR 1, USD 3] */ });
test("not_checked workers are counted as workers and not as checked", () => { /* checked 0, passedFirst 0 */ });

// test/gui-outcomes.test.ts
test("shares are written as counts", () => {
  assert.equal(outcomeCells(row({ workers: 9, checked: 9, passedFirst: 7 })).passedFirst, "7 of 9");
  assert.equal(outcomeCells(row({ workers: 3, checked: 0 })).passedFirst, "–");
  assert.equal(outcomeCells(row({ workers: 3, small: true })).workers, "3 (few)");
  assert.equal(outcomeCells(row({ model: undefined })).model, "agent's default");
});
```

- [ ] **Step 2: Run both files.** Expected: FAIL, modules not found.
- [ ] **Step 3: Implement `outcomeRows`, `TaskMeasure` in `summariseTasks`, the service method and the route.** A worker is ended when its state is not open (`isOpen` in `src/gateway.ts` shows which states those are; move that predicate to `src/core/types.ts` if `outcomes.ts` cannot import it).
- [ ] **Step 4: Add to `test/dashboard-api.test.ts`:** `GET /v1/dashboard/outcomes` returns 200 and an array; and to `test/dashboard-tasks.test.ts`: a task's `measure` sums two workers.
- [ ] **Step 5: Add the GUI.** A section "How work turned out" on the Dashboard, below what is there, with one row per `OutcomeRow` through `outcomeCells`, and this line under it: "Agents get different work, so these rows are not like for like. Rows marked (few) rest on fewer than five workers." Each task row shows its `measure` when present. Fetch and refetch as the Dashboard's other summaries do.
- [ ] **Step 6: Docs.** `docs/dashboard.md`: the new section and what each column counts. `docs/http-api.md`: the route. `CHANGELOG.md`: one entry.
- [ ] **Step 7: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 8: Commit** `git commit -m "Show how work turned out by agent and model on the Dashboard"`

---

## Phase 1: The shape of a rule

### Task 4: `when`

**Files:**
- Create: `src/rules/when.ts`
- Modify: `src/core/types.ts`
- Test: `test/rules-when.test.ts`

**Interfaces:**
- Produces, in `src/core/types.ts`. `RuleRole`, `RuleWhen` and `RuleInput` are added in this task; the `Rule` type is shown as it will be after Task 5, which is the task that changes it:

```ts
export type RuleRole = "worker" | "reviewer" | "conductor";
export interface RuleWhen {
  roles?: RuleRole[];
  tags?: string[];
  phases?: string[];
  agents?: string[];
  paths?: string[];
  commands?: string[];
}
export interface Rule {
  id: string;
  title?: string;
  text: string;
  doc?: string;
  kind: "instruction" | "routing" | "lesson";
  when: RuleWhen;
  /** Derived from `when` by the store and written beside it for the release before this one. Nothing in this release decides by it. */
  scope: string;
  agent?: string;
  model?: string;
  createdAt: string;
  source?: "company";
}
/** What a caller gives to add or change a rule: a `when`, or an old scope string, or neither (every worker and reviewer). */
export type RuleInput = Omit<Rule, "id" | "createdAt" | "when" | "scope"> & { when?: RuleWhen; scope?: string };
```

- Produces, in `src/rules/when.ts`:

```ts
export interface RuleTarget {
  role: RuleRole;
  /** The agent family, as today's `agent:` scope compares it. */
  agent?: string;
  tags: string[];
  phase?: string;
  /** The workflow command, with or without its slash. */
  command?: string;
  /** Absent when the files are not known yet, or cannot be known. */
  changedFiles?: string[];
}
export const OLDER_IGNORES = "v2:only";
export function whenFromScope(scope: string): RuleWhen;
export function parseWhen(value: unknown): RuleWhen;
export function scopeForOlder(rule: Pick<Rule, "when">): string;
export function whenFits(when: RuleWhen, target: RuleTarget, options?: { ignoreRoles?: boolean }): "yes" | "no" | "paths";
```

- `whenFits` returns `"paths"` when every other field fits, the rule has `paths`, and `target.changedFiles` is absent. With `changedFiles` given, `paths` is matched with `globMatches` from `src/acceptance.ts` and the answer is `"yes"` or `"no"`.
- `roles` absent means worker and reviewer. `ignoreRoles` is for routing rules.
- Tags, phases, agents and commands are compared in lower case; a command is compared without its leading slashes.
- `parseWhen` lower-cases those four, strips slashes from commands, drops empty lists, and throws an `Error` naming the field when a value is not a list of non-empty strings, a role is unknown, or `value` is not an object.
- `scopeForOlder` returns `"all"` for an empty `when`; `"tag:x"`, `"phase:x"` or `"agent:x"` when `when` has exactly one of those three with exactly one entry, no `paths`, no `commands`, and `roles` absent or including `"worker"`; otherwise `OLDER_IGNORES`.

- [ ] **Step 1: Write the failing tests** in `test/rules-when.test.ts`

```ts
const worker = (over: Partial<RuleTarget> = {}): RuleTarget => ({ role: "worker", tags: [], ...over });
test("old scopes convert", () => {
  assert.deepEqual(whenFromScope("all"), {});
  assert.deepEqual(whenFromScope("tag:frontend"), { tags: ["frontend"] });
  assert.deepEqual(whenFromScope("phase:review"), { phases: ["review"] });
  assert.deepEqual(whenFromScope("agent:kiro"), { agents: ["kiro"] });
  assert.throws(() => whenFromScope("nonsense"), /invalid scope/);
});
test("every given field must fit, and any entry of a field is enough", () => {
  const when = { tags: ["frontend", "ui"], phases: ["implementation"] };
  assert.equal(whenFits(when, worker({ tags: ["UI"], phase: "implementation" })), "yes");
  assert.equal(whenFits(when, worker({ tags: ["ui"], phase: "review" })), "no");
  assert.equal(whenFits({}, worker()), "yes");
});
test("roles default to worker and reviewer", () => {
  assert.equal(whenFits({}, { role: "reviewer", tags: [] }), "yes");
  assert.equal(whenFits({}, { role: "conductor", tags: [] }), "no");
  assert.equal(whenFits({ roles: ["conductor"] }, worker()), "no");
  assert.equal(whenFits({ roles: ["conductor"] }, worker(), { ignoreRoles: true }), "yes");
});
test("a command fits with or without its slash, and never a worker with none", () => {
  assert.equal(whenFits({ commands: ["ai-sdlc"] }, worker({ command: "/AI-SDLC" })), "yes");
  assert.equal(whenFits({ commands: ["ai-sdlc"] }, worker()), "no");
});
test("paths wait for the changed files", () => {
  const when = { paths: ["gui/**"] };
  assert.equal(whenFits(when, worker()), "paths");
  assert.equal(whenFits(when, worker({ changedFiles: ["gui/src/App.tsx"] })), "yes");
  assert.equal(whenFits(when, worker({ changedFiles: ["src/x.ts"] })), "no");
  assert.equal(whenFits({ paths: ["gui/**"], tags: ["x"] }, worker()), "no");
});
test("what an older release is told", () => {
  assert.equal(scopeForOlder({ when: {} }), "all");
  assert.equal(scopeForOlder({ when: { tags: ["frontend"] } }), "tag:frontend");
  assert.equal(scopeForOlder({ when: { tags: ["a", "b"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { tags: ["a"], phases: ["review"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { paths: ["gui/**"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { roles: ["conductor"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { roles: ["reviewer"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { roles: ["worker", "reviewer"], tags: ["a"] } }), "tag:a");
});
test("a bad when is refused by name", () => {
  assert.throws(() => parseWhen("tag:x"), /when/);
  assert.throws(() => parseWhen({ tags: "frontend" }), /tags/);
  assert.throws(() => parseWhen({ roles: ["boss"] }), /roles/);
  assert.deepEqual(parseWhen({ tags: ["Frontend"], commands: ["/Review"], phases: [] }), { tags: ["frontend"], commands: ["review"] });
});
```

- [ ] **Step 2: Run it.** Expected: FAIL, module not found.
- [ ] **Step 3: Add `RuleRole`, `RuleWhen` and `RuleInput`, and implement `src/rules/when.ts`.** Move `parseScope` from `src/rules/store.ts` into it and re-export it from the store, so the two files do not import each other. Leave the `Rule` type's `when` for Task 5, so that everything still compiles here.
- [ ] **Step 4: Run the test** and `npm run typecheck`. Expected: PASS. Add the file to `package.json`.
- [ ] **Step 5: Commit** `git commit -m "Add the when of a rule and its matching"`

### Task 5: The store reads both formats

**Files:**
- Modify: `src/rules/store.ts`
- Test: `test/rules-store-v2.test.ts`; extend `test/lessons.test.ts`, `test/company-standards.test.ts`

**Interfaces:**
- Consumes: Task 4.
- Produces, on `RuleStore`:

```ts
/** Rules of this kind that fit now. A rule waiting on changed files is not among them. */
matching(target: RuleTarget, kind: Rule["kind"]): Rule[];
/** Instruction rules whose every field but `paths` fits: decided once the changed files are known. */
pathRules(target: RuleTarget): Rule[];
/** Problems found on load, one line each, for the gateway to log. */
readonly problems: string[];
```

- The constructor's second argument stays a list of fixed rules; each may carry `when` or an old `scope`.
- `add` and `update` take a `RuleInput`. `when` wins when both it and `scope` are given; an old `scope` is converted with `whenFromScope`. Every caller that passes `{ text, scope, kind }` today therefore still compiles and behaves as before; Task 6 moves them to `when`.
- Every rule the store holds has both `when` and `scope`, where `scope` is `scopeForOlder(rule)`.
- They throw when `text` is over 4,000 characters (400 for a lesson), when `title` is over 80 characters, and they store `title` with every run of whitespace turned into one space.
- `matching` passes `ignoreRoles: true` for `kind: "routing"`.
- On load: an entry with `when` is read with `parseWhen`; an entry with only `scope` is converted with `whenFromScope`; an entry with neither, or whose `when` or `scope` is refused, is skipped and a line is pushed to `problems` naming its id. Every other field of an entry, known or not, is kept as it is.
- On save: `{ "version": 2, "rules": [...] }`, each rule written with its `scope` beside its `when`.
- The file is not rewritten on load.

- [ ] **Step 1: Write the failing tests** in `test/rules-store-v2.test.ts`

```ts
test("an old file is read, and rewritten only on the first save", async () => {
  write({ rules: [{ id: "a1", text: "Use Vitest", scope: "tag:frontend", kind: "instruction", createdAt: "2026-01-01T00:00:00.000Z" }] });
  const store = new RuleStore(file); await store.load();
  assert.deepEqual(store.list()[0]!.when, { tags: ["frontend"] });
  assert.equal(JSON.parse(readFileSync(file, "utf8")).version, undefined);
  await store.add({ text: "x", kind: "instruction", when: {} });
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.version, 2);
  assert.deepEqual([saved.rules[0].scope, saved.rules[0].when], ["tag:frontend", { tags: ["frontend"] }]);
});
test("a rule an older release cannot express is written so that it ignores it", async () => {
  await store.add({ text: "x", kind: "instruction", when: { roles: ["conductor"] } });
  assert.equal(JSON.parse(readFileSync(file, "utf8")).rules.at(-1).scope, "v2:only");
});
test("a file with when and no version is read as the new format", async () => {
  write({ rules: [{ id: "a1", text: "x", scope: "v2:only", when: { paths: ["gui/**"] }, kind: "instruction", createdAt: "…" }] });
  assert.deepEqual(loaded.list()[0]!.when, { paths: ["gui/**"] });
});
test("fields this version does not know are kept through a save", async () => {
  write({ version: 2, rules: [{ id: "a1", text: "x", when: {}, kind: "instruction", createdAt: "…", from: { path: ".kiro/steering/ui.md", hash: "abc" } }] });
  await loaded.add({ text: "y", kind: "instruction", when: {} });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).rules[0].from, { path: ".kiro/steering/ui.md", hash: "abc" });
});
test("a broken rule is skipped and named, and the rest load", async () => {
  write({ rules: [{ id: "bad1", text: "x", kind: "instruction" }, { id: "bad2", text: "x", when: "tag:x", kind: "instruction" }, { id: "ok", text: "x", scope: "all", kind: "instruction" }] });
  assert.deepEqual(loaded.list().map((r) => r.id), ["ok"]);
  assert.match(loaded.problems.join("\n"), /bad1/); assert.match(loaded.problems.join("\n"), /bad2/);
});
test("a path rule is not matching until the files are known", async () => {
  await store.add({ text: "x", kind: "instruction", when: { paths: ["gui/**"] } });
  assert.equal(store.matching({ role: "worker", tags: [] }, "instruction").length, 0);
  assert.equal(store.pathRules({ role: "worker", tags: [] }).length, 1);
  assert.equal(store.matching({ role: "worker", tags: [], changedFiles: ["gui/a.ts"] }, "instruction").length, 1);
});
test("a routing rule fits whatever its roles", async () => { /* roles ["conductor"], kind routing -> matching(worker target, "routing").length === 1 */ });
test("limits", async () => {
  await assert.rejects(store.add({ text: "x".repeat(4001), kind: "instruction", when: {} }), /4,000/);
  await assert.rejects(store.add({ text: "x", title: "t".repeat(81), kind: "instruction", when: {} }), /80/);
  assert.equal((await store.add({ text: "x", title: "UI\n style", kind: "instruction", when: {} })).title, "UI style");
});
```

- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Add `when` to the `Rule` type and implement.** Replace `ruleMatches` with `whenFits`. `src/gateway.ts` passes a target with `role: "worker"` where it calls `matching` today, and logs each line of `problems` after `load`. Nothing else in the gateway changes in this task.
- [ ] **Step 4: Extend the existing tests.** `test/lessons.test.ts`: a kept lesson with `applies_to: "frontend"` is stored with `when: { tags: ["frontend"] }` and reaches the same workers as before. `test/company-standards.test.ts`: a company rule given with `scope` and one given with `when` are both listed first and both refuse removal.
- [ ] **Step 5: Run** the three test files and `npm run typecheck`. Expected: PASS. Add the new file to `package.json`.
- [ ] **Step 6: Commit** `git commit -m "Read both rules formats and write the new one"`

### Task 6: Every way a rule comes in

**Files:**
- Create: `src/core/rule-label.ts`
- Modify: `src/gateway.ts` (`rule_set`, `describeRule`, `proposeLesson`, the agent-card rule at the `rule_add` for a chosen agent, routing in `requestWorker` and `startReview`), `src/mcp/server.ts`, `src/mcp/headless.ts`, `src/server/api.ts` (`ruleBody`), `src/server/settings.ts` (`readRule`, `StandardRule`), `src/conductor/briefs.ts` (the conductor's "Standing rules" paragraph)
- Modify: `docs/rules-and-lessons.md`, `docs/http-api.md`, `docs/hosted-mode.md`, `CHANGELOG.md`
- Test: extend `test/m4.test.ts` or the file that covers `rule_set` today, `test/server-settings.test.ts`, `test/headless-mcp.test.ts`, `test/multi-agent.test.ts`

**Interfaces:**
- Consumes: Tasks 4 and 5.
- Produces: one shared reader, `export function ruleInput(body: Record<string, unknown>): RuleInput` in `src/rules/when.ts`, used by the tool, the API and the settings file. It takes `text`, `kind`, `title?`, `doc?`, `agent?`, `model?` and either `when` (an object) or `scope` (an old string), and always returns a `when`: the given one, the converted scope, or `{}`. It throws an `Error` naming the field at fault. `doc` is checked with `parseDoc` from Task 8; until Task 8 lands it is accepted as any non-empty string.
- The `rule_set` tool's schema, in both `src/mcp/server.ts` and `src/mcp/headless.ts`: `scope` becomes optional, and `when` (an object with the six optional lists), `title` and `doc` are added, each with a one-line description. Its description gains: "A rule can be for workers, reviewers or you (when.roles), for work under a workflow command (when.commands), and for files (when.paths)."
- `describeRule` writes one line for `when`: `"Applies to: every worker and reviewer"` for an empty `when`, otherwise the given fields in the order roles, tags, phases, agents, paths, commands, such as `"Applies to: reviewer; tags frontend, ui; files gui/**"`. It names the title and the `doc` when present. The line comes from `whenSummary(when: RuleWhen): string` in a new file, `src/core/rule-label.ts`, which imports nothing from Node so that the GUI can use it too, as `src/core/commands.ts` is shared. Task 7 uses it.
- Routing in `requestWorker` builds its target with `role: "worker"` and `command` set to the command the request names. A command that only the chosen profile's `entry` supplies cannot route, because the profile is not chosen yet; say so in `docs/rules-and-lessons.md`.

- [ ] **Step 1: Write the failing tests**

```ts
test("rule_set takes a when, a title and a doc, and the card says where it applies", async () => {
  await gateway.handleTool(conductor, "rule_set", { text: "Use Tailwind", kind: "instruction", title: "UI style", when: { paths: ["gui/**"], roles: ["worker", "reviewer"] } });
  assert.match(gateway.listCards()[0]!.body, /UI style/);
  assert.match(gateway.listCards()[0]!.body, /Applies to: worker, reviewer; files gui\/\*\*/);
});
test("rule_set still takes an old scope", async () => { /* scope "tag:frontend" -> saved when { tags: ["frontend"] } */ });
test("a routing rule with tags and a phase routes only work with both", async () => {
  // when { tags: ["frontend"], phases: ["implementation"] }, agent "beta"
  // worker with tags ["frontend"], phase "implementation" -> profile "beta"; phase "analysis" -> default profile
});
test("a routing rule for a command routes a worker started on it", async () => { /* when { commands: ["review"] } */ });
test("POST /v1/rules accepts when, and refuses a bad one with 400 naming the field", async () => { /* { when: { tags: "x" } } -> 400, /tags/ */ });
test("a company rule may be given with when", async () => { /* test/server-settings.test.ts */ });
test("the headless conductor's rule_set has the same fields", async () => { /* test/headless-mcp.test.ts */ });
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `ruleInput` and `whenSummary`, and use them at each entry point.** Update the conductor brief's `rule_set` line to: `rule_set(text, kind, when?, title?, doc?, agent?, model?)`, with one sentence each on `when.roles`, `when.paths` and `when.commands`, and keep the sentence that scope strings still work.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Docs.** `docs/rules-and-lessons.md`: replace "Rule scopes" with the `when` fields and the spec's "What you can now say" table; say old scope strings still work. `docs/http-api.md`: the new body. `docs/hosted-mode.md`: company rules with `when`. `CHANGELOG.md`: the format change and that the release before this one ignores rules it cannot express.
- [ ] **Step 6: Commit** `git commit -m "Take when, title and doc wherever a rule comes in"`

### Task 7: The Rules form

**Files:**
- Modify: `gui/src/rules.ts`, `gui/src/App.tsx` (`Rules`, `RuleForm`)
- Test: extend `test/gui-rules.test.ts`

**Interfaces:**
- Consumes: `whenSummary` from `src/core/rule-label.ts` (Task 6).
- Produces, in `gui/src/rules.ts`:

```ts
export function ruleLabel(rule: Rule): string;      // whenSummary's text, then the routing, lesson and company parts as today
export function listField(text: string): string[];  // "a, b ,, c" -> ["a", "b", "c"]
export function whenFromForm(form: { roles: RuleRole[]; tags: string; phases: string; agents: string; paths: string; commands: string }): RuleWhen;
```

- `whenFromForm` leaves out empty lists, and leaves out `roles` when it is exactly worker and reviewer.

- [ ] **Step 1: Write the failing tests**

```ts
test("the label says where a rule applies", () => {
  assert.equal(ruleLabel(rule({ when: {} })), "Applies to: every worker and reviewer");
  assert.equal(ruleLabel(rule({ when: { tags: ["frontend"] }, kind: "routing", agent: "codex" })), "Applies to: tags frontend · routes to codex");
});
test("a form's fields become a when", () => {
  assert.deepEqual(whenFromForm({ roles: ["worker", "reviewer"], tags: "frontend, ui", phases: "", agents: "", paths: "gui/**", commands: "" }), { tags: ["frontend", "ui"], paths: ["gui/**"] });
  assert.deepEqual(whenFromForm({ roles: ["conductor"], tags: "", phases: "", agents: "", paths: "", commands: "/review" }), { roles: ["conductor"], commands: ["/review"] });
});
```

- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement the helpers and the form.** The form has: a title input; the text as a `textarea`; a file input labelled "Read this file as the rule's full text (optional)"; three checkboxes "Workers", "Reviewers", "The conductor"; and five comma-separated inputs labelled "Tags", "Phases", "Agents", "Files (globs)", "Workflow commands". Routing keeps its agent and model inputs. The list shows a rule's title above its text when it has one.
- [ ] **Step 4: Run** `node --import tsx --test test/gui-rules.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Let the Rules screen set a title, a file and where a rule applies"`

---

## Phase 2: Where a rule reaches

### Task 8: Reading a rule and its file

**Files:**
- Create: `src/rules/doc.ts`
- Modify: `src/core/types.ts` (`WorkerInfo.rulesRead?: string[]`), `src/gateway.ts` (`handleTool`), `src/mcp/server.ts` (register `rule_read` for workers), `src/conductor/briefs.ts` (the worker's tool list), `src/rules/when.ts` (`ruleInput` now calls `parseDoc`)
- Test: `test/rules-doc.test.ts`

**Interfaces:**
- Consumes: `fileAtBase(projectRoot, worker, path)` from `src/git/changes.ts`; `noteCall` from Task 1.
- Produces, in `src/rules/doc.ts`:

```ts
export const DOC_LIMIT = 20_000;
/** A relative path with forward slashes, no "..", not absolute, not empty. Throws naming what is wrong. */
export function parseDoc(doc: string): string;
export interface DocText { content: string; truncated: boolean; from: "base" | "project" }
/**
 * The file as it was at the commit the worker's branch started from, else the project folder's copy.
 * Undefined when neither has it as a regular file inside the project.
 */
export async function readRuleDoc(projectRoot: string, worker: Pick<WorkerInfo, "cwd" | "branch" | "baseCommit" | "isolated"> | undefined, doc: string): Promise<DocText | undefined>;
export function ruleName(rule: Pick<Rule, "id" | "title">): string;   // the title, else the id
/** By id first, then by title without regard to case. Throws when nothing matches, or when a title matches more than one, listing their ids. */
export function findRule(rules: Rule[], name: string): Rule;
```

- The project folder's copy is refused when its real path is outside the project's real path.
- The worker tool `rule_read(rule: string)` returns `{ rule: ruleName, text, doc?: { path, content, truncated } }`, or, when the `doc` cannot be read, `{ rule, text, doc: { path, missing: true } }` with a `message` saying the file was not found and to carry on with `text`.
- A reviewer's `rule_read` reads at the base of the worker it reviews (`info.reviewOf`), not its own.
- Each successful call adds the rule's id to `info.rulesRead` (no repeats), counts through `noteCall(…, "rule_read")`, and saves the worker. A call whose `doc` was missing still counts as read.

- [ ] **Step 1: Write the failing tests** in `test/rules-doc.test.ts`, in a temporary git repository with `docs/style.md` committed

```ts
test("a doc path must stay inside the project", () => {
  for (const bad of ["", "/etc/passwd", "../x.md", "docs/../../x.md", "C:\\x.md"]) assert.throws(() => parseDoc(bad));
  assert.equal(parseDoc("docs\\style.md"), "docs/style.md");
});
test("the copy from the worker's base wins over its own edit", async () => {
  // the worker's worktree has docs/style.md rewritten to "EDITED"
  const got = await readRuleDoc(repo, workerInfo, "docs/style.md");
  assert.deepEqual([got!.content, got!.from], ["original\n", "base"]);
});
test("a file not committed yet is read from the project folder", async () => {
  writeFileSync(join(repo, "docs/new.md"), "fresh");
  assert.deepEqual([(await readRuleDoc(repo, workerInfo, "docs/new.md"))!.content, (await readRuleDoc(repo, workerInfo, "docs/new.md"))!.from], ["fresh", "project"]);
});
test("a long file is cut and says so", async () => {
  const got = await readRuleDoc(repo, undefined, "docs/long.md");   // 25,000 characters
  assert.deepEqual([got!.content.length, got!.truncated], [20_000, true]);
});
test("a missing file, a folder and a symlink out of the project are all undefined", async () => {
  assert.equal(await readRuleDoc(repo, undefined, "docs/nope.md"), undefined);
  assert.equal(await readRuleDoc(repo, undefined, "docs"), undefined);
  assert.equal(await readRuleDoc(repo, undefined, "docs/escape.md"), undefined);   // symlink to a file outside repo
});
test("a rule is found by id, then by title, and a shared title is refused with both ids", () => {
  assert.equal(findRule(rules, "a1").id, "a1");
  assert.equal(findRule(rules, "ui STYLE").id, "a1");
  assert.throws(() => findRule([...rules, { ...rules[0]!, id: "b2" }], "UI style"), /a1.*b2/);
  assert.throws(() => findRule(rules, "nope"), /no rule/);
});
test("rule_read gives the text and the file, and is remembered", async () => {
  const got = await gateway.handleTool({ role: "worker", workerId: id }, "rule_read", { rule: "UI style" }) as any;
  assert.equal(got.doc.content, "original\n");
  assert.deepEqual(gateway.listWorkers().find((w) => w.id === id)!.rulesRead, [ruleId]);
  assert.equal(gateway.listWorkers().find((w) => w.id === id)!.measure!.calls!.rule_read, 1);
});
test("rule_read on a rule whose file is gone still answers and counts as read", async () => { /* doc: { path, missing: true }, rulesRead has the id */ });
```

- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.** Add this line to the worker's tool list in `workerBrief` and `workflowBrief`: `- rule_read(rule): read one of the human's standing rules in full when your brief names it.`
- [ ] **Step 4: Run** the test file and `test/lessons.test.ts` (its brief assertions). Expected: PASS. Add the new file to `package.json`.
- [ ] **Step 5: Commit** `git commit -m "Add rule_read and the reading of a rule's file"`

### Task 9: What a worker's brief says, and the check at done

**Files:**
- Create: `src/rules/deliver.ts`
- Modify: `src/core/types.ts` (`AgentProfile.loads?: string[]`, `WorkerInfo.rulesPointed?: string[]`, `WorkerInfo.ruleSentBack?: boolean`), `src/config.ts` (profile parsing), `src/gateway.ts` (`requestWorker`, `verifyThenDeliver`), `src/conductor/briefs.ts` (`BriefExtras.rules` becomes the section text)
- Modify: `docs/agents-and-models.md`, `docs/rules-and-lessons.md`, `docs/configuration.md`, `CHANGELOG.md`
- Test: `test/rules-deliver.test.ts`, `test/rules-reach.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 5 and 8; `noteSentBack` from Task 1; `globMatches` from `src/acceptance.ts`.
- Produces, in `src/rules/deliver.ts`:

```ts
export const SHORT_PATH_RULE = 300;
export type Delivery =
  | { rule: Rule; how: "full" }
  | { rule: Rule; how: "inline" }                       // a short path rule, written out with its condition
  | { rule: Rule; how: "pointer"; loaded: boolean };    // named; read with rule_read
export interface DeliveryContext { loads: string[]; exists(path: string): boolean }
export function planDelivery(fitting: Rule[], pathRules: Rule[], ctx: DeliveryContext): Delivery[];
export function deliveryLine(d: Delivery): string;
export function workerRulesSection(deliveries: Delivery[]): string | undefined;
/** The pointed-at path rules a worker never read whose paths match what it changed. */
export function unreadPathRules(pointed: Rule[], read: string[], changedFiles: string[]): Rule[];
export function ruleFixRequest(rules: Array<{ rule: Rule; doc?: DocText }>): string;
/** Rules whose `doc` is among the changed files. */
export function rulesWithChangedDoc(rules: Rule[], changedFiles: string[]): Rule[];
```

- `planDelivery`: a fitting rule with no `doc` is `full`; a path rule with no `doc` and `text` of at most 300 characters is `inline`; any rule with a `doc`, and any longer path rule, is `pointer`. `loaded` is true when the rule has a `doc`, the `doc` matches one of `ctx.loads`, and `ctx.exists(doc)`.
- The lines, exactly (globs joined with `, ` and each in backticks; `NAME` is `ruleName`):

| Delivery | Line |
|---|---|
| `full` | `- TEXT` |
| `inline` | ``- For files matching `gui/**`: TEXT`` |
| `pointer`, with paths | ``- Before changing files matching `gui/**`, read the rule 'NAME' with rule_read.`` |
| `pointer`, no paths | `- Read the rule 'NAME' with rule_read before you start.` |
| `pointer`, loaded | ``- Your agent normally loads `DOC` by itself. If you do not already have it, read the rule 'NAME' with rule_read.`` |

- `workerRulesSection` is `Standing rules from the human. Follow them:` and the lines, or undefined when there are none.
- `ctx.exists` is checked in the worker's working directory, so it is called after the workspace is prepared.
- `info.rulesPointed` holds the ids of `pointer` deliveries that have `paths` and are not `loaded`.
- At done, in `verifyThenDeliver`, after the checks' own send-back has not fired: when the worker is open, `info.ruleSentBack` is not set, and `unreadPathRules` returns any, set `info.ruleSentBack`, count `noteSentBack(…, "rule")`, enqueue `ruleFixRequest`, log `tacet: changed files match a rule the worker did not read (NAMES); sent back once`, and return without delivering. When the changed files are not known (`changedFiles` undefined in `runChecks`), skip this.
- When the changed files include a rule's `doc`, the delivered summary gains, per rule: ``[Tacet] This worker changed `DOC`, the file behind the rule 'NAME'. The change applies to later workers once it is merged.``
- `ruleFixRequest` begins: `Tacet: your changes touch files that a standing rule of the human's covers, and you had not read it. Bring your changes into line with it, then report again.` and then gives each rule's name, text, and file content when it has one.
- `AgentProfile.loads`: globs relative to the project. Parsed like `tags`. Absent means nothing is treated as loaded.

**Built-in `loads` lists.** The spec forbids shipping a list that was not confirmed. For each of `kiro`, `claude-code` and `codex`: read the agent's own documentation for which project files it loads unasked, then confirm in one real session by committing a marker file at such a path and asking the agent, with no other prompt, to quote it. Add a built-in list only for an agent confirmed both ways. For every other agent leave `loads` out, and list it under "Not confirmed" in `docs/agents-and-models.md` with what remains to be checked. If no logged-in agent is available where this plan is run, ship no built-in lists and say so in the task's report.

- [ ] **Step 1: Write the failing tests** in `test/rules-deliver.test.ts`

```ts
const ctx = (loads: string[] = [], present: string[] = []): DeliveryContext => ({ loads, exists: (p) => present.includes(p) });
test("each kind of rule gets its line", () => {
  const lines = planDelivery(
    [rule({ text: "Use Vitest" }), rule({ title: "UI style", doc: "docs/ui.md" })],
    [rule({ text: "No inline styles", when: { paths: ["gui/**", "**/*.css"] } }), rule({ id: "long1", text: "x".repeat(301), when: { paths: ["gui/**"] } })],
    ctx(),
  ).map(deliveryLine);
  assert.deepEqual(lines, [
    "- Use Vitest",
    "- Read the rule 'UI style' with rule_read before you start.",
    "- For files matching `gui/**`, `**/*.css`: No inline styles",
    "- Before changing files matching `gui/**`, read the rule 'long1' with rule_read.",
  ]);
});
test("a file the agent loads by itself is named, not withheld", () => {
  const [d] = planDelivery([rule({ title: "UI style", doc: ".kiro/steering/ui.md" })], [], ctx([".kiro/steering/**"], [".kiro/steering/ui.md"]));
  assert.equal(deliveryLine(d!), "- Your agent normally loads `.kiro/steering/ui.md` by itself. If you do not already have it, read the rule 'UI style' with rule_read.");
});
test("a file that is not in the worker's folder is not treated as loaded", () => {
  const [d] = planDelivery([rule({ title: "UI style", doc: ".kiro/steering/ui.md" })], [], ctx([".kiro/steering/**"], []));
  assert.deepEqual([d!.how, (d as any).loaded], ["pointer", false]);
});
test("a rule whose words are in text is always delivered", () => { /* loads matches nothing without a doc: how "full" */ });
test("unread path rules are those whose paths match the changed files", () => {
  assert.deepEqual(unreadPathRules([a, b], [a.id], ["gui/x.ts"]).map((r) => r.id), [b.id]);   // both have paths gui/**
  assert.deepEqual(unreadPathRules([b], [], ["src/x.ts"]), []);
});
test("rules whose file was changed", () => { /* doc "docs/ui.md", changed ["docs/ui.md"] -> that rule */ });
```

and in `test/rules-reach.test.ts`, against a gateway:

```ts
test("a path rule reaches a worker whatever its tags", async () => { /* brief contains the inline line */ });
test("a worker that changed matching files without reading the rule is sent back once, with the rule", async () => {
  // rule: title "UI style", doc "docs/ui.md", when { paths: ["gui/**"] }; the fake session writes gui/a.ts and reports done
  assert.match(session.prompts[1]!, /you had not read it/);
  assert.match(session.prompts[1]!, /UI style/);
  // it reports done again without reading: the report is delivered, and it is not sent back a second time
  assert.equal(session.prompts.length, 2);
  assert.equal(info.measure!.sentBack!.rule, 1);
});
test("a worker that read the rule is not sent back", async () => {});
test("a rule treated as loaded is never a reason to send back", async () => { /* profile loads [".kiro/steering/**"], file committed */ });
test("a worker that shares the main checkout is not sent back and does not loop", async () => { /* started with cwd, no branch */ });
test("a report on work that changed a rule's file says so", async () => {
  assert.match(report.summary, /\[Tacet\] This worker changed `docs\/ui.md`, the file behind the rule 'UI style'/);
});
test("a handed-over worker may be sent back once of its own", async () => {});
```

- [ ] **Step 2: Run both.** Expected: FAIL.
- [ ] **Step 3: Implement `src/rules/deliver.ts`, the `loads` field, and the wiring.** In `requestWorker`, build the deliveries after the workspace exists and pass `workerRulesSection`'s text as the brief's rules part; the `measure.brief.rules` size from Task 2 is that text's length.
- [ ] **Step 4: Do the built-in `loads` check** described above, and record in the commit message which agents were confirmed and how.
- [ ] **Step 5: Run** `npm test` and `npm run typecheck`. Expected: PASS. Add both new files to `package.json`.
- [ ] **Step 6: Docs.** `docs/agents-and-models.md`: the `loads` field in the profile table, what it does, the confirmed and not-confirmed lists. `docs/rules-and-lessons.md`: how a path rule and a rule with a file reach a worker, and the send-back. `docs/configuration.md`: `loads`. `CHANGELOG.md`.
- [ ] **Step 7: Commit** `git commit -m "Deliver rules by file path and send a worker back once for one it did not read"`

### Task 10: Reviewers

**Files:**
- Modify: `src/rules/deliver.ts`, `src/conductor/briefs.ts` (`reviewBrief`), `src/gateway.ts` (`startReview`, `requestWorker`)
- Modify: `docs/workers.md`, `docs/rules-and-lessons.md`
- Test: extend `test/review.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 5, 8 and 9.
- Produces, in `src/rules/deliver.ts`: `export function reviewerRulesSection(deliveries: Delivery[], changedDocs: Rule[]): string | undefined`. Its heading is exactly `The human's standing rules. A change that breaks one is a finding; name the rule.` A rule without a `doc` is given in full, with its `For files matching …:` condition when it has paths; a rule with a `doc` uses the `pointer` lines of Task 9 with "before you start" replaced by "before you judge the work". For each rule in `changedDocs` it adds: `This work changes the file behind the rule 'NAME'. Say so in your findings.`
- `reviewBrief`'s extras gain `rules?: string`, placed after the contract.
- `StartWorkerRequest` gains `briefFor?: (profile: AgentProfile) => string`. When given, `requestWorker` calls it once the profile is chosen and uses the result in place of `brief`. `startReview` uses it, because a reviewer's rules depend on the reviewer's own agent.
- The reviewer's target: `role: "reviewer"`, `agent` the reviewer's agent, and `tags`, `phase`, `command` and `changedFiles` those of the worker under review. `ctx.exists` is checked in the reviewed worker's folder.
- `measure.brief` for a reviewer: `rules` is the section's length and the rest is `task`.

- [ ] **Step 1: Write the failing tests** in `test/review.test.ts`

```ts
test("a reviewer is told the rules that fit the work it reviews", async () => {
  // rules: "Flag any new dependency" when { roles: ["reviewer"] }; "No inline styles" when { paths: ["gui/**"] };
  //        "Only for backend" when { tags: ["backend"] }; "For you" when { roles: ["conductor"] }
  // the reviewed worker has tags ["frontend"] and changed gui/a.ts
  assert.match(brief, /The human's standing rules\. A change that breaks one is a finding; name the rule\./);
  assert.match(brief, /Flag any new dependency/);
  assert.match(brief, /For files matching `gui\/\*\*`: No inline styles/);
  assert.doesNotMatch(brief, /Only for backend|For you/);
});
test("a rule with a file is named for the reviewer, and read from the reviewed worker's base", async () => {
  // the reviewed work rewrote docs/ui.md
  assert.match(brief, /read the rule 'UI style' with rule_read before you judge the work/);
  assert.match(brief, /This work changes the file behind the rule 'UI style'\. Say so in your findings\./);
  const got = await gateway.handleTool({ role: "worker", workerId: reviewerId }, "rule_read", { rule: "UI style" }) as any;
  assert.equal(got.doc.content, "original\n");
});
test("a worker-only rule is not given to a reviewer", async () => { /* when { roles: ["worker"] } */ });
test("a review with no fitting rules has no rules section", async () => {});
```

- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node --import tsx --test test/review.test.ts test/rules-reach.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Docs.** `docs/workers.md` (the review section) and `docs/rules-and-lessons.md`: reviewers are told the rules; work is judged against a rule's file as it stood before the work.
- [ ] **Step 6: Commit** `git commit -m "Tell reviewers the standing rules that fit the work"`

### Task 11: The conductor

**Files:**
- Create: `src/rules/conductor.ts`
- Modify: `src/conductor/briefs.ts` (`composeTurn`, the brief's rules paragraph), `src/conductor/snapshot.ts` (`SnapshotData.rules`), `src/gateway.ts` (`workflowNote`, `worker_start`'s result, `conductorSnapshot`, `addRule`, `removeRule`, `updateRule`), `src/headless/conductor.ts` (`status`)
- Modify: `docs/rules-and-lessons.md`, `docs/architecture.md`, `docs/hosted-mode.md`, `CHANGELOG.md`
- Test: `test/rules-conductor.test.ts`; extend `test/rollover.test.ts`, `test/workflow.test.ts`, `test/headless-mcp.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 5 and 8 (`readRuleDoc` with no worker reads the project folder; `DOC_LIMIT`).
- Produces, in `src/rules/conductor.ts`:

```ts
/** Instruction rules for the conductor that are tied to no command. */
export function standingConductorRules(rules: Rule[]): Rule[];
/** Instruction rules for the conductor tied to this command, with or without its slash. */
export function commandConductorRules(rules: Rule[], command: string): Rule[];
/** One block per rule: its name, its text, and its file's content when it has one. A cut file says it was cut. */
export function conductorRulesText(rules: Array<{ rule: Rule; doc?: DocText }>): string;
```

- A conductor rule is an instruction rule whose `roles` include `"conductor"`. Its tags, phases, agents and paths are ignored.
- Where the text goes:

| Moment | Where |
|---|---|
| The conductor's first turn | after `CONDUCTOR_BRIEF`, under `Standing rules from the human for you. Follow them:`. `composeTurn` gains a third argument, `rules?: string`. |
| After a rollover, a restart or `/clear` | `SnapshotData.rules`, written first after the snapshot's opening line. It is never among what is dropped to fit the limit. It holds the standing rules, and the command rules for every command an open worker was started on. |
| A standing conductor rule is added, changed or removed mid-conversation | a `[tacet]` line: `A standing rule for you was added: NAME`, then its text; or `A standing rule for you was removed: NAME`. |
| The human's message starts with a workflow | appended to the note `workflowNote` already returns: `The human's rules for /COMMAND:` and the text. |
| `worker_start` starts a worker on a command | the result gains `rules_for_this_workflow: string`, whether the conductor passed the command or the profile's `entry` supplied it. Left out when there are none. |
| A headless gateway | `status()` gains `rules: string` with the standing rules' text, left out when there are none. `worker_start` is as above. |

- [ ] **Step 1: Write the failing tests**

```ts
// test/rules-conductor.test.ts
test("standing and command rules are told apart", () => {
  assert.deepEqual(standingConductorRules(rules).map((r) => r.id), ["always"]);
  assert.deepEqual(commandConductorRules(rules, "/AI-SDLC").map((r) => r.id), ["sdlc"]);
  // a rule with roles ["worker"] and one of kind "routing" with roles ["conductor"] are in neither
});
test("a rule's file is given, and a cut one says so", () => {
  const text = conductorRulesText([{ rule: withDoc, doc: { content: "x".repeat(20_000), truncated: true, from: "project" } }]);
  assert.match(text, /UI style/); assert.match(text, /cut/i);
});
test("the conductor's first turn carries its standing rules", async () => {
  // rule "Always have changes reviewed before merging", when { roles: ["conductor"] }
  assert.match(conductorSession.prompts[0]!, /Standing rules from the human for you\. Follow them:[\s\S]*Always have changes reviewed/);
});
test("a rule added mid-conversation reaches the conductor on a tacet line", async () => {
  assert.match(conductorSession.prompts.at(-1)!, /\[tacet\] A standing rule for you was added:/);
});
test("a worker-only rule never reaches the conductor", async () => {});
test("typing a workflow brings that workflow's rules", async () => {
  // rule when { roles: ["conductor"], commands: ["review"] }; the human sends "/review the payments change"
  assert.match(conductorSession.prompts.at(-1)!, /The human's rules for \/review:/);
});
test("worker_start on that command returns the rules, also when the profile's entry supplied it", async () => {
  assert.match(result.rules_for_this_workflow, /offer a pull request/);
});

// test/rollover.test.ts
test("a snapshot keeps the conductor's rules when it is over its limit", async () => {
  // 40 ledger tasks with long notes, one conductor rule
  assert.match(snapshot, /Always have changes reviewed/);
  assert.ok(snapshot.indexOf("Always have changes reviewed") < snapshot.indexOf("Tasks in your ledger"));
});
test("a snapshot carries the rules of an open worker's workflow", async () => {});

// test/headless-mcp.test.ts
test("tacet_status carries the conductor's standing rules", async () => {});
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Replace the conductor brief's sentence "You never need to repeat rules in a brief. Tacet adds matching rules to every worker's brief itself." with: "You never need to repeat rules in a brief or to a reviewer. Tacet gives matching rules to every worker and reviewer itself. Rules for you arrive under 'Standing rules from the human for you', and a workflow's rules arrive when it is run."
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS. Add the new file to `package.json`.
- [ ] **Step 5: Docs.** `docs/rules-and-lessons.md`: rules for the conductor, and rules tied to a workflow command. `docs/architecture.md`: where rules are applied. `docs/hosted-mode.md`: a headless conductor reads them from `tacet_status`. `CHANGELOG.md`.
- [ ] **Step 6: Commit** `git commit -m "Give the conductor its own standing rules and a workflow's rules"`

### Task 12: Run it for real

**Files:**
- Modify: nothing unless a step fails.

- [ ] **Step 1:** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 2:** `npm run build`. Expected: the GUI and the package build.
- [ ] **Step 3:** In a scratch git repository, with the mock agent the tests use or a real agent if one is logged in, start Tacet, and on the Rules screen add: a rule with a title, a file and `Files (globs)`; a rule for the conductor. Start a worker that changes a matching file. Confirm by eye: the brief names the rule; the worker is sent back once if it did not read it; the Dashboard's "How work turned out" shows a row; `.tacet/rules.json` holds `"version": 2` and a `scope` beside each `when`.
- [ ] **Step 4:** Copy that `.tacet/rules.json` into a checkout of the commit before this plan's first, and start a worker there. Expected: it starts, applies the rules with an old scope, and ignores the rest.
- [ ] **Step 5:** Report what was seen, including anything that could not be run and why.
