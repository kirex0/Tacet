# Workers

A worker is one agent session doing one piece of work. This page follows a worker from start to merge: where it works, how it asks you things, how its "done" is verified, and what happens to its changes.

| Stage | What happens | Section |
| --- | --- | --- |
| Start | The conductor writes a brief; the worker gets its own worktree and branch | [Worktrees and branches](#worktrees-and-branches) |
| Work | It asks when a decision is not its to make; Tacet watches for overlap and for being stuck | [Questions and cards](#questions-and-cards), [Overlapping work](#overlapping-work), [Stuck workers](#stuck-workers) |
| Done | Tacet runs your checks before the report is believed | [Checks](#checks-verifying-done) |
| Review | A second agent can read the changes cold | [Independent review](#independent-review) |
| Merge | Its branch is merged into the task's integration branch | [Worktrees and branches](#worktrees-and-branches) |
| Ship | A pull request, followed to the end | [Pull requests](#pull-requests) |

## Worktrees and branches

Each worker runs in its own git worktree under `.tacet/local/`, on its own branch named `tacet/<task>-<id>`, cut from your current commit. Workers on the same task also get that task's shared contract in their brief, if the conductor set one: API shapes, file ownership, naming.

Finished work is merged into the task's integration branch, `tacet/<task>`. A later worker on the same task starts from that branch, so it sees what was merged before it. A merge with conflicts is not forced: the conflicting files are reported to the conductor. Work whose checks failed, or that lacks a required review, cannot be merged.

"Merged" here means merged into `tacet/<task>` and no further. That branch lives in its own worktree, so your project folder does not change and your own branch does not have the work yet. The conductor says where work is: "merged into `tacet/<task>`", and whether it is in your branch. To get it there, see [Landing a task in your branch](#landing-a-task-in-your-branch).

The worktree of a stopped worker that changed nothing is removed. Your own checkout is never touched by a worker, with one exception: in a folder that is not a git repository with at least one commit, there is nothing to cut a worktree from, so workers share your working folder, and Tacet says so.

A worktree keeps workers from overwriting each other. It is not a sandbox: an agent can still run any command it is allowed to. What it may run is decided by the [trust mode](configuration.md#trust-modes).

### Labels

Each worker has a label: a few words, at most 40 characters, saying what it is for, such as "Notes API" or "Empty-title check". The conductor gives it as `label` in `worker_start`. Without one, Tacet derives it: a reviewer is "Review of" and the label (or id) of the worker it reviews; a worker started on a workflow command takes the command's name; any other takes the first words of its brief, without a leading "Please" or "Your task is to". A worker that takes over another's work keeps that worker's label. The label is stored with the worker and shown beside the agent's name; the id stays what every command uses. Workers started before labels existed have none.

A worker shows one of these states:

| State | Meaning |
| --- | --- |
| `starting` | Its process and session are being set up |
| `running` | A turn is in progress |
| `waiting` | It has asked something and is waiting for the answer |
| `idle` | Its last turn ended; the session is open and can take another message |
| `done`, `failed`, `stopped` | It ended: with a report, with an error, or because it was stopped |

`/stop <worker>` stops a worker after it writes a summary of where it got to; `/stop <worker> now` skips the summary. Stopping Tacet suspends workers, and the next start resumes them.

The worker records who stopped it (`stoppedBy`: `human`, `conductor` or `tacet`). When you stop a worker, its report reaches the conductor with a line saying you stopped it yourself and that it should not restart it, replace it or hand its work on unless you ask. If the conductor's stop and yours meet, yours counts.

## Questions and cards

A worker that needs a decision asks instead of guessing. It names the kind of decision, may list options, and may say what it would choose and why.

| Category | Who answers |
| --- | --- |
| `acceptance_criteria`, `scope`, `destructive`, `spend_or_publish` | Always you |
| `other` | The conductor may answer, or pass it to you |

`alwaysHuman` in the config file changes which categories only you may answer. A question for you arrives as a card: in the terminal UI above the prompt, in the web GUI in the conversation and as a count on the Conversation tab. Answer with an option or in your own words. The worker waits, and other workers carry on.

Cards are also how Tacet asks you everything else that is yours to decide: confirming a new rule or schedule, opening a pull request, approving an MCP server or a tool call, keeping a lesson, raising a budget, and choosing an agent when `worker` is `ask`. Cards survive a restart. A card left unanswered can be sent to your phone as a [notification](automation.md#notifications).

## Checks: verifying "done"

When a worker reports that it is done, Tacet runs your project's checks on that worker's branch before anyone is told. The result comes from the commands' exit codes, not from the worker's account.

- **Passed:** the report is delivered, with a line saying which checks passed and how long each took.
- **Failed:** the failing output is sent back to the worker to fix, once. If it still fails, the conductor is told the work is not done, with the output.
- **Not checked:** the report says so and why, for example because the worker changed no files.

A worker sent back is asked to report again, and only the report it makes after that reaches the conductor. If it reported done more than once before it was sent back, none of those reports is delivered.

Work whose checks fail cannot be merged into the task's integration branch.

Checks are listed in `.tacet/config.json`. If you list none, Tacet uses the `typecheck`, `lint` and `test` scripts it finds in `package.json`. An empty list turns checking off.

```json
{
  "checks": [
    { "name": "typecheck", "command": "npm run typecheck" },
    { "name": "test", "command": "npm test" }
  ],
  "checkTimeoutSeconds": 600,
  "maxFixRounds": 1
}
```

Check runs are done one at a time across workers, since test suites often share ports and caches.

A check such as `npm test` runs a script from `package.json`, in the worker's own worktree, so a worker that edits that script changes what the check proves. When a check's command is `npm test`, `npm run <name>`, `npm run-script <name>`, `pnpm [run] <name>` or `yarn [run] <name>`, Tacet compares that script at the worker's base with the one in its worktree. If it differs, the verification records it as `changedChecks` (check name, script name, old and new text), the conductor is told on a "[Tacet]" line to confirm it is intended, and the Dashboard lists it under Needs you. This is information: it does not fail the checks or stop a merge.

### Conditions for one task

> The GUI and the terminal UI do not show the results yet.

Your checks are the same for every task. The conductor can also state what "done" means for one worker, when starting it. Tacet checks these itself when the worker reports done. It never runs a command for them; it only looks at files.

- `file`: a path, such as `docs/plan.md`, that must exist in the worker's directory.
- `changed`: at least one file the worker changed must match a pattern, such as `src/auth/**`.
- `only`: every file the worker changed must match one of a list of patterns, such as `src/auth/**` and `test/**`. A worker that changed nothing passes.

In a pattern, `**` matches any run of characters including `/`, `*` matches any run without `/`, and `?` matches one character that is not `/`. Paths are compared with forward slashes and the case must match.

A condition that is not met is handled like a failing check: the worker is sent back to fix it, using the same limit (`maxFixRounds`), and then the conductor is told the work is not done and which condition failed. A worker with conditions is checked even when your project has no checks and even when it changed no files. `changed` and `only` need the worker to have its own worktree; without one they count as not met. Work with an unmet condition cannot be merged.

## Landing a task in your branch

Landing merges a task's integration branch, `tacet/<task>`, into the branch you have checked out in your project folder. It is the one thing Tacet does to your own checkout, so it is always a card you answer, in every [trust mode](configuration.md#trust-modes): trust is about what workers may do in their own worktrees, and this is your folder.

There are two ways to ask. The conductor calls `task_land`, or you press **Land in `<branch>`** on the task's row on the Dashboard. Both raise the same card, titled "Merge notes-app into master?", and nothing changes until you answer it. It says how many files and lines it brings and from how many workers, that your project folder will change, and how to undo it. **Not now** changes nothing.

**What it does.** In your project folder, `git merge --no-ff -m "Merge tacet/<task>: <task goal>" tacet/<task>`. It is always a merge commit, so one task is one commit to revert and the history shows where it came from. Your git hooks run, as they would if you ran the merge yourself. It never pushes, and it never deletes the integration branch or its worktree. After a pull request you can still land, and after landing you can still open one.

**When it says no.** Tacet checks first, says why in a sentence, and raises no card and changes nothing when:

- your project folder is in the middle of a merge, rebase, cherry-pick, revert or bisect;
- it is not on a branch (HEAD is detached), or has no commits yet;
- the task has no integration branch yet, because nothing was merged with `task_merge`;
- the task is already in your branch;
- a worker on the task is still open with changes that are not merged yet. The sentence names the worker, with its label. Stop it or merge it first;
- tracked files have uncommitted changes. Any tracked change counts, not only one that overlaps. Commit or stash them; that is yours to run. Untracked files do not refuse.

These are checked again when you answer the card, because your folder may have changed while it sat open.

**When the merge fails.** A conflict with your branch, a hook that fails, or an untracked file the merge would overwrite: Tacet runs `git merge --abort`, checks that HEAD, the index and your files are as they were, and tells you and the conductor which files and why: "notes-app does not merge cleanly into master: server.js, package.json. Nothing was changed." Tacet does not resolve conflicts with your branch. Have a worker bring your branch into `tacet/<task>` and resolve it there, merge that worker, and land again. If git could not put the folder back, the message says so and tells you to run `git status`.

**Checks.** When the project has checks, Tacet runs them in the integration worktree before it asks, if that branch has moved since they last ran there (the result is kept in memory, so a restart runs them again). The card shows the result. Failing checks do not stop you: the card says which fail, the button reads **Merge anyway**, and **Not now** is where the focus starts. It is your branch.

**To undo it.** Straight after landing, before you commit anything else:

```
git reset --hard ORIG_HEAD
```

This also discards any uncommitted edits, which is why the card says "before you commit anything else". The durable undo, at any time, is to revert the merge commit and keep the first parent's side:

```
git revert -m 1 <sha>
```

`<sha>` is in the chat line "notes-app is now in master (a1b2c3d)." and in `git log`. Reverting a merge means a later land of the same branch brings only what came after it; see `git help revert` ("reverting a faulty merge").

**What the conductor is told.** On a "[tacet]" line: "notes-app is now in master (a1b2c3d)." or "notes-app does not merge cleanly into master: server.js. Nothing was changed." or, for "Not now", that the card was answered and nothing was changed.

## Pull requests

When a task's work is merged into its integration branch, the conductor can open a pull request for it, and Tacet then follows the pull request to the end.

- **Opening is your call.** The conductor proposes a title and description; you get a card and nothing is pushed until you agree. You can open it as a draft.
- **Failing checks come back.** Tacet reads the pull request once a minute. When a check fails, the conductor is told which one, with the end of its log, and sends a worker to fix it. The fix is merged and pushed to the same pull request.
- **Review comments come back.** New comments and reviews are passed to the conductor as information. Changes within the task are made and pushed; anything that changes what the task is goes to you.
- **You are told when it is ready,** when all checks pass, and when it is merged or closed.

This uses the GitHub CLI, `gh`, which you sign in to yourself; Tacet holds no token. Install it from https://cli.github.com and run `gh auth login`.

```json
{ "pullRequests": { "remote": "origin", "base": "main", "pollSeconds": 60 } }
```

## Overlapping work

When several workers run in parallel, Tacet watches which files each one changes. If two workers change the same file before either is merged, the conductor is told at once, while it is still cheap to sort out: merge one and bring the other up to date, or tell one to leave the file to the other. Both workers show the shared files in their panel.

Running workers are compared once a minute and at the end of every turn. Work that is already merged into the task's integration branch is not counted.

## Independent review

Checks show that work runs. A review asks whether it is right. The conductor can have a second agent review a worker's finished changes before they are merged.

- The reviewer starts with none of the first worker's conversation. It is told what the work was meant to do, reads the changes cold, and looks for what is wrong.
- It is also told the standing rules that fit the work, matched against the files the worker changed, under "The human's standing rules. A change that breaks one is a finding; name the rule." See [Reviewers](rules-and-lessons.md#reviewers).
- Its report begins with a verdict, `approve` or `request changes`, followed by findings with file and line.
- On `request changes` the conductor sends the findings back to the original worker and has the result reviewed again.
- A review is of the changes as they were. If the worker changes them afterwards, the review no longer counts.
- In `optional` mode the conductor cannot merge work whose review asked for changes. `task_merge` raises a card, "Merge worker `<id>`'s changes although the review asked for changes?", with **Merge anyway** and **Not now** (focus starts on **Not now**), and the conductor is told the human is being asked. Nothing merges until you answer, in any trust mode. **Merge anyway** merges as `task_merge` would, checking its other conditions again then; if the worker has changed its files since, nothing is merged and the conductor is told.
- A reviewer does not change files, and it closes itself once its verdict is in.

```json
{ "review": { "mode": "required", "agent": "codex", "model": "sonnet" } }
```

`mode` is `optional` (the default: the conductor decides when work needs a review), `required` (nothing is merged without an approving review) or `off`. `agent` names the profile that reviews; without it the reviewer is the same agent as the worker. `model` is the model reviewers run on; without it they run on the agent's own default. A routing rule for `phase:review` also works, for example "reviews go to Codex".

## Stuck workers

Tacet watches every running worker, so one that is going nowhere does not burn turns unnoticed.

- **Repeating itself:** after the same tool call six times in a row, with the same arguments, the worker is interrupted and told to try something else. If it does it again, you get a card.
- **Silent:** after 15 minutes with no output, you get a card that says what it last started.
- **One very long turn:** after 60 minutes in a single turn, you get a card.

The card offers three answers: keep waiting, interrupt it and ask where it is, or stop it and get a summary. You can also type a message, which interrupts the worker and is put to it straight away. A worker that is waiting on you is never counted as silent.

```json
{ "watch": { "repeatLimit": 6, "silentMinutes": 15, "maxTurnMinutes": 60 } }
```

Set a limit to 0 to turn that test off.

## Files and artifacts

Every file a worker creates, changes or deletes is listed against that worker, without the worker doing anything. The list is built from the paths in its tool calls, the diff of its branch, and a sweep for untracked and gitignored files, so a plan written to an ignored folder or a file written by a shell command is still found.

A worker can also point you at something on purpose with its `artifact` tool: a plan, a spec, a diagram, or a piece of text that has no file behind it (at most 1 MB). An artifact gets a title and is shown first.

When the conductor shows an HTML artifact in the chat, the web GUI draws it in place, in a sandbox with scripts off; Expand opens it full size.

A UI mockup is one card, posted when the conductor starts the worker with a `mockup` block (`worker_id`, `title`, and `device`: desktop, tablet or phone). While the worker builds, the card draws a wireframe of the page. When the worker declares its HTML file, the card reveals it, drawn at the device's width (1280, 834 or 390 px) and scaled to fit. Each revision the worker declares under a new name is a new version, picked from the card, and the card says when a worker is revising or waiting on you. If a worker is handed off, the card follows it. Expand opens the page in a full-window view. Links inside a mockup do nothing.

In the web GUI:

- The **Files** screen lists files by task, then worker, with the workflow the worker was started on.
- A worker's panel has **Files**, **Plan** and **Reports** tabs.
- The reader renders Markdown (tables, task lists, fenced code and Mermaid diagrams), images, tables, JSON and code, and shows the diff of a changed text file. Anything else gets a details card and a download.

In the terminal UI, `/files` lists every worker's files and `/files <worker>` one worker's. Reading them is done in the web GUI.

Things to know:

- At most 300 files are listed per worker.
- Documents, diagrams, images and data files are copied as they are found (up to 5 MB a file and 50 MB a worker), so they can still be read after the worker's worktree is removed.
- Text shown inline is cut at 2 MB; the download is the whole file.
- Content is served by an id from the worker's own list, never by a path, and always as something the page cannot run. An HTML file is shown as text unless you ask for a preview, which runs in a sandbox with scripts off.

The routes behind this are in the [HTTP API](http-api.md#workers-and-files).

## Budgets

```json
{ "maxWorkers": 8, "budget": { "maxTurnsPerDay": 200, "maxTurnsPerTask": 30 } }
```

`maxWorkers` is how many workers may be open at once (default 8); a profile's own `maxWorkers` limits one agent. `budget` counts worker turns, across all tasks in a day and on one task. When a limit is reached, work it covers is paused and you get a card offering to allow more turns or keep it paused. Without `budget` there is no limit.

Budgets count turns, not money. Cost is shown only when the agent reports it: per worker, and as today's total for workers on the [Dashboard](dashboard.md#how-cost-is-counted).
