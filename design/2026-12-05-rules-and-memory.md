# Rules you define and notes workers keep: design

Waiting for the owner's approval; nothing built. Written on 2026-12-05 from the owner's request to rethink how rules work: let workers store notes for later use so less is spent finding the same things out again, and let rules be more freely defined by the person, such as "use this styling".

Amended the same day after a second conversation with the owner, which chose approach B, settled the four open decisions, and placed this work as the first of three projects:

1. **This one:** rules and notes.
2. **Migration:** copying an agent's own steering docs, subagents and commands into Tacet, and exporting them back out, without touching or duplicating the originals.
3. **Lifted workflows:** a workflow held in Tacet whose roles run on different agents, with Tacet choosing an agent when the person names none.

Projects 2 and 3 get their own designs. This document covers only project 1, and says in one section what the other two need from it so that nothing here has to be changed twice.

Choices marked **(my call)** are proposals the owner can overturn. Choices marked **(owner)** were made by the owner.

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
- **Tacet reads none of an agent's own files.** It learns an agent's workflows from the slash commands the agent announces over ACP, and nothing else. It does not know that Kiro loads `.kiro/steering`, or that Claude Code loads `CLAUDE.md`.

Sizes, measured from `src/conductor/briefs.ts`: the fixed part of a worker's brief is about 1,300 characters (about 320 tokens). Twenty lessons at the 400-character limit add up to about 8,000 characters (about 2,000 tokens) to every worker. The conductor's own brief is about 20,000 characters (about 5,000 tokens), sent once per conductor session.

## What the analysis found

**About rules**

1. **A rule cannot say much.** One line of text, no title, no examples. A styling rule that needs a paragraph and two examples has nowhere to go, and a style guide the project already has cannot be pointed at.
2. **A rule cannot say where it applies.** There is no way to say "for files under `gui/`". Scope depends on tags the conductor chooses when it starts a worker, so a frontend rule reaches a worker only if the conductor happened to tag it `frontend`. One scope per rule also means no "frontend and implementation".
3. **Reviewers are not told the rules.** `review_start` passes `rawBrief: true`, so a reviewer gets the contract and nothing else. A change that breaks a standing rule is not something the reviewer can find.
4. **The conductor is not told the rules either.** Rules reach workers only. "Always have changes reviewed", "write pull request titles this way", "answer me in German" cannot be made standing rules, although the conductor is the one that writes pull requests and talks to you.
5. **Nothing checks that a rule was followed.** It is text in a brief. The checks and the review do not know it exists.
6. **A rule cannot belong to one workflow.** A worker records the workflow command it was started on (`WorkerInfo.command`), and no rule can be scoped to it. "Work run under `/ai-sdlc` also does X" cannot be said.
7. **A rule that points at a file an agent already loads would be delivered twice.** Once this design lets a rule name a project file, the obvious files to name are the ones people already have: `.kiro/steering/ui.md`, `CLAUDE.md`, `AGENTS.md`. A Kiro worker loads its steering by itself, so it would get the same text from Kiro and from Tacet.

**About lessons**

8. **Every lesson costs you a card**, and a worker may propose three. This keeps lessons safe and keeps them few. It is the main reason memory cannot grow into something useful.
9. **Lessons are pushed, not looked up.** Every matching lesson goes into every brief whether the task touches that area or not. A worker fixing a typo in the docs is told how the integration tests need Docker.
10. **The twenty-first lesson silently pushes out the first** (`slice(-20)`). Nobody is told that an old lesson stopped being given.
11. **A lesson has no history.** It does not record which worker found it, on which task, at which commit, or about which files. Nothing can tell that the code it describes has changed since.
12. **"If one turns out to be wrong, say so in your report"** is in the brief, and nothing acts on it.
13. **Rules and lessons share a type, a file and a screen**, though they differ in every way that matters: who writes them, how far they are trusted, how many there will be, and how they should be delivered.

**About tokens and results**

14. **The brief is not where the tokens go.** Trimming it saves at most about 2,000 tokens per worker, and only for a project at the lesson limit. What costs is each worker starting cold: finding where things are, how the build and tests run, and what the last worker on the same task already settled. That is what notes could save.
15. **Tacet cannot tell today whether they do.** `WorkerUsage` holds the context in use and a cost when the agent reports one. Nothing records how large a worker's context grew, or what part of its brief was rules and lessons. Any claim of savings would be a guess, so measuring comes first.
16. **How a worker's work turned out is recorded per worker and gathered nowhere.** Whether the checks passed the first time, whether the worker was sent back, and what a reviewer said are each on the worker or in the event log. Nothing puts them side by side by agent and model. Project 3 needs exactly that to choose an agent on results and not on the conductor's opinion.

## Goals, non-goals and anti-goals

**Goals**

- A rule can be as long as it needs, can have a title, can point at a file in the project, and can say where it applies by tag, phase, agent, file path and workflow command, in combination.
- A rule can be for workers, for reviewers, for the conductor, or any of them.
- A rule about certain files reaches the worker that changes those files, whatever tags the conductor gave it, and the reviewer of that work is told it too.
- A rule that points at a file the worker's agent already loads is not delivered a second time.
- A worker can save a note without stopping anyone, and a later worker can look notes up by path or by a few words, at the moment it needs them.
- A note records where it came from, and Tacet says when the files it is about have changed since.
- You can see every note, keep the good ones for the team, and remove the rest, in one place and in your own time.
- Tacet records enough to show whether notes reduce what workers spend, and how work turned out by agent and model.

**Non-goals**

- Embeddings, a vector database or an outside memory service. A project has hundreds of notes, not millions; word and path matching is enough, and `recall` is a tool, so a better search can replace it later without changing anything else.
- Rules that are verified by a command. If a command can judge it, it is a check, and belongs in `checks` in `.tacet/config.json`.
- Changing rules for workers that are already running. A rule still applies from the next worker on.
- Replacing the conductor's ledger or the task contract. They stay as they are.
- Delivering rules or notes by writing `AGENTS.md`, `CLAUDE.md` or an agent's own rule files into a worker's worktree (see approach C).
- Importing an agent's files into Tacet, or exporting Tacet's rules into an agent's format. That is project 2.
- Roles, workflows held in Tacet, and Tacet choosing an agent or model by results. That is project 3. This project records the results and shows them; it changes nothing about how an agent or model is chosen, and the conductor is still told never to rank agents.
- Reading the front matter of an agent's files, such as Kiro's inclusion modes. Project 2 does that.

**Anti-goals**

- A note that is treated as an order. Notes never appear under "Follow them", and nothing a worker writes can become a rule without you.
- Text written by an agent reaching your teammates through a commit you did not look at.
- A brief that grows with every note saved. The brief carries a short list of what exists; the content is fetched when wanted.
- Losing what `.tacet/rules.json` holds today, or breaking a project that still has the old file.
- Tacet changing, moving or deleting any file in an agent's own folders, or any file another tool generates.
- A worker that misses a rule because Tacet wrongly believed its agent had loaded it. When Tacet is unsure, a second copy is the lesser harm.

## Approaches

- **A. Extend `Rule` in place.** Add a longer text, a path scope and a higher lesson limit, and ask about lessons in one card per task. Least work. It leaves finding 13 as it is: one type for orders and for hints, every lesson still pushed into every brief. Notes saved without a card would sit in `.tacet/rules.json`, which is meant to be committed, so unreviewed agent text would reach teammates.
- **B. Split rules from notes; push a short list and let workers fetch the rest. Chosen (owner).** Rules stay the person's, become richer, and reach reviewers and the conductor. Notes get their own store, their own two tools (`note`, `recall`) and their own lighter path to being saved. It is the only approach that answers both halves of the request, saving notes without a card is only safe when they are kept apart from rules, and each phase below ships by itself.
- **C. Hand both to the agents' own files.** Write rules and notes into `AGENTS.md`, `CLAUDE.md` or `.kiro/steering` in each worktree and let each agent load them. It costs Tacet nothing per brief. It also differs for every agent, cannot match by tag or phase, puts generated files into every worker's diff, conflicts with never touching an agent's originals, and gives up the property the docs lead with: the gateway applies rules, not an agent's memory. Dropped.
- **D. An outside memory server over MCP.** A dependency to install and trust for a store of a few hundred short texts. Dropped; see non-goals.

## What the owner decided

1. **A worker may save a note without a card, by default, and this can be switched** so that every note asks first.
2. **Rules can be for the conductor** as well as for workers' code. Project 3 keeps a lifted workflow's steps there.
3. **New notes stay on your machine until you keep them.**
4. **The format of `.tacet/rules.json` may change**, since old files are read and converted.
5. **Nothing may harm or duplicate what an agent already gets from its own files.** Raised about project 2; finding 7 shows it already applies here.

## The design

### 1. Measure first

Record for each worker, kept with Tacet's other state so it survives a restart:

- its agent, profile, model, tags, phase and workflow command (all already on `WorkerInfo`);
- the size of its brief, split into fixed text, rules, notes and task;
- the largest context it reached (`contextUsed` already arrives; keep the peak);
- its cost at the end, when the agent reports one;
- how many times it called `recall`, `note` and `rule_read`, once those exist;
- how its work turned out:
  - the project's checks: passed the first time, passed after being sent back, failed, or not checked;
  - whether it was sent back for an unmet `accept` condition, or for a rule it had not read (section 2);
  - each review of its work: approved, changes requested or unclear, and how many rounds;
  - how it ended: done, blocked, failed (with the reason Tacet already classifies: login, limit, crash), or stopped, and by whom;
  - whether its task was handed to another agent.

Shown in two places **(my call)**:

- per task on the Dashboard, beside what is there now;
- a table by agent and model: workers started, share whose checks passed the first time, share sent back, share approved on first review, median peak context, and cost where reported. Rows with fewer than five workers say so plainly, because a share of three workers means little.

The same figures are returned by the HTTP API **(builder's choice of route)**.

This ships before anything else changes, so there is a before to compare with. Nothing reads these figures to make a decision in this project.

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
    commands?: string[];          // workflow commands, without the slash, such as "ai-sdlc"
  };
  agent?: string;                 // routing only
  model?: string;                 // routing only
  createdAt: string;
  source?: "company";
}
```

A rule fits when every field of `when` that is given matches, and within one field any entry is enough. An empty `when` fits every worker and reviewer. The old scope strings are still accepted wherever they are today (`rule_set`, the API, the company's settings file) and are converted: `tag:frontend` becomes `{ tags: ["frontend"] }`.

`roles` chooses who is told an instruction rule. A routing rule ignores `roles`: it chooses the agent and model for a worker, and for a reviewer when it matches phase `review`, as today.

`commands` matches the workflow command a worker was started on (`WorkerInfo.command`), compared without the slash and without regard to case. A rule with `commands` does not fit a worker that runs no workflow.

**What you can now say**

| You say | Stored as |
| --- | --- |
| "Use Tailwind classes, never inline styles" | `text`, `when: { paths: ["gui/**"] }` |
| "UI follows our style guide" | `title: "UI style"`, `doc: "docs/ui-style.md"`, `when: { paths: ["gui/**", "**/*.css"] }` |
| "Frontend implementation work goes to Codex" | routing, `when: { tags: ["frontend"], phases: ["implementation"] }` |
| "Always have changes reviewed before merging" | `when: { roles: ["conductor"] }` |
| "Flag any new dependency" | `when: { roles: ["reviewer"] }` |
| "Work run under /ai-sdlc writes its plan to docs/plans" | `when: { commands: ["ai-sdlc"] }` |
| "After /ai-sdlc finishes, offer a pull request" | `when: { roles: ["conductor"], commands: ["ai-sdlc"] }` |

**How a rule reaches a worker**

- A rule with no `paths` and no `doc` that fits is written into the brief in full, as today.
- A rule with `paths` cannot be decided when the worker starts, since nobody knows yet which files it will change. A short one (300 characters or fewer **(my call)**) is written into the brief with its condition: "For files matching `gui/**`: …". A longer one is named in one line: "Before changing files matching `gui/**`, read the rule 'UI style' with `rule_read`."
- A rule with a `doc` is always named in one line and fetched, whether or not it has `paths`: "Read the rule 'UI style' with `rule_read` before you start", or the path form above.
- `rule_read(rule)` is a new worker tool. It returns the rule's text, and the `doc` file's content when there is one, limited to files inside the project and to 20,000 characters **(my call)**.
- **Which copy of a `doc` is read (my call).** The file as it was at the commit the worker's branch started from (`WorkerInfo.baseCommit`), and the project folder's copy when the file is not in that commit or the worker has no base commit. A worker is then held to the rule as it stood before its own work, even if that work edits the file, and a doc you have not committed yet is still found.
- **Work that changes a rule's `doc`.** When the files a worker changed include the `doc` of any rule, the `[Tacet]` line on its report says which rule, and its reviewer is told: "This work changes the file behind the rule 'UI style'. Say so in your findings." The change applies to later workers once it is merged, like any other edit to that file.
- **When the worker reports done**, Tacet already knows the files it changed. If they match a path rule the worker was only pointed at and never read, the worker is sent back once with that rule's text and asked to bring its changes into line and report again. This is handled like a failing check and happens at most once per worker **(my call)**.

**Files an agent loads by itself**

`AgentProfile` gains `loads?: string[]`: globs, relative to the project, of the files that agent reads into its context without being asked.

- The built-in profiles get a list each. Proposed starting points, **which the builder must check against each agent's own documentation and one real session before shipping, not take from here**: Kiro `.kiro/steering/**` and `AGENTS.md`; Claude Code `CLAUDE.md` and `.claude/rules/**`; Codex `AGENTS.md`. An agent whose behaviour could not be confirmed ships with no list.
- A profile you add has no list unless you give one. With no list, nothing is treated as already loaded.
- A rule is treated as already loaded for a worker when its `doc` matches the worker's profile's `loads` **and** that file exists in the worker's working directory. A worktree holds committed files only, so a steering doc that is not committed is not there for the agent to load, and the rule is delivered as normal.
- For such a rule the line in the brief changes and nothing is withheld: "Your agent normally loads `.kiro/steering/ui.md` by itself. If you do not already have it, read the rule 'UI style' with `rule_read`." The worker is the judge of what is in its context, so a wrong list costs at most a second read and never a missed rule.
- The send-back at "done" for a rule that was not read does not apply to a rule treated as already loaded.
- The same holds for a reviewer on that agent.
- A rule whose words are in `text` is always delivered. There is no file for the agent to have loaded.

**How a rule reaches a reviewer.** `reviewBrief` gains the instruction rules whose `roles` include `reviewer` and that fit the reviewed worker's tags, phase, workflow command and the files it changed, under "The human's standing rules. A change that breaks one is a finding; name the rule." A rule without a `doc` is given in full. A rule with a `doc` is named and read with `rule_read`, as for a worker, and the copy read is the one from the reviewed worker's base commit, so work is never judged against its own edit of a rule. The reviewer's own agent is what `agents` and `loads` are compared with.

**How a rule reaches the conductor**

- Rules with the `conductor` role and no `commands` are added after the conductor's brief and to the snapshot it is given after a rollover, a restart or `/clear`. A `doc` is read from the project folder and given in full, up to the same 20,000 characters. When one is added or removed during a conversation, the conductor is told on a `[tacet]` line.
- Rules with the `conductor` role and `commands` are not in that standing list. They are given at three moments **(my call)**:
  - with the `[tacet]` note that already tells the conductor a message starts with one of your workflows, when the command matches;
  - in the result of `worker_start`, when the worker it starts runs that command, whether the conductor passed the command or the profile's `entry` supplied it. This covers a workflow asked for in words, and one a schedule starts;
  - in the snapshot, for as long as a worker started on that command is open.
- Tags, phases, agents and paths on a conductor rule are ignored, since the conductor has none.
- **On a headless gateway**, where the conductor is the person's own agent and gets no brief, snapshot or `[tacet]` lines, standing conductor rules are returned by `tacet_status`, and command rules in the result of `worker_start` as above **(my call)**. `rule_list` shows both.

**Unchanged:** a new rule needs your confirmation on a card; company rules come first and cannot be edited or removed; routing works as it does now, with `when` in place of `scope`.

### 3. Notes

**Shape**

```ts
interface Note {
  id: string;
  text: string;                    // up to 600 characters (my call; 400 today)
  topic?: string;                  // one or two words: "testing", "release"
  paths?: string[];                // the files or folders it is about
  when?: { tags?: string[]; phases?: string[]; agents?: string[] };   // which workers a pinned note is written into the brief of; absent: all
  status: "new" | "kept";          // new: a worker wrote it and nobody has looked. kept: you kept it.
  pinned?: boolean;                // kept notes only: written into briefs in full, as a lesson is today
  from: { workerId: string; taskId: string; agent: string; at: string; commit?: string };
  uses: number;                    // how often recall returned it
  lastUsedAt?: string;
  flagged?: { workerId: string; why: string; at: string };   // a later worker said it is wrong
  replaces?: string;
}
```

**Where they live.** New notes are stored in the local database (`.tacet/local/tacet.db`) and are never committed. Kept notes are stored in `.tacet/memory.json`, which is meant to be committed like `rules.json`. Keeping a note is what shares it with the team **(owner)**.

**Worker tools**

- `note(text, paths?, topic?, replaces?)` takes the place of `lesson`. It saves at once and raises no card **(owner)**. At most five per worker **(my call)**. Giving `replaces` with the id of a note that turned out wrong marks that note as flagged, which is what finding 12 was missing.
- `recall(about)` takes a path, a few words, or both. It returns at most eight notes and 2,500 characters **(my call)**, kept notes first, then by how well the path and words match. Each comes with its id and one of: "kept by the human", "not looked at by the human", "may be out of date: these files changed since it was written", "a later worker said this is wrong".

A note is given to workers on every agent. A note written by a worker on one agent may be read by a worker on another; `from.agent` records which.

**What the brief carries**

```
Notes from earlier workers. They are hints, not orders, and may be out of date.
- <pinned notes that fit this worker, in full, the newest twenty at most>
There are more, about: testing (4), gui/ (6), src/server/ (3), release (1).
Before you explore one of these, call recall with a path or a few words; it costs less than finding it out again.
When you find out something the next worker would otherwise have to find out again, save it with note.
```

The list of what exists is built from topics and leading folders and stays under about 300 characters however many notes there are.

A pinned note is written into the brief of the workers its `when` fits, matched as a rule's is. Twenty is today's limit for lessons and stays **(my call)**. When more than twenty pinned notes fit, the Notes section says which ones are not being sent, which today nobody is told (finding 10).

**Out of date (my call).** Workers do not commit; `task_merge` commits their work. So:

- `from.commit` starts as the commit the writing worker's branch started from. When that worker's work is merged with `task_merge`, the commit of its notes is moved to the merge, so a note is not made out of date by the very work that produced it.
- A note with `paths` is out of date for a recalling worker when a commit after `from.commit`, and reachable from the commit the recalling worker started from, touches those paths.
- When `from.commit` is not in the recalling worker's history at all, the note is labelled "written on work that is not in your branch" and is not counted as out of date.
- This is worked out when `recall` is called. An out-of-date note is still returned, last and labelled.
- The 60-day removal below is judged against the branch checked out in the project folder.

**Looking notes over.** The Rules screen gains a Notes section (or becomes two tabs **(builder's choice)**). Each note shows its text, which worker wrote it on which task and when, how often it was used, and whether it is out of date or flagged. You can keep it, pin it, reword it or remove it. The Dashboard's "needs you" list gets one line, "N notes to look over", in place of N cards. A new note that is out of date and has not been used for 60 days is removed by itself; at most 500 new notes are held, least used going first **(my call)**.

**Telling the conductor to remember something** works as now: `rule_set` with kind `lesson` is still accepted, still goes to a card, and becomes a kept, pinned note. Its scope becomes the note's `when`. `rule_list` still returns kept notes, marked as notes, and `rule_remove` still removes one by its id, so "drop that lesson" keeps working **(my call)**. Notes nobody has looked at are not shown to the conductor.

**The switch.** `memory.review` in `.tacet/config.json` is `later` or `card`.

- `later` is the default **(owner)**: a note is saved at once and looked over in your own time.
- `card` asks before every note is saved, as a lesson does today. The card offers "Keep", "Keep and tell every worker" and "Don't", and takes your own wording. A note you approve is `kept`, so it is shared and is not asked about again; the second answer also pins it **(my call)**.
- A hosted gateway, where everyone signed in shares one set of workers, defaults to `card` **(my call)**.
- `memory.enabled: false` turns notes off: no tools, nothing in the brief.

**Why skipping the card is defensible, and what guards it.** The card exists so that poisoned text cannot become a standing instruction. Notes are kept from being that in other ways:

- They are a separate type in a separate store. No code path turns a note into a rule.
- They are never written under "Follow them". In the brief and in `recall` they are labelled as hints that may be wrong.
- A new note is on this machine only. It reaches a teammate only after you keep it.
- Each one names the worker, task and agent it came from, so a bad one can be traced.
- What a worker may run is still decided by the trust mode and the blocklist, whatever a note says.

### 4. Keeping notes good

Later, and only if section 1's numbers show notes are used:

- **Earlier work on the same task.** `recall` also returns the final reports of finished workers on the caller's task, so a second worker need not be told everything again by the conductor. Project 3 will want this sooner, because a handover between roles on different agents is where detail is lost.
- **Tidying.** A scheduled worker reads all notes, and proposes merges of duplicates and removal of flagged and out-of-date ones. You confirm on one card.
- **The conductor can look.** `recall` for the conductor, so it can write a better brief.

### 5. Moving from the old file

`.tacet/rules.json` gains `"version": 2`. A file without it is read as today's format: each `scope` becomes a `when`, and each `lesson` becomes a kept, pinned note whose `when` is the lesson's scope, so on the day of the change every worker is told exactly what it was told the day before. The file is rewritten, and `.tacet/memory.json` created, on the first save after that, not on load. Events and API responses carry `when`; `scope` is still accepted on input for one release.

A field of a rule or a note that this version does not know is kept as it is when the file is read and saved **(my call)**. Project 2 adds fields, and a file written by a newer Tacet must not lose them when an older one saves it.

**A teammate on the release before this one (my call).** `rules.json` is committed and shared, and today's code fails on a rule that has no `scope`. So every rule is still written with a `scope` beside its `when`: the old string when the rule says no more than an old scope could, and otherwise a value today's code matches to nothing. An older Tacet then starts as before, applies the rules it can express, and ignores the rest instead of applying them wrongly. It does not see notes, which have moved to `.tacet/memory.json`. An older Tacet that saves the file drops the top-level `version`, so a rule is recognised as the new format by its `when`, not by the file's version alone.

## What the two later projects need from this one

Nothing below is built here. It is listed so that the builder closes no doors.

- **Project 2, migration.**
  - Each imported rule will record the file it was copied from and what that file contained, in a field of its own. That is what will let Tacet leave out a copied rule for an agent that loads the original, and warn when the two have drifted. Section 5's kept-as-is rule is what makes room for it.
  - `loads` on a profile, added here, is the same list project 2 uses.
  - Imported text will live in files under `.tacet/` that rules point at with `doc`. Those files must never be named `AGENTS.md` or `CLAUDE.md`, because some agents load files of those names from any folder.
  - Export is an explicit command the person runs, not a way of delivering rules. It does not conflict with the non-goal above.
- **Project 3, lifted workflows.**
  - A role is a tag. Its instructions are an instruction rule and its agent and model are a routing rule, both with that tag in `when`. No new shape is needed.
  - A lifted workflow's steps are a conductor rule with `commands`, usually with a `doc`.
  - Choosing an agent when none is named will read section 1's table. Where that choice sits among a named agent, a routing rule and the default is decided there, not here.

## Phases

Each ships by itself and leaves Tacet working. Projects 2 and 3 can start once phase 2 is done; they do not wait for notes.

| Phase | What ships | Mostly in |
| --- | --- | --- |
| 0. Measure | Brief sizes, peak context, cost and how the work turned out, per worker; shown per task and by agent and model | `src/gateway.ts`, `src/core/types.ts`, `src/dashboard/` |
| 1. Rules: shape | `when` with tags, phases, agents and commands in combination; title and long text; old file read and converted; unknown fields kept; Rules form | `src/rules/store.ts`, `src/core/types.ts`, `src/server/api.ts`, `src/server/settings.ts`, `src/mcp/server.ts`, `src/mcp/headless.ts`, `gui/src/App.tsx`, `gui/src/rules.ts` |
| 2. Rules: reach | Path rules, `rule_read`, `doc`, the send-back at "done", `loads` on profiles, rules for reviewers and the conductor | `src/gateway.ts`, `src/config.ts`, `src/conductor/briefs.ts`, `src/conductor/snapshot.ts`, `src/mcp/server.ts` |
| 3. Notes | Note store, `note` and `recall`, the brief's short list, lessons moved over, Notes section, `memory` config | new `src/memory/`, `src/gateway.ts`, `src/conductor/briefs.ts`, `src/mcp/server.ts`, `src/dashboard/attention.ts`, `gui/` |
| 4. Upkeep | Out-of-date and flagged labels, expiry, then section 4 if the numbers support it | `src/memory/`, `src/git/` |

Docs to change with them: `docs/rules-and-lessons.md`, `docs/agents-and-models.md`, `docs/architecture.md`, `docs/workers.md`, `docs/hosted-mode.md`, `docs/http-api.md`, `docs/configuration.md`, `docs/dashboard.md`, `CHANGELOG.md`. Tests to extend: `test/lessons.test.ts`, `test/gui-rules.test.ts`, `test/company-standards.test.ts`, `test/server-settings.test.ts`, `test/review.test.ts`, `test/rollover.test.ts`, `test/headless-mcp.test.ts`; new test files go into the `test` script in `package.json`.

## Risks

- **Notes cost more than they save.** A `recall` that returns nothing useful is a wasted call, and a wrong note costs a wrong turn. Phase 0 is there to show it; `memory.enabled` is there to stop it.
- **A pointed-at rule is not read.** The send-back at "done" and the reviewer's copy both catch it, at the price of one more round.
- **A poisoned note.** Guarded as listed in section 3. It remains the largest change in what Tacet trusts, and it now crosses agents: a note one vendor's agent wrote from a ticket or a web page can be recalled by another's.
- **A rule's `doc` can change without a card.** You confirm the rule that points at the file, not each later edit of the file. Edits arrive through merges, which are yours to land, and work that makes one is flagged on its report and to its reviewer. A worker is never held to its own edit.
- **A wrong `loads` list.** Too long, and a worker is told its agent has a file it does not have; it reads the rule with `rule_read`, so nothing is missed. Too short, and a worker reads a file it already had; that is a duplicate, the lesser harm. An agent's behaviour can also change between versions, which is why the lists are checked against a real session and can be overridden in a profile.
- **The outcome table is read as a ranking.** Agents get different work, so their figures are not like for like, and small counts mislead. The table says how many workers each row rests on, and nothing in this project acts on it.
- **More tools for a worker.** Four become six (`note` in place of `lesson`, plus `recall` and `rule_read`). Each adds about a hundred tokens to every worker.
- **Tags stay unreliable.** Path and command rules reduce the dependence on what the conductor tags; tag and phase rules still depend on it.

## Left to the builder

- The glob matcher. `src/acceptance.ts` already matches globs such as `src/auth/**` against changed files; use that, not the `*`-only matcher in `src/mcp/rules.ts`.
- How `recall` scores words. Plain word overlap is enough to start; `node:sqlite` may offer full-text search.
- Whether `lesson` stays registered as another name for `note`, for workers resumed from before the change.
- Where the per-worker record of section 1 is stored, and the route that returns it.
- The layout of the Rules form for `when`, of the Notes section, and of the table by agent and model.
- The wording of the new brief sections, in the voice of the existing ones.

## Calls made here that the owner has not seen decided

For checking while reading:

1. A rule's `doc` is read as it was at the commit the worker started from, then from the project folder. Work that changes a rule's `doc` is flagged on its report and to its reviewer.
2. A rule its agent already loads is still named in the brief, with different words, and is not withheld.
3. A conductor rule tied to a command is given with the note that the command was typed, in the result of `worker_start` for that command, and in the snapshot while a worker on that command is open. On a headless gateway, conductor rules come through `tacet_status` and `worker_start`.
4. Outcomes are shown as a table by agent and model, with small counts marked, and nothing acts on them yet.
5. A hosted gateway starts with `memory.review` set to `card`.
6. Unknown fields in the rules and notes files are kept when saved.
7. Recording which file a rule was copied from, and warning on drift, is left to project 2; this project only makes room for it.
8. A pinned note keeps a `when`, so a lesson scoped to a tag today reaches the same workers after the change; twenty pinned notes at most per brief, as now.
9. With `memory.review` set to `card`, an approved note is kept and shared, and pinned only if you choose that answer.
10. A note is out of date only through commits other than the work that produced it, judged from the recalling worker's own starting commit.
11. The conductor can still list and remove kept notes with `rule_list` and `rule_remove`.
12. Rules are written so that the release before this one still starts and ignores what it cannot express.
