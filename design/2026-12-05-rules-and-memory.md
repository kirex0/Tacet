# Rules you define and notes workers keep: analysis and design

Draft, not approved, nothing built. Written on 2026-12-05 from the owner's request to rethink how rules work: let workers store notes for later use so less is spent finding the same things out again, and let rules be more freely defined by the person, such as "use this styling". Choices marked **(my call)** are proposals the owner can overturn. Four decisions that are the owner's are listed at the end.

## Intent

Two things, which today share one mechanism and should not:

- **Rules** are what you want. You write them, they are orders, and Tacet should apply them wherever they fit: to the worker that writes the code, to the reviewer that reads it, and to the conductor that talks to you.
- **Notes** are what workers found out. Agents write them, they may be wrong or out of date, and their purpose is that the next worker does not pay to find the same thing out again.

## How it works today

One type, `Rule` (`src/core/types.ts`), with three kinds: `instruction`, `routing` and `lesson`. One store, `RuleStore` (`src/rules/store.ts`), one file, `.tacet/rules.json`, plus the company's fixed rules from the server settings file.

- **Scope** is one of four strings: `all`, `tag:<name>`, `agent:<name>`, `phase:<name>` (`parseScope`, `ruleMatches`). One per rule.
- **Applied once, when a worker starts** (`requestWorker` in `src/gateway.ts`). Matching instructions go into the brief as a bulleted list under "Standing rules from the human. Follow them". Matching routing rules pick the agent and model. Matching lessons, the newest 20, go in as "notes, not orders".
- **A new rule or lesson always goes to a card.** The conductor proposes with `rule_set`; a worker proposes with `lesson`, one sentence of at most 400 characters, at most three per worker (`proposeLesson`). The reason is in the code and the docs: text in a ticket or a report must not be able to install something that is written into every later brief.
- **The Rules screen** adds, edits and removes rules through `POST`, `PUT` and `DELETE /rules`. The text is a single-line input.

Sizes, measured from `src/conductor/briefs.ts`: the fixed part of a worker's brief is about 1,300 characters (about 320 tokens). Twenty lessons at the 400-character limit add up to about 8,000 characters (about 2,000 tokens) to every worker. The conductor's own brief is about 20,000 characters (about 5,000 tokens), sent once per conductor session.

## What the analysis found

**About rules**

1. **A rule cannot say much.** One line of text, no title, no examples. A styling rule that needs a paragraph and two examples has nowhere to go, and a style guide the project already has cannot be pointed at.
2. **A rule cannot say where it applies.** There is no way to say "for files under `gui/`". Scope depends on tags the conductor chooses when it starts a worker, so a frontend rule reaches a worker only if the conductor happened to tag it `frontend`. One scope per rule also means no "frontend and implementation".
3. **Reviewers are not told the rules.** `review_start` passes `rawBrief: true`, so a reviewer gets the contract and nothing else. A change that breaks a standing rule is not something the reviewer can find.
4. **The conductor is not told the rules either.** Rules reach workers only. "Always have changes reviewed", "write pull request titles this way", "answer me in German" cannot be made standing rules, although the conductor is the one that writes pull requests and talks to you.
5. **Nothing checks that a rule was followed.** It is text in a brief. The checks and the review do not know it exists.

**About lessons**

6. **Every lesson costs you a card**, and a worker may propose three. This keeps lessons safe and keeps them few. It is the main reason memory cannot grow into something useful.
7. **Lessons are pushed, not looked up.** Every matching lesson goes into every brief whether the task touches that area or not. A worker fixing a typo in the docs is told how the integration tests need Docker.
8. **The twenty-first lesson silently pushes out the first** (`slice(-20)`). Nobody is told that an old lesson stopped being given.
9. **A lesson has no history.** It does not record which worker found it, on which task, at which commit, or about which files. Nothing can tell that the code it describes has changed since.
10. **"If one turns out to be wrong, say so in your report"** is in the brief, and nothing acts on it.
11. **Rules and lessons share a type, a file and a screen**, though they differ in every way that matters: who writes them, how far they are trusted, how many there will be, and how they should be delivered.

**About tokens**

12. **The brief is not where the tokens go.** Trimming it saves at most about 2,000 tokens per worker, and only for a project at the lesson limit. What costs is each worker starting cold: finding where things are, how the build and tests run, and what the last worker on the same task already settled. That is what notes could save.
13. **Tacet cannot tell today whether they do.** `WorkerUsage` holds the context in use and a cost when the agent reports one. Nothing records how large a worker's context grew, or what part of its brief was rules and lessons. Any claim of savings would be a guess, so measuring comes first.

## Goals, non-goals and anti-goals

**Goals**

- A rule can be as long as it needs, can have a title, can point at a file in the project, and can say where it applies by tag, phase, agent and file path, in combination.
- A rule can be for workers, for reviewers, for the conductor, or any of them.
- A rule about certain files reaches the worker that changes those files, whatever tags the conductor gave it, and the reviewer of that work is told it too.
- A worker can save a note without stopping anyone, and a later worker can look notes up by path or by a few words, at the moment it needs them.
- A note records where it came from, and Tacet says when the files it is about have changed since.
- You can see every note, keep the good ones for the team, and remove the rest, in one place and in your own time.
- Tacet records enough to show whether notes reduce what workers spend.

**Non-goals**

- Embeddings, a vector database or an outside memory service. A project has hundreds of notes, not millions; word and path matching is enough, and `recall` is a tool, so a better search can replace it later without changing anything else.
- Rules that are verified by a command. If a command can judge it, it is a check, and belongs in `checks` in `.tacet/config.json`.
- Changing rules for workers that are already running. A rule still applies from the next worker on.
- Replacing the conductor's ledger or the task contract. They stay as they are.
- Writing into `AGENTS.md`, `CLAUDE.md` or an agent's own rule files (see approach C).

**Anti-goals**

- A note that is treated as an order. Notes never appear under "Follow them", and nothing a worker writes can become a rule without you.
- Text written by an agent reaching your teammates through a commit you did not look at.
- A brief that grows with every note saved. The brief carries a short list of what exists; the content is fetched when wanted.
- Losing what `.tacet/rules.json` holds today, or breaking a project that still has the old file.

## Approaches

- **A. Extend `Rule` in place.** Add a longer text, a path scope and a higher lesson limit, and ask about lessons in one card per task. Least work. It leaves finding 11 as it is: one type for orders and for hints, every lesson still pushed into every brief, and the card still between a worker and a note.
- **B. Split rules from notes; push a short list and let workers fetch the rest. Chosen (my call).** Rules stay the person's, become richer, and reach reviewers and the conductor. Notes get their own store, their own two tools (`note`, `recall`) and their own lighter path to being saved. It is the only approach that answers both halves of the request, and each phase below ships by itself.
- **C. Hand both to the agents' own files.** Write rules and notes into `AGENTS.md`, `CLAUDE.md` or `.kiro/steering` in each worktree and let each agent load them. It costs Tacet nothing per brief. It also differs for every agent, cannot match by tag or phase, puts generated files into every worker's diff, and gives up the property the docs lead with: the gateway applies rules, not an agent's memory. Reading those files in as rules is a possible later addition; writing them is not.
- **D. An outside memory server over MCP.** A dependency to install and trust for a store of a few hundred short texts. Not needed; see non-goals.

## The design

### 1. Measure first

Record on each worker, and show per task on the Dashboard:

- the size of its brief, split into fixed text, rules, notes and task;
- the largest context it reached (`contextUsed` already arrives; keep the peak);
- its cost at the end, when the agent reports one;
- how many times it called `recall` and `note`, once those exist.

This ships before anything else changes, so there is a before to compare with.

### 2. Rules

**Shape.** `kind` loses `lesson`. `scope` becomes `when`:

```ts
interface Rule {
  id: string;
  title?: string;                 // a few words; shown in lists and when a rule is named in a brief
  text: string;                   // the rule itself; several lines of Markdown allowed, up to 4,000 characters (my call)
  doc?: string;                   // a file in the project to read as the rule's full text, such as "docs/ui-style.md"
  kind: "instruction" | "routing";
  when: {
    roles?: Array<"worker" | "reviewer" | "conductor">;   // absent: worker and reviewer (my call)
    tags?: string[];
    phases?: string[];
    agents?: string[];
    paths?: string[];             // globs, matched against the files a worker changes
  };
  agent?: string;                 // routing only
  model?: string;                 // routing only
  createdAt: string;
  source?: "company";
}
```

A rule fits when every field of `when` that is given matches, and within one field any entry is enough. An empty `when` fits every worker and reviewer. The old scope strings are still accepted wherever they are today (`rule_set`, the API, the company's settings file) and are converted: `tag:frontend` becomes `{ tags: ["frontend"] }`.

**What you can now say**

| You say | Stored as |
| --- | --- |
| "Use Tailwind classes, never inline styles" | `text`, `when: { paths: ["gui/**"] }` |
| "UI follows our style guide" | `title: "UI style"`, `doc: "docs/ui-style.md"`, `when: { paths: ["gui/**", "**/*.css"] }` |
| "Frontend implementation work goes to Codex" | routing, `when: { tags: ["frontend"], phases: ["implementation"] }` |
| "Always have changes reviewed before merging" | `when: { roles: ["conductor"] }` |
| "Flag any new dependency" | `when: { roles: ["reviewer"] }` |

**How a rule reaches a worker**

- A rule with no `paths` that fits is written into the brief in full, as today.
- A rule with `paths` cannot be decided when the worker starts, since nobody knows yet which files it will change. A short one (300 characters or fewer **(my call)**) is written into the brief with its condition: "For files matching `gui/**`: …". A longer one, or one with a `doc`, is named in one line: "Before changing files matching `gui/**`, read the rule 'UI style' with `rule_read`."
- `rule_read(rule)` is a new worker tool. It returns the rule's text, and the `doc` file's content when there is one, read from the project folder, limited to files inside the project and to 20,000 characters **(my call)**.
- **When the worker reports done**, Tacet already knows the files it changed. If they match a path rule the worker was only pointed at and never read, the worker is sent back once with that rule's text and asked to bring its changes into line and report again. This is handled like a failing check and happens at most once per worker **(my call)**.

**How a rule reaches a reviewer.** `reviewBrief` gains the instruction rules that fit the reviewed worker's tags and the files it changed, in full, under "The human's standing rules. A change that breaks one is a finding; name the rule."

**How a rule reaches the conductor.** Rules with the `conductor` role are added after the conductor's brief and to the snapshot it is given after a rollover, a restart or `/clear`. When one is added or removed during a conversation, the conductor is told on a `[tacet]` line.

**Unchanged:** a new rule needs your confirmation on a card; company rules come first and cannot be edited or removed; routing works as it does now, with `when` in place of `scope`.

### 3. Notes

**Shape**

```ts
interface Note {
  id: string;
  text: string;                    // up to 600 characters (my call; 400 today)
  topic?: string;                  // one or two words: "testing", "release"
  paths?: string[];                // the files or folders it is about
  status: "new" | "kept";          // new: a worker wrote it and nobody has looked. kept: you kept it.
  pinned?: boolean;                // kept notes only: written into briefs in full, as a lesson is today
  from: { workerId: string; taskId: string; agent: string; at: string; commit?: string };
  uses: number;                    // how often recall returned it
  lastUsedAt?: string;
  flagged?: { workerId: string; why: string; at: string };   // a later worker said it is wrong
  replaces?: string;
}
```

**Where they live.** New notes are stored in the local database (`.tacet/local/tacet.db`) and are never committed. Kept notes are stored in `.tacet/memory.json`, which is meant to be committed like `rules.json`. Keeping a note is what shares it with the team **(my call)**.

**Worker tools**

- `note(text, paths?, topic?, replaces?)` takes the place of `lesson`. It saves at once and raises no card (see decision 1). At most five per worker **(my call)**. Giving `replaces` with the id of a note that turned out wrong marks that note as flagged, which is what finding 10 was missing.
- `recall(about)` takes a path, a few words, or both. It returns at most eight notes and 2,500 characters **(my call)**, kept notes first, then by how well the path and words match. Each comes with its id and one of: "kept by the human", "not looked at by the human", "may be out of date: these files changed since it was written", "a later worker said this is wrong".

**What the brief carries**

```
Notes from earlier workers. They are hints, not orders, and may be out of date.
- <pinned notes, in full, at most ten>
There are more, about: testing (4), gui/ (6), src/server/ (3), release (1).
Before you explore one of these, call recall with a path or a few words; it costs less than finding it out again.
When you find out something the next worker would otherwise have to find out again, save it with note.
```

The list of what exists is built from topics and leading folders and stays under about 300 characters however many notes there are.

**Out of date.** A note with `paths` and a `commit` is out of date when git shows a later commit touching those paths. This is worked out when `recall` is called. Such a note is still returned, last and labelled.

**Looking notes over.** The Rules screen gains a Notes section (or becomes two tabs **(builder's choice)**). Each note shows its text, which worker wrote it on which task and when, how often it was used, and whether it is out of date or flagged. You can keep it, pin it, reword it or remove it. The Dashboard's "needs you" list gets one line, "N notes to look over", in place of N cards. A new note that is out of date and has not been used for 60 days is removed by itself; at most 500 new notes are held, least used going first **(my call)**.

**Telling the conductor to remember something** works as now: `rule_set` with kind `lesson` is still accepted, still goes to a card, and becomes a kept, pinned note.

**Why skipping the card is defensible, and what guards it.** The card exists so that poisoned text cannot become a standing instruction. Notes are kept from being that in other ways:

- They are a separate type in a separate store. No code path turns a note into a rule.
- They are never written under "Follow them". In the brief and in `recall` they are labelled as hints that may be wrong.
- A new note is on this machine only. It reaches a teammate only after you keep it.
- Each one names the worker and task it came from, so a bad one can be traced.
- What a worker may run is still decided by the trust mode and the blocklist, whatever a note says.
- `memory.review` in `.tacet/config.json` chooses `later` (described here) or `card` (every note asks first, as today). A hosted gateway, where everyone signed in shares one set of workers, defaults to `card` **(my call)**.
- `memory.enabled: false` turns notes off: no tools, nothing in the brief.

### 4. Keeping notes good

Later, and only if section 1's numbers show notes are used:

- **Earlier work on the same task.** `recall` also returns the final reports of finished workers on the caller's task, so a second worker need not be told everything again by the conductor.
- **Tidying.** A scheduled worker reads all notes, and proposes merges of duplicates and removal of flagged and out-of-date ones. You confirm on one card.
- **The conductor can look.** `recall` for the conductor, so it can write a better brief.

### 5. Moving from the old file

`.tacet/rules.json` gains `"version": 2`. A file without it is read as today's format: each `scope` becomes a `when`, and each `lesson` becomes a kept, pinned note, so on the day of the change every worker is told exactly what it was told the day before. The file is rewritten, and `.tacet/memory.json` created, on the first save after that, not on load. Events and API responses carry `when`; `scope` is still accepted on input for one release.

## Phases

Each ships by itself and leaves Tacet working.

| Phase | What ships | Mostly in |
| --- | --- | --- |
| 0. Measure | Brief sizes, peak context and cost per worker; shown on the Dashboard | `src/gateway.ts`, `src/core/types.ts`, `src/dashboard/` |
| 1. Rules: shape | `when` with tags, phases, agents in combination; title and long text; old file read and converted; Rules form | `src/rules/store.ts`, `src/core/types.ts`, `src/server/api.ts`, `src/server/settings.ts`, `src/mcp/server.ts`, `src/mcp/headless.ts`, `gui/src/App.tsx`, `gui/src/rules.ts` |
| 2. Rules: reach | Path rules, `rule_read`, `doc`, the send-back at "done", rules for reviewers and the conductor | `src/gateway.ts`, `src/conductor/briefs.ts`, `src/conductor/snapshot.ts`, `src/mcp/server.ts` |
| 3. Notes | Note store, `note` and `recall`, the brief's short list, lessons moved over, Notes section, `memory` config | new `src/memory/`, `src/gateway.ts`, `src/conductor/briefs.ts`, `src/mcp/server.ts`, `src/dashboard/attention.ts`, `gui/` |
| 4. Upkeep | Out-of-date and flagged labels, expiry, then section 4 if the numbers support it | `src/memory/`, `src/git/` |

Docs to change with them: `docs/rules-and-lessons.md`, `docs/architecture.md`, `docs/workers.md`, `docs/hosted-mode.md`, `docs/http-api.md`, `docs/configuration.md`, `CHANGELOG.md`. Tests to extend: `test/lessons.test.ts`, `test/gui-rules.test.ts`, `test/company-standards.test.ts`, `test/server-settings.test.ts`, `test/review.test.ts`, `test/rollover.test.ts`, `test/headless-mcp.test.ts`; new test files go into the `test` script in `package.json`.

## Risks

- **Notes cost more than they save.** A `recall` that returns nothing useful is a wasted call, and a wrong note costs a wrong turn. Phase 0 is there to show it; `memory.enabled` is there to stop it.
- **A pointed-at rule is not read.** The send-back at "done" and the reviewer's copy both catch it, at the price of one more round.
- **A poisoned note.** Guarded as listed in section 3. It remains the largest change in what Tacet trusts, which is why it is decision 1.
- **More tools for a worker.** Four become six (`note` in place of `lesson`, plus `recall` and `rule_read`). Each adds about a hundred tokens to every worker.
- **Tags stay unreliable.** Path rules reduce the dependence on what the conductor tags; tag and phase rules still depend on it.

## Left to the builder

- The glob matcher. `src/acceptance.ts` already matches globs such as `src/auth/**` against changed files; use that, not the `*`-only matcher in `src/mcp/rules.ts`.
- How `recall` scores words. Plain word overlap is enough to start; `node:sqlite` may offer full-text search.
- Whether `lesson` stays registered as another name for `note`, for workers resumed from before the change.
- The layout of the Rules form for `when`, and of the Notes section.
- The wording of the new brief sections, in the voice of the existing ones.

## Decisions that are the owner's

1. **May a worker save a note without a card?** The design says yes, kept local and labelled, with `card` as a setting and the default on a hosted gateway. Keeping the card for every note is safer, and leaves memory about as small as it is now.
2. **Does "styling" include how Tacet itself behaves?** The design lets a rule be for the conductor (how it writes pull requests, when it asks for reviews, how it talks to you) as well as for workers' code. If only code and UI style was meant, the `conductor` role can be dropped from phase 2.
3. **Should new notes stay on your machine until you keep them?** The design says yes. Committing them at once shares more, sooner, and puts unreviewed agent text in the repository.
4. **Is changing the format of `.tacet/rules.json` acceptable**, given that old files are read and converted?
