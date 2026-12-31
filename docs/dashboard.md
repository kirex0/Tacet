# Dashboard

The Dashboard is a screen of the web GUI. It answers three questions at a glance: what needs you, what your workers are doing now, and what happened to work that has gone quiet. Open it from the side nav or type `/dashboard` (or the old `/board`) in the message box. The count beside it in the nav is how many things need you.

| Section | What it shows |
| --- | --- |
| [Pulse](#pulse) | The conductor's state, workers, turns and cost today, open pull requests |
| [Needs you](#needs-you) | Every decision and problem that is waiting for you, oldest first |
| [Workers now](#workers-now) | What each open worker is doing, by task or by phase |
| [Artifacts](#artifacts) | The latest files workers handed over on purpose |
| [Tasks and older work](#tasks-and-older-work) | One row per task, with how it ended up |

The page keeps itself current. Each event from the gateway reads again only the lists it can change, a moment after the last one, and the tasks, Needs you and the pulse are read again every minute for what changes with the clock alone, such as a task going quiet. If what needs you could not be read, the section says so and why, and it is read again with the next event or minute.

## Pulse

- **Conductor:** ready, thinking, starting, stopped or off.
- **Workers:** how many are open, how many are waiting for an answer, and how many may be stuck.
- **Turns today:** worker turns since midnight UTC, against `budget.maxTurnsPerDay` when it is set (see [Budgets](workers.md#budgets)).
- **Cost today · workers:** see [How cost is counted](#how-cost-is-counted).
- **Open pull requests.**

## Needs you

One list, oldest first. It cannot be hidden. Each row has its own actions.

| Item | Actions |
| --- | --- |
| A card: a question, permission, rule, budget, pull request and so on | Answer it right there, as in the conversation |
| A worker that may be stuck | Open it, or stop it |
| A worker that failed and was not handed on to another agent | Open it, or ask the conductor what it suggests |
| Checks still failing on a worker's branch | Open the worker |
| A worker that changed what a check runs, such as the `test` script in `package.json` (the checks may still pass) | Open the worker |
| A review that asked for changes or gave no clear verdict | Open the worker |
| Two workers that changed the same files | Open either |
| A pull request whose checks fail, or that is ready to merge | Open the pull request |
| A schedule run that failed or is waiting for you | Open it on the Schedules screen |
| An MCP server that is unavailable | Open Settings |
| 80 % or more of the day's turn budget used | Open Settings |
| A task that has gone quiet | Open its latest worker, ask the conductor, or archive the task |

"Ask the conductor" sends it a message about the item and takes you to the conversation. For a failed worker, the message quotes what the worker reported, as the worker's words rather than yours.

An item that is already an open card shows once, as the card: a stuck worker with its stuck card, a schedule run with the card it is waiting on, or today's turn budget once its card is up.

### How an item leaves Needs you

A card leaves when it is answered. Cards are never dismissed.

Every other item is worked out from the state of your workers, pull requests, schedules and tasks, and that state does not reset on its own: a failed worker stays failed. So an item leaves in one of three ways:

1. **It is resolved.** What raised it changes: the worker is handed on, the checks pass (a later check run that shows no such change also clears the item about a changed check), the review is redone, the worker is merged (which also clears its review), the pull request merges. Overlapping files count only while neither worker's changes are merged and neither task is archived or landed. A task landing clears nothing else: a failed worker on a landed task stays until you archive the task or dismiss it.
2. **Its task is archived.** Archiving says you are done with a task, whatever state it is in. Its items leave Needs you.
3. **You dismiss it.** Every item that is not a card has **Dismiss**. A dismissal is kept against the item and the state that raised it, such as the time of the failure or the check run. If the same thing goes wrong again later, the item comes back.

Only you archive a task or dismiss an item, from the dashboard or through the [HTTP API](http-api.md#dashboard). The conductor cannot, so it can never hide a failure from you.

## Workers now

Grouped by task, open workers only. Switch to **Phase** for every worker in the four groups the old Board had: working, waiting on you, reported, closed.

Each row gives the agent and model and what the worker is doing now: the step of its plan in progress, else its latest tool call, else the first line of its last report. While a turn runs, it shows how long the turn has taken. Below that, when there is something to say: stuck, checks, review, files changed and artifacts, and how much of its context window is in use. Click a row to open the worker.

## Artifacts

The latest 12 files that workers declared with their `artifact` tool, newest first, with the task and when. Click one to read it. Every file a worker touched is on the Files screen; see [Files and artifacts](workers.md#files-and-artifacts).

## Tasks and older work

One row per task: its outcome, the phase and next step the conductor recorded, its workers by how they ended, its pull request and checks, and when anything last happened. A task appears even if the conductor never recorded it, built from its workers.

- **Open** shows tasks that are active, waiting on you, not in your branch, or quiet. **All** shows every task.
- **7 days**, **30 days** (the default) or **All time** limits the list by last activity.
- **Archive** hides a task from Open and from Needs you. **Show archived** lists archived tasks, under All, where **Unarchive** brings one back.

### Task outcomes

Each task has exactly one outcome, the first that applies:

| Outcome | Meaning |
| --- | --- |
| Archived | You archived it. |
| Active | At least one of its workers is open. |
| Waiting on you | It has an open card. |
| In your branch | Its pull request merged, or its work is in your current branch. |
| Not in your branch | Its work is still on a branch of its own, and something happened in the last 7 days. |
| Quiet | Its work is still on a branch of its own, and nothing has happened for 7 days. It also appears in Needs you. |
| Ended | Nothing is left to land: every worker stopped or failed without changes still on a branch. |

The API's outcome values are still `landed` and `unlanded`; "In your branch" and "Not in your branch" are what the Dashboard calls them. A task's row says where its work is: "Its work is on tacet/notes-app, not in master." The branch is the one checked out in your project folder.

**Land in `<branch>`.** A task that is not in your branch and has an integration branch has a button next to Archive. It raises the card "Merge notes-app into master?" that the conductor's `task_land` raises, and nothing changes until you answer it. See [Landing a task in your branch](workers.md#landing-a-task-in-your-branch). A task whose row says "can land" in the API (`canLand`) is one where the button is offered; it does not promise that landing will work, because Tacet checks your folder when you press it and says why if it cannot.

"In your current branch" means the tip of the task's integration branch, `tacet/<task>`, or of each worker branch with changes when there is none, is an ancestor of `HEAD` in your main checkout. Once a worker has been merged into `tacet/<task>`, that branch holds its work, even after the worker's own branch and worktree are removed; so merging `tacet/<task>` into your branch lands the task, whether Tacet does it for you or you do it yourself. A pull request closed without merging does not count as landed.

Changes left uncommitted in a closed worker's worktree are work that is not in your branch. Only you change such a worktree, so Tacet looks at it again at most once a minute. An open worker's worktree is never looked at: its task is active whatever it holds.

**Known gap:** a squash merge, or a rebase, made outside a pull request leaves new commits in your branch rather than the branch's own, so Tacet cannot see that the work arrived. Such a task shows as Not in your branch, then Quiet, until you archive it. Work merged through a pull request that Tacet follows counts as landed however it was merged.

## How work turned out

One row per agent and model, below the task list, for workers that have ended. Reviewers are left out, and so are workers still open. A model that was not named reads "agent's default". Every figure is a count written as "7 of 9", never a bare percentage:

| Column | What it counts |
| --- | --- |
| Workers | Ended workers. "(few)" marks a row with fewer than five. |
| Checks passed first time | Of the workers that had checks or conditions run, how many passed on the first report. Workers that were never checked are not in the total. |
| Sent back | Workers that were sent back at least once: checks failed, a condition was unmet, or it changed files a rule covers without having read that rule. Out of all the row's workers. |
| Approved first time | Of the workers a reviewer looked at, how many were approved in the first round. |
| Median peak context (tokens) | The middle value of the largest context each worker used, in tokens. Workers that reported none are left out. |
| Cost | What the agents reported, per currency. Currencies are never added together, and a dash means nothing was measured. |

Agents get different work, so these rows are not like for like. They cover all kinds of work together; [choosing by track record](agents-and-models.md#choosing-by-track-record) looks at one kind at a time. Each task row also shows, when its workers were measured, the total size of their briefs, the largest context any of them used and how many times they were sent back.

## How cost is counted

- **Cost today is cost incurred today**, by day in UTC. Agents report a running total per session; Tacet keeps the increase since that session's previous report. A total lower than the one before means the session restarted, and the new total is the increase.
- **Workers only.** The figure is labelled "workers" and leaves the conductor out.
- **Currencies are never added together.** Figures in different currencies are shown side by side, for example "$4.12 · 310 credits".
- **Nothing measured is a dash, never 0.** An agent that reports no cost adds nothing; when none has, the pulse shows "–".
- **History is kept.** The first time a gateway with the dashboard starts, it rebuilds the record from the usage already in its event log.

Budgets count turns, not money; see [Budgets](workers.md#budgets).
