# Dashboard, phases 0 and 1: build record

Plan: `design/plans/2026-11-25-dashboard-phases-0-1.md`. Spec: `design/2026-11-25-dashboard.md`.

Built 2026-11-25 on branch `ccr-86109db4-heaolt`, commits `ac8b876..b5344f0`.

## Result

- **Tasks:** all eight were built, each by a separate worker. Each passed an independent review on the first try, with no fix rounds.
- **Whole-branch review:** it found one critical problem, two important ones and nine smaller ones. One fix pass closed all twelve, and a scoped re-check confirmed it with no new critical or important problems.
  - **Critical:** landing checks ran `git status` in running workers' worktrees, which took their index lock.
  - **Important:** "Landed" never appeared when work was merged without a pull request.
  - **Important:** a project with many kept worktrees caused too many git calls on each refresh.
- **Final state, checked by the coordinator:**
  - `npm run typecheck` is clean.
  - The eight dashboard and command test files pass 94 of 94.
  - The fix pass's full `npm test` gave 843 pass, 0 fail and 1 skipped.
  - `npm run build:gui` builds.

## What has not been tested

- **Real agents.** The view was exercised only with the scripted mock agent (`--conductor mock --worker mock --trust ask`). The screenshots were taken in light and dark mode at 1280 and 390 px.
- **Hosted mode in a browser.** The API tests use the loopback listener. The routes sit behind the same sign-in path on the public listener, which was checked by reading the code.
- **A large real project after the performance fix.** The reviewer measured 120 kept worktrees before the fix. Nobody has measured after it. The fix shares one landing round per 2 s and caches closed worktrees' state for 60 s, and the tests count the git calls.
- **The React view itself.** It has no automated tests, because the repository has no DOM test setup. Its logic is in `gui/src/dashboard.ts` and is tested.
- **Other platforms.** Every run was on Linux, Node 22.23.5.

## Open items

1. **The first-start cost rebuild can count a session twice.** It needs two cost reports from one worker arriving while `load()` rebuilds the ledger from the event log, because held samples replay on top of the rebuild (`src/dashboard/service.ts`). This happens only on the first start after upgrading. Suggested closure: after a rebuild, skip held samples the log already holds.
2. **A closed worker's cached dirty state can be stale.** It can show "Not landed" for up to 60 s after `task_merge` or `checks_run` commits in that worktree (`src/dashboard/landed.ts`), and it corrects itself. Suggested closure: add `merged` to the cache entry's identity. `docs/dashboard.md` says only a person changes such a worktree, which is not quite true.
3. **A `git status` slower than 10 s reads as clean** for that round, and a timed-out `rev-parse` reads every task as "nothing".
4. **`/v1/metrics` reuses the latest landing round of any age.** Its `tasksQuiet` goes stale for a client that only reads metrics. The GUI refreshes attention every 60 s, so it is unaffected.
5. **A merged worker that takes another turn without being merged again,** and whose branch is then removed, reads "Ended" instead of "Landed". This is because the gateway clears `merged` on the next turn.
6. **The cost ledger is keyed per worker, not per session.** The rule that a lower total means a restart covers most restarts. A resumed session with a new id whose total exceeds the old one undercounts.
7. **`/v1/artifacts` performance and paging.** It copies every worker's file list on each call, and paging by `before` drops entries that share a timestamp.
8. **The spec's "open on Dashboard" setting** is not built. It is left for phase 2.
9. **"Show archived" and the Open filter interact badly.** "Show archived" forces the filter to All, but switching back to Open hides archived rows while the switch stays on.
10. **The data hook's timing is not tested.** That covers the 400 ms debounce, the 60 s refresh and dropping older responses. The logic would need to move into a DOM-free helper first.
11. **Upgrading an old project may bring a wave of Quiet items.** There is no bulk Archive, and the quiet threshold cannot be changed in the GUI until phase 2. This needs an owner decision.
12. **Smaller test gaps**, none blocking:
    - Tasks found only through a PR or only through the ledger.
    - The review kind in Needs you.
    - Unarchive of an unknown task.
    - Two unfinished tools in "doing now".
    - A restart during the rebuild.

## Rulings made during the build

Each is a decision the coordinator took without asking, in the order made, with what it costs if wrong.

1. **No separate worktree.** The session's own branch in a throwaway cloud container is already isolated, and pushes are allowed only to this branch. Cost if wrong: none.
2. **Needs you raises MCP items only for "unavailable".** A server waiting for approval already has its own card, and cards are not shown twice. Cost if wrong: an approval answered "Not now" leaves nothing in Needs you.
3. **The view has no DOM tests,** for the reason given under "What has not been tested". Cost if wrong: view regressions are caught only by screenshots and review.
4. **Timestamps for Needs you items without their own:**
   - an overlap uses the later `startedAt` of the two workers;
   - MCP and budget items use midnight UTC of the day;
   - a PR uses `openedAt`;
   - a schedule run uses `endedAt ?? startedAt`.

   Cost if wrong: a few items sort differently.
5. **Query values are checked at the HTTP layer.** `limit` and `quietDays` must be positive whole numbers, and `since` and `before` must be dates; otherwise the answer is 400 naming the parameter. Cost if wrong: a stricter API than needed.
6. **"Landed" hides only overlap items.** Failed, stuck, checks and review items for a landed task still show. The spec's only exits are resolved, archived and dismissed, and it forbids hiding a failed worker. Cost if wrong: old failures from before landing need a Dismiss or an Archive.
7. **Deferred:** a per-session cost key (open item 6), artifacts performance (open item 7) and the open-on-Dashboard setting (open item 8).
8. **Fixed in the single fix pass:**
   - the `/board` alias;
   - not caching spawn errors as "not an ancestor", and clearing the ancestry cache when HEAD moves;
   - date normalisation in queries;
   - no duplicate of the day's budget card;
   - quoting a failed worker's error in "Ask the conductor";
   - holding usage reports until the ledger has loaded;
   - the documentation corrections;
   - Needs you saying when it could not be read.
9. **Only the day's budget card hides the derived 80 % item.** A task's own budget card is a different limit. Cost if wrong: a task budget card and the daily item can both show.
10. **Open items 1 to 5 were parked after the re-check** rather than given a second fix pass. All are minor, and each corrects itself or is rare. Cost if wrong: as listed against each item.
