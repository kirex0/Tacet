# Agent Track Record Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In `auto` mode Tacet gives work to the agent with the best record at that kind of work; until there are enough results the conductor chooses.

**Architecture:** All counting, choosing and wording is in one pure module over `WorkerInfo[]`. The gateway passes it the agents already allowed and stores the choice on the worker. Nothing new is persisted: the record is worked out from the stored workers.

**Tech Stack:** TypeScript, Node 22.13+, `node:test`, zod, React (web GUI), Ink (terminal). No new dependencies.

**Spec:** `design/2026-12-31-agent-track-record.md`

## Global Constraints

- Kinds: `frontend`, `backend`, `tests`, `docs`, `bugfix`, `refactor`.
- Enough: 5 counted results. Window: latest 30 per profile and kind. Margin: 20 percentage points, inclusive. Another try: every 10th job decided from the record. Stuck: 10 starts without 5 results. Pick reason: at most 120 characters.
- Limit wait: 15 minutes, doubling, at most 4 hours.
- A person's named agent, a routing rule, the person's earlier card answer for the task and the default agent beat the record.
- People see counts ("9 of 11"), never percentages.
- Results are keyed by profile name.
- Tests pass on Windows and Linux. New test files are added to the `test` script in `package.json`.

## Review Focus

1. The person says "use codex" and the conductor leaves out `profile`: codex gets the work in `auto` mode (Task 3).
2. A worker resumes after a restart: its "Started ... on ..." line is not shown a second time (Task 4).
3. The conductor sends a `kind` outside the list, or a `pick` for an agent that is not installed: the worker still starts (Task 3).
4. The only agent with 5 results is out of credit: work goes to another agent, and learning does not wait for the first (Task 3).
5. Workers stored by an earlier version have no `kind` or `measure`: nothing throws and they count for nothing (Task 1).

---

### Task 0: Run every test file

Found while planning: nine files are missing from the hand-written list in the `test` script, so neither `npm test` nor CI runs them: `conductor-limit`, `gateway-hardening`, `gui-headless`, `headless-inbox`, `headless-mcp`, `headless-security`, `process`, `storage-queries`, `worktree-setup`. On Linux they give 88 passes and 2 failures, both about Windows command shims ("resolveWindowsCommand prefers PATHEXT...", "unwrapNpmCmdShim extracts script path...").

**Files:** Modify `package.json`; perhaps `test/process.test.ts` or the code it tests; create `test/test-list.test.ts`

- [ ] **Step 1:** Write `test("npm test runs every test file")`: every `test/*.test.ts` is named in the `test` script. Run it. Expected: FAIL, naming the nine.
- [ ] **Step 2:** Find out why the two fail on Linux. Fix the cause; skip them off Windows only if what they check cannot exist elsewhere.
- [ ] **Step 3:** Add the nine and the new file to the script. Run `npm test`. Expected: PASS.
- [ ] **Step 4:** Commit: `Run every test file in npm test`. Check that CI passes on Windows too before going on.

### Task 1: The track record module

**Files:** Create `src/measure/track-record.ts`; modify `src/core/types.ts`, `package.json`; test `test/track-record.test.ts`

**Interfaces — Produces:**

```ts
// src/core/types.ts
export const WORK_KINDS = ["frontend", "backend", "tests", "docs", "bugfix", "refactor"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
export type ChoiceWhy = "lead" | "retry" | "pick" | "learning";
// on WorkerInfo
kind?: WorkKind;
/** Set only when Tacet or the conductor chose the agent in auto mode. */
choice?: { why: ChoiceWhy; text: string };

// src/measure/track-record.ts
export interface Tally { clean: number; counted: number; open: number; started: number }
export function tallies(workers: WorkerInfo[], kind: WorkKind): Map<string, Tally>;
export interface Candidate { name: string; active: number }   // in profile order, already allowed
export interface Pick { profile: string; reason?: string }
export function offered(candidates: Candidate[], record: Map<string, Tally>): string[];
export function leadingGroup(candidates: Candidate[], record: Map<string, Tally>): string[]; // [] while learning
export function chooseAgent(input: { workers: WorkerInfo[]; kind?: WorkKind; candidates: Candidate[]; pick?: Pick }): { profile: string; why: ChoiceWhy } | undefined;
export function choiceText(input: { workers: WorkerInfo[]; kind?: WorkKind; label: string; profile: string; why: ChoiceWhy; pick?: Pick }): string;
export function recordLine(kind: WorkKind, tally: Tally | undefined): string;
```

Rules the signatures do not settle:

- **Counted:** `measure.checks` is set and not `not_checked`, or `measure.reviews.first` is `approved` or `changes_requested`, or `measure.failure` is `crash`. Never when `reviewOf`, `continues`, `handedTo` or `measure.handedOff` is set, or `measure.failure` is `login` or `limit`.
- **Clean:** counted, no `crash`, `checks` absent, `not_checked` or `passed_first`, every `sentBack` count 0, and `reviews.first` not `changes_requested`.
- `open` is workers that are `isOpen` and not counted yet. `started` is all workers of the kind except reviewers. "Latest" is by `startedAt`.
- **Offered** (learning): candidates with `counted + open < 5` and `started < 10`; when there are none, every candidate.
- **Order for every tie:** fewest `active`, then fewest `counted + open`, then candidate order.
- **Margin** in integers, to avoid rounding: `5 * (best.clean * x.counted - x.clean * best.counted) <= best.counted * x.counted`.
- **Retry:** the number of workers of the kind whose `choice.why` is `lead` or `retry` leaves 9 when divided by 10, and a candidate is outside the group.
- No kind: a `pick` that is a candidate gives `pick`; otherwise `undefined`, and the caller uses `rankProfiles`.

- [ ] **Step 1: Write the failing tests**, with a `worker(profile, kind, outcome, extra?)` helper that builds a `WorkerInfo`:

```ts
test("clean, not clean and not counted", () => {
  // one worker each -> [clean, counted]
  // passed_first [1,1]; passed_after_fix [0,1]; failed [0,1]; not_checked [0,0]
  // passed_first + sentBack.rule 1 [0,1]; passed_first + review changes_requested [0,1]
  // not_checked + review approved [1,1]; passed_first + review unclear [1,1]; not_checked + review unclear [0,0]
  // crash [0,1]; login [0,0]; limit [0,0]; handedTo [0,0]; continues [0,0]; reviewOf [0,0]
});
test("workers from an earlier version count for nothing", ...);         // no kind, no measure
test("only the latest 30 results are used", ...);                       // 10 old failures then 30 clean -> 30 of 30
test("learning until two agents have five results", ...);               // 5 and 4 -> []; 5 and 5 -> a group
test("the margin is 20 points, inclusive", ...);                        // 5/5 v 4/5 both lead; 10/10 v 7/10 one leads
test("an agent with five results is not offered while another has fewer", ...);
test("open workers count towards the five", ...);                       // five open on a, none on b -> only b
test("ten starts without five results stops holding others back", ...);
test("a pick wins while learning, unless it is not offered or unknown", ...);
test("a pick is ignored once the record decides", ...);
test("the tenth job goes outside the group, to the fewest results", ...);
test("without a kind a pick is used, and without either nothing is chosen", ...);
test("the sentences", () => {
  // lead:     Started "Login form" on codex. Frontend work: 9 of 11 clean, against 6 of 10 for claude-code.
  // retry:    Started "Login form" on kiro, to see how it does now. Frontend work: codex leads with 9 of 11 clean.
  // pick:     Started "Login form" on kiro, the conductor's choice: it knows this UI library. Not enough frontend results yet to compare agents.
  // learning: Started "Login form" on kiro. Not enough frontend results yet to compare agents.
  // pick, no kind: Started "Login form" on kiro, the conductor's choice: it knows this UI library.
  // recordLine: "Frontend work: 9 of 11 clean"; "Frontend work: only 2 results so far"; "Frontend work: no results yet"
});
```

"Against" names the best other agent with at least 5 results. Kind names in sentences: Frontend, Backend, Test, Docs, Bug-fix, Refactoring. One result is "only 1 result so far".

- [ ] **Step 2:** `node --import tsx --test test/track-record.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement the module and types, and add the test file to the `test` script.
- [ ] **Step 4:** Run it again, then `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `Work out each agent's record by kind of work`.

### Task 2: Agents out of credit

**Files:** Modify `src/agents/health.ts`, `src/gateway.ts` (`failWorker`, the turn-finished reset, `pauseConductor`, the conductor's limit failure); test `test/handoff.test.ts`, `test/conductor-limit.test.ts`

**Interfaces — Produces:** `export function limitWait(failures: number): number` in `health.ts`; a gateway `limitFailures: Map<string, number>` by profile, separate from `trouble`, which is deleted when it expires.

- [ ] **Step 1: Write the failing tests**

```ts
for (const text of ["Your credit balance is too low to access the API", "insufficient credits", "Insufficient credit remaining", "You have run out of credits", "no credits remaining"])
  assert.equal(classifyFailure(text), "limit", text);
assert.equal(classifyFailure("added a credit card form"), undefined);
assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => limitWait(n) / 60_000), [15, 30, 60, 120, 240, 240]);
```

Gateway: two limit failures in a row on one agent give `until - at` of 30 minutes; after a finished turn the next gives 15. A conductor limit failure uses the same count; `conductorLimitPauseMs` still wins when set.

- [ ] **Step 2:** Run both files. Expected: the new assertions FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run both files. Expected: PASS.
- [ ] **Step 5:** Commit: `Recognise agents that are out of credit, and wait longer each time`.

### Task 3: Choosing in the gateway

**Files:** Modify `src/gateway.ts` (`StartWorkerRequest`, `requestWorker`, `otherAgent`, `askWhichAgent`, the `worker_start` and `worker_list` cases), `src/core/types.ts`, `src/mcp/server.ts`, `src/mcp/headless.ts`, `src/conductor/briefs.ts`, `package.json`; test `test/agent-choice.test.ts`, modelled on `test/multi-agent.test.ts`

**Interfaces**
- Consumes: everything Task 1 produces.
- Produces: `StartWorkerRequest.kind?: WorkKind` and `.pick?: Pick`; `CardOption.detail?: string` and `.lead?: true`; `worker_start` result field `agent_choice?: string`; `worker_list` profile field `record?: Partial<Record<WorkKind, { clean: number; counted: number; offered: boolean }>>`, kinds with a started worker only.

Rules:
- Tool input: `kind: z.enum(WORK_KINDS).optional().catch(undefined)` and `pick: z.object({ profile: z.string(), reason: z.string().optional() }).optional()`. The reason is trimmed, put on one line and cut to 120 characters.
- In `auto`, with no hard or soft choice and no `model`: the agent named in the person's words (`namedProfile`, as `ask` does), then `chooseAgent`, then `rankProfiles`.
- Candidates are `rankProfiles`' allowed agents, only those sharing a tag when any do, in profile order. Split that filter out of `rankProfiles` so both use it.
- `choice` is set only if the final agent is the one chosen; a command or model that moved it clears it.
- When a `pick` was sent and the record decided, `agent_choice` ends with ` Your pick was not used.`
- A handover copies `kind` and uses the same choice without the failed agent.
- Card: `detail` on `use:` options is `recordLine`; `lead` is set when the group is one agent. Neither without a kind.
- Conductor brief: `profile` is only for an agent the human named; give `kind` when one fits; in `auto` give `pick` with a reason of a few words, choosing among agents `worker_list` marks as offered. Both appear in the signature line.

- [ ] **Step 1: Write the failing tests** (scripted agents, records seeded through storage):

```ts
test("early on the conductor's pick is used, and the reason is kept", ...);
test("the conductor cannot stay with a favourite", ...);
test("the record decides once two agents have five results, and says the pick was not used", ...);
test("a named agent, a rule, a card answer and a default each beat the record", ...);
test("an agent in the person's own words wins in auto mode", ...);
test("an agent out of credit is skipped and holds nobody back", ...);
test("five workers started at once are spread", ...);
test("an unknown kind or a pick that is not installed still starts a worker", ...);
test("a model or command that moves the choice leaves no reason", ...);
test("a handover follows the record and keeps the kind", ...);
test("the record survives a restart", ...);
test("the ask card shows each agent's record and marks one leader; without a kind it is unchanged", ...);
test("worker_list shows the record; headless worker_start takes kind and pick", ...);
```

- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it with `test/multi-agent.test.ts`, `test/handoff.test.ts`, `test/named-agent.test.ts` and `test/headless-mcp.test.ts`, then typecheck. Expected: PASS.
- [ ] **Step 5:** Commit: `Choose the agent by its record in auto mode`.

### Task 4: Showing it, and the docs

**Files:** Modify `gui/src/reducer.ts`, `gui/src/parts.tsx`, `gui/src/styles.css`, `src/tui/app.tsx`, `src/tui/cards.ts`, `docs/agents-and-models.md`, `docs/dashboard.md`, `docs/http-api.md`, `docs/architecture.md`, `CHANGELOG.md`, `package.json`; test `test/gui-agent-choice.test.ts`, `test/tui-render.test.ts`

**Interfaces — Consumes:** `WorkerInfo.choice.text`, `CardOption.detail`, `CardOption.lead`.

- [ ] **Step 1: Write the failing tests**

```ts
test("a chosen worker adds its sentence to the chat once, also after a resume or a replay", ...); // two worker.started for one id -> one line
test("a worker with no choice adds no line", ...);
test("card options show their record, and the leader says so in words", ...);  // "Best record", not colour alone
```

The same three in the terminal.

- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. The detail is a second, quieter line inside the button and part of its accessible name. Option order and focus do not change.
- [ ] **Step 4:** Update the docs: how `auto` chooses, what counts as clean, the growing limit wait, the new fields, and a changelog entry under Added and one under Fixed.
- [ ] **Step 5:** Run the full `npm test`, `npm run typecheck` and `npm run build`. Look at the card and the chat line in a browser at desktop and phone width.
- [ ] **Step 6:** Commit: `Show why an agent was chosen`.
