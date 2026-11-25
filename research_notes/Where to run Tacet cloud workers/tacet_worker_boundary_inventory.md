# Tacet worker boundary: inventory of everything the gateway does on, in or to a worker's machine and directory

Scope and method: read-only investigation of the checkout at `/home/user/Tacet` (HEAD `0e3830f`; source unchanged since `7d165d7`, the later commits only add research notes). `src/gateway.ts` (3,972 lines) was read in full; `src/git/*`, `src/files/tracker.ts`, `src/files/sweep.ts`, `src/checks.ts`, `src/providers/*`, `src/adapters/*`, `src/agents/detect.ts`, `src/config.ts`, `src/mcp/forward.ts`, `src/server/http.ts` in full; `src/mcp/server.ts`, `src/mcp/upstream.ts`, `src/mcp/registry.ts`, `src/server/api.ts`, `src/settings.ts`, `src/core/types.ts`, tests and README by targeted reading. Citations are `path:line` relative to the repo root. "Cited Findings" are what the code says. "Inferences" are my reading or recommendation. No tests were run and no dependencies installed (`node_modules` is absent, which limits one question: see Q5 Gaps). This builds on `research_notes/Tacet cloud testing with AWS emulation/tacet_codebase_cloud_seams.md` and does not repeat its general architecture material.

Legend used in tables. **Needs**: `W` = the worker's own working tree; `M` = the main checkout / the one shared `.git` (refs, object store, integration worktree); `G` = gateway-local only (memory, storage, `.tacet/local/files`, gateway tmpdir). **When**: `sync` = inside a user/conductor request that waits for it; `bg` = background or timer; `life` = once at a lifecycle edge.

---

## 1. Inventory: every operation that crosses the would-be gateway/worker boundary

### Takeaway
Besides starting the agent process, the gateway process itself runs about 45 distinct `git`/filesystem/process operations against a worker's directory, reached from 26 call sites in `src/gateway.ts` (23 per-worker, 3 on the shared repo) plus 6 pull-request call sites and 4 places that hand `this.options.runner` to the adapter. None of them goes through `RunnerProvider`; all are `execFile`/`spawn`/`fs` in the gateway process with the worker's absolute path as `-C` or `cwd`. There are no filesystem watchers on worktrees: everything is pull (timer, end of turn, or request).

### Cited Findings

**1a. Git helper shape.** Every git call is `execFile("git", ["-C", <dir>, ...args], { windowsHide: true })` from the gateway process: `src/git/worktree.ts:19-22`, `src/git/merge.ts:10-13`, `src/git/changes.ts:27-30` (64 MB buffer, optional env), `src/files/tracker.ts:106-109` (10 s timeout), `src/files/sweep.ts:29-34` (sets `GIT_OPTIONAL_LOCKS=0`). The one streaming case is `spawn("git", ["-C", projectRoot, "cat-file", "blob", spec])` at `src/files/tracker.ts:681`.

**1b. Workspace creation and removal**

| # | Where (callee) | Called from (gateway.ts) | What runs, and in which directory | Needs | When / how often |
|---|---|---|---|---|---|
| W1 | `prepareWorkspace` `src/git/worktree.ts:30-61` | `:1185-1187` inside `requestWorker` (awaited before `worker_start` returns) | `git -C <projectRoot> rev-parse --is-inside-work-tree` (`:32`); `git -C <projectRoot> rev-parse --verify HEAD` (`:37`); `mkdir -p <projectRoot>/.tacet/local/worktrees` (`:44`, `:47`); `git -C <projectRoot> rev-parse --verify --quiet refs/heads/tacet/<slug(task)>` (`:49-53`); `git -C <projectRoot> worktree add -b tacet/<slug>-<workerId> <projectRoot>/.tacet/local/worktrees/<slug>-<workerId> <tacet/<slug> or HEAD>` (`:54`); `git -C <new worktree> rev-parse HEAD` (`:55`) | M, creates W | sync; once per worker. Skipped when `request.cwd` is given (`gateway.ts:1185-1186`), which only `startReview` does (`:3627`) |
| W2 | `holdsOnlyCommitted` `worktree.ts:64-70` | `:3804` in `closeWorker` | `git -C <W> status --porcelain --ignored` (`:66`) | W | life; once at stop/fail of an isolated worker whose file list is empty and stale |
| W3 | `removeIfUntouched` `worktree.ts:76-92` | `:3811` in `closeWorker` | `git -C <W> status --porcelain` (`:78`); `git -C <projectRoot> rev-parse --verify --quiet refs/heads/<integration>` (`:80-84`); `git -C <projectRoot> rev-list --count <base>..<branch>` (`:85`); `git -C <projectRoot> worktree remove <W>` (`:86`); `git -C <projectRoot> branch -D <branch>` (`:87`) | W + M | life; once per isolated worker at stop/fail (`gateway.ts:3799`, `:3810-3814`) |
| W4 | `existsSync(info.cwd)` | `:1385`, `:2342`, `:2476`, `:2657`, `:2879`, `:3610`, `:3688`; also `tracker.ts:278`, `:464` | plain existence test of the worker directory, used as "is the worktree still there" | W | sync and bg; before almost every other operation in this table |

**1c. Reading what a worker changed (throwaway-index staging)**

`withStaged` (`src/git/changes.ts:68-88`) is the common core: `mkdtemp(<gateway os.tmpdir()>/tacet-index-)` (`:69`); `git -C <W> rev-parse --path-format=absolute --git-path index` (`:72`); `copyFile(<that absolute index path>, <scratch>/index)` then `stat` + `utimes` to keep the original's times (`:76-80`); `GIT_INDEX_FILE=<scratch>/index git -C <W> add -A [<pathspec>]` (`:82-83`); the caller's diff; `rm -rf` of the scratch dir (`:86`). The base is `worker.baseCommit`, or for older records `git -C <projectRoot> merge-base <refs/heads/tacet/<slug> or HEAD> refs/heads/<branch>` (`:56-62`).

| # | Where (callee) | Called from | What runs | Needs | When / how often |
|---|---|---|---|---|---|
| C1 | `workerChanges` `changes.ts:95-98` | `gateway.ts:1389` (`whatWasLeft`, during a stop); `:2345` (`chat_block` type `changes` with `worker_id`); `:2660` (`compareChanges`, overlap); `:3614` (`startReview` precondition); `:3691` (`runChecks` precondition) | `withStaged` + `git -C <W> diff --numstat -z --no-renames --cached <base>` (`:97`) | W (+ the index file under the shared `.git`; + M for the legacy `merge-base`) | `:2660` is bg: every `overlapEveryMs` (default 60 s) per running worker, driven by the 15 s `watchWorkers` tick (`gateway.ts:2571-2572`, `:528`), plus at the end of every turn (`:2851`) and once more at close when work is kept (`:3819`). The others are sync, once per stop / block / review / check run |
| C2 | `workerFileChanges` `changes.ts:108-125` | `tracker.ts:472-474` in `FileTracker.read` ← `gateway.ts:2480` (`refreshFiles`) | `withStaged` + `diff --numstat ...` and `diff --name-status -z --no-renames --cached <base>` in parallel (`:112`) | W | bg; end of every turn (`gateway.ts:2853`), and at close (`:3806`, `:3816`) |
| C3 | `workerFileDiff` `changes.ts:128-134` | `tracker.ts:279` ← `gateway.ts:2530` ← `GET /v1/workers/:id/files/:id/diff` (`src/server/api.ts:193-197`) | `withStaged` limited to one literal pathspec + `git -C <W> diff --cached --no-color --no-ext-diff --no-renames <base> -- :(literal)<path>` (`:131-133`) | W | sync with a GUI request; on demand |
| C3b | worktree-gone diff `tracker.ts:280-284` | same route | `git -C <projectRoot> --literal-pathspecs diff --no-color --no-ext-diff --no-renames <baseCommit> refs/heads/<branch> -- <path>` | M | sync; on demand, after the worktree was removed |
| C4 | `taskChanges` `changes.ts:141-145` | `gateway.ts:2207` (`pr_open` tool), `:2348` (`chat_block` `changes` with `task`) | `git -C <projectRoot> rev-parse --verify --quiet refs/heads/tacet/<slug>` (`:143`, `:32-36`); `git -C <projectRoot> diff --numstat -z --no-renames HEAD...refs/heads/tacet/<slug>` (`:144`) | M | sync; conductor-driven |

**1d. Commit and merge**

| # | Where | Called from | What runs | Needs | When |
|---|---|---|---|---|---|
| M1 | `commitAll` `src/git/merge.ts:26-36` | `gateway.ts:2289` (`task_merge` tool) | in W: `git add -A` (`:27`); `git diff --cached --quiet` (`:29`); `git config user.name` (`:18`); `git [-c user.name=Tacet -c user.email=tacet@localhost] commit -m "<task>: work by <agent> worker <id>"` (`:34`, identity fallback `:16-23`) | W (writes the worker's real index, its branch ref and objects) | sync; once per `task_merge` |
| M2 | `mergeIntoIntegration` `merge.ts:46-64` | `gateway.ts:2290` | `existsSync(<projectRoot>/.tacet/local/worktrees/<slug>-integration)` (`:48-50`); first time: `mkdir -p` + `git -C <projectRoot> worktree add -b tacet/<slug> <integration dir> HEAD` (`:51-52`); in the integration worktree: `rev-parse HEAD` (`:54`), `merge --no-ff -m "Merge <branch> into tacet/<slug>" <branch>` (`:56`); on failure `diff --name-only --diff-filter=U` (`:58`) and `merge --abort` (`:59`); on success `diff --name-only <before> HEAD` (`:62`) | M (integration worktree + the worker's branch ref by name) | sync; once per `task_merge` |

**1e. File list, viewer and kept copies (`FileTracker`, all in the gateway process)**

| # | Where | Called from | What runs | Needs | When / how often |
|---|---|---|---|---|---|
| F1 | `noteTool` `src/files/tracker.ts:159-181` | `gateway.ts:2462` (`trackWritten`) ← `onWorkerUpdate` `:2433-2435` | resolves each path the agent's tool call named against `worker.cwd` (`:165`), `statSync(abs)` (`:168`), `inspect` → `statSync` for size, mtime, birthtime (`:381-393`). Documented as synchronous "so it can sit in the path of every update" (`:155-157`) | W (paths as the agent reported them) | sync inside the ACP update handler; once per completed write/edit/delete/move tool call |
| F2 | `refresh` → `read` `tracker.ts:187-206`, `:463-548` | `gateway.ts:2480` (`refreshFiles`) ← `:2853`, `:3806`, `:3816` | `existsSync(W)` (`:464`); C2; `sweep` (`src/files/sweep.ts:41-175`): `git -C <W> rev-parse --show-prefix` (`:51`), `git -C <W> status --porcelain=v1 -z --ignored=matching --untracked-files=all -- .` (`:52`), then `lstat`/`readdir` walks of untracked and ignored folders, bounded to depth 6, 200 per directory, 500 total (`:18-22`, `:75`, `:95`, `:111`, `:122`, `:161`); `statSync` per listed row (`tracker.ts:500`, `:381`); `git -C <W> --literal-pathspecs ls-tree -r --name-only <base> -z -- <paths>` in chunks of 40 (`:506`, `:112-120`, `:30`); `git -C <W> ... check-ignore -z -- <paths>` (`:527`); `open`+read of the first 8,192 bytes of unknown-kind files (`:413-432`); `git -C <W> ... ls-files -z -- <paths>` (`:579`); `stat` + `copyFile` of documents/diagrams/images/data, files outside the worktree and declared artifacts into `<projectRoot>/.tacet/local/files/<workerId>/<fileId>` with limits 5 MB per file and 50 MB per worker (`:22-23`, `:576-618`, `gateway.ts:473`); `realpath` of file and W (`:623-631`); `git -C <projectRoot> cat-file -t <ref>:<path>` for `refs/heads/<worker branch>` and `refs/heads/tacet/<slug>` (`:646-657`) | W + G (copies) + M (`cat-file`) | bg; end of every turn and at close; one pass at a time per worker, 10 s budget (`:27`, `:436-461`) |
| F3 | `declare` `tracker.ts:209-256` | `gateway.ts:2508` (`declareArtifact`) ← worker's `artifact` tool via `/internal/tool` (`gateway.ts:1929`) | with `path`: resolve against `worker.cwd` (`:235`), `statSync` (`:238`), `realpath` containment check (`:243`), `ls-tree` (`:408`), sniff, `copyFile` into the store (`:251`); with `content`: write the bytes into the store (`:230`, `:562-573`) | W (path form) or G only (content form) | sync with the worker's tool call |
| F4 | `locate` `tracker.ts:259-269` | `gateway.ts:2525` ← `sendFile` `api.ts:293` | `realpath`+`stat` of the live file (`:634-643`); else `existsSync(kept copy)` (`:265-266`); else `cat-file -t` in `projectRoot` (`:267`, `:650`) | W, then G, then M | sync with a GUI file request |
| F5 | `openLocated` `tracker.ts:671-700`; range path in `api.ts:322-337` | `gateway.ts:2535` ← `api.ts:339`; `api.ts:325`, `:335` directly | `stat` + `createReadStream(<path in W or kept copy>)` (`:674-677`); or `git -C <projectRoot> cat-file -s <ref>:<path>` and a spawned `git cat-file blob` streamed and killed when done (`:679-699`); for audio/video ranges `statSync` + `createReadStream({start,end})` on the located path (`api.ts:325-335`) | W or G or M | sync with a GUI file request |
| F6 | `list`, `flush`, `load` `tracker.ts:134-153` | `gateway.ts:514`, `:1419`, `:2331`, `:2454`, `:2467`, `:2519`, `:3804` | storage and memory only | G | — |

**1f. Checks ("verify")**

| # | Where | Called from | What runs | Needs | When / how often |
|---|---|---|---|---|---|
| K1 | `runCheck` `src/checks.ts:18-63` | `gateway.ts:3701` in `runChecks` (`:3684-3711`) ← `verifyThenDeliver` `:3722` (after every `done` report when checks are configured, the worker is isolated and its directory exists: `:2879-2882`; re-run on recovery `:737-738`) and the `checks_run` tool (`:2259-2270`) | `spawn(check.command, { cwd: <W>, shell: true, env: { ...process.env, CI: "1", FORCE_COLOR: "0" } })` (`:23`); keeps the last 16,000 chars of stdout+stderr (`:12`, `:24-28`); kill on timeout or abort: `taskkill /T /F /PID <pid>` on Windows, else `child.kill("SIGKILL")` (`:30-34`); default timeout 10 minutes (`gateway.ts:3701`) | W (plus the project's whole toolchain on the gateway host) | bg relative to the worker's report, sync for `checks_run`; serialised across all workers through one promise chain (`gateway.ts:386`, `:3697-3706`); aborted by `closeWorker` (`:3777`) |
| K2 | `detectChecks` `checks.ts:69-80` | `src/settings.ts:182` | reads `<projectRoot>/package.json` scripts | M | once at gateway construction |

**1g. Pull requests (`GhPullRequests`, default provider `gateway.ts:3477-3479`)**

| # | Where | Called from | What runs | Needs | When |
|---|---|---|---|---|---|
| P1 | `push` `src/providers/pullrequests.ts:59-66` | `gateway.ts:3502` (`openPr`, only after the human answers the card: `:1022-1024`), `:2235` (`pr_update`) | `git -C <projectRoot> push --set-upstream <remote> tacet/<slug(task)>` | M + network | sync with card answer / tool |
| P2 | `open` `pullrequests.ts:68-77` | `gateway.ts:3503` | `gh pr create --head <branch> --title … --body … [--base …] [--draft]` with `cwd: projectRoot` (`:48-50`, `:69-72`) | M + network | once per PR |
| P3 | `status` `pullrequests.ts:79-116` | `gateway.ts:3536` (`pollPrs`), `:2243` (`pr_status`) | `gh pr view <n> --json state,headRefOid,statusCheckRollup,reviews,comments` (`:80`); `gh api repos/{owner}/{repo}/pulls/<n>/comments --paginate` (`:103`); `cwd: projectRoot` | M (for repo resolution) + network | bg every `pollSeconds` (default 60) while any PR is open (`gateway.ts:3515-3525`); sync for the tool |
| P4 | `failureLog` `pullrequests.ts:118-127` | `gateway.ts:3572` | `gh run view <runId> --log-failed`, `cwd: projectRoot` | network | bg, up to 3 per newly failed PR state (`gateway.ts:3570-3575`) |

**1h. Process spawns and process control**

| # | Where | Called from | What | Needs | When |
|---|---|---|---|---|---|
| A1 | `LocalProcessRunner.start` `src/providers/runner.ts:32-70` via `AcpAdapter.start` `src/adapters/acp.ts:149-154` | `gateway.ts:2748` (`startAndNote`) ← worker sessions `:2726-2741` (from `openWorker` `:2765`, `reopenWorker` `:757`, `:781`) and the conductor `:3843-3849`; `:1634` (`probeWorkflows`, `cwd: projectRoot`); `:1666` (`probeModels`, `cwd: projectRoot`); `src/commands/doctor.ts:39-42` (`cwd: tmpdir()`) | `spawn(command, args, { cwd, env: { ...process.env, ...spec.env }, stdio: pipe×3 })`; on Windows a non-Node command goes through a shell as one quoted string (`runner.ts:33-48`) | W as `cwd` for workers; M (`projectRoot`) for conductor and probes | once per session start; probes at most once per 10 min (models, `gateway.ts:64`, `:1657`) or 5 min (workflows, `:65`, `:1622`) per profile |
| A2 | `proc.kill()` `acp.ts:280`, `:320` → `child.kill()` `runner.ts:68` | `session.close()` at `gateway.ts:853`, `:1420`, `:1425`, `:1647`, `:1679`, `:1838`, `:2756`, `:2768`, `:3778`, `:3960` | default signal, the direct child only; `close()` then awaits `proc.exited` with no timeout (`acp.ts:318-322`) | agent process | life |
| A3 | `session.cancel()` = ACP `session/cancel` notification (`acp.ts:315-317`) | `gateway.ts:643`, `:850`, `:1341`, `:1357`, `:2723` | in-band protocol message, no signal | ACP stream | sync with stop/interrupt/clear |
| A4 | MCP helper processes | declared in `session/new` (`acp.ts:242-250`) from `gateway.ts:2399-2413` | started by the agent process itself, not by the gateway: `<process.execPath> [--import <tsx loader URL>] <abs path>/src/mcp/server.ts` (or `dist/mcp/server.js`) and one `forward.ts` per attached user server (`src/config.ts:28-31`) | agent host must have these paths | once per session |
| A5 | User-declared MCP servers | `McpHub.begin` `src/mcp/upstream.ts:582-598` → `StdioClientTransport({ command, args, env, cwd: projectRoot, stderr: "pipe" })` `:177` | spawned by the gateway; killed with `killTree` = `process.kill(pid, 0)` probe then `taskkill /T /F` on Windows or `process.kill(pid, "SIGKILL")` (`:78-93`, `:189-198`) | M (`cwd`), gateway host | once per server at start, restarted on exit |
| A6 | Agent detection | `detectAvailable` `src/agents/detect.ts:21-30` ← `gateway.ts:496` | `where`/`which <command>` (`:9`); `existsSync(~/.claude/.credentials.json)` or `ANTHROPIC_API_KEY` (`:14-15`) | gateway host | once at `listen()` |

**1i. Things that are not there.** No `fs.watch`/chokidar on worktrees: the only watcher in `src/` is the theme directory (`src/theme/store.ts:243`); "watch" in `gateway.ts` is the stuck-worker timer (`:2558-2585`). No `git fetch`, `pull`, `rebase`, `log` or `checkout` call exists anywhere in `src/` (the full list of git verbs used is: `rev-parse`, `worktree add/remove`, `branch -D`, `status`, `rev-list`, `merge-base`, `add`, `diff`, `commit`, `config`, `merge`, `merge --abort`, `ls-tree`, `ls-files`, `check-ignore`, `cat-file`, `push`). No pid of an agent process is read anywhere (pids appear only in `checks.ts:32`, `mcp/upstream.ts:81-88`, and the gateway's own pid file `commands/background.ts`).

### Inferences
- Classification by "who must be near the files":
  - Purely per-worker, could move wholesale into the worker's container: W2, W4, C1, C2, C3, M1, F1, F2 (except the `cat-file` and the copy destination), F3 path form, K1, A1.
  - Shared-repo, must be near the one integration repository: W1 (the branch point), W3's ref/branch half, C3b, C4, M2, F4/F5 git fallbacks, P1-P4, K2.
  - Mixed in one function today and would have to be split: `prepareWorkspace` (reads integration ref in M, creates W), `removeIfUntouched` (status in W, rev-list/branch delete in M), `withStaged` (index file physically under the main `.git`, scratch copy in the gateway's tmpdir), `FileTracker.read`/`settle` (walks W, copies into G, asks M).
- Hottest paths if each call became a network round trip: C1 (once a minute per running worker plus each turn end), F2 (each turn end; dozens of small git and stat calls per pass), F1 (every write tool call, synchronous). These argue for coarse operations ("give me this worker's change list", "scan and return rows") rather than a remote `git`/`fs` passthrough.
- `git add -A` under a throwaway `GIT_INDEX_FILE` (C1-C3) still writes blob objects into the shared object store even though the worker's index is untouched (general git behaviour, not stated in the repo). So even the "read-only" change listing is a writer of `.git/objects`.

### Gaps
- Run-time frequency numbers are the configured defaults; no measurement of how long C1/F2 take on a large repository exists in the repo.

---

## 2. Operations that act on the main checkout / shared repository, and how merge works

### Takeaway
There is exactly one merge in the code, into a per-task integration branch that lives in its own worktree of the main repository; nothing ever merges into the human's base branch (that happens through a pull request pushed from `projectRoot`, or by the human). The whole scheme assumes every worker's branch is a ref in the same `.git` as the integration worktree. Overlap detection, by contrast, is an in-memory comparison of per-worker file lists and needs no shared repository.

### Cited Findings
- Worker branch `tacet/<slug(task)>-<workerId>` is created by `git worktree add -b` run in `projectRoot` (`src/git/worktree.ts:42-45`, `:54`), so the ref is in the main repo's namespace and the worktree's metadata under the main `.git`.
- Later workers on a task start from the integration branch when it exists, else from the main checkout's `HEAD` (`worktree.ts:48-54`; comment "Later workers on a task build on what earlier ones merged, not on the original code" `:48`).
- `task_merge` (`gateway.ts:2271-2297`): refuses a worker with no branch, one still running, checks running or failed, a review in progress, or (when review is required) no approving review (`:2273-2288`); then `commitAll(worker.info.cwd, …)` in the worker's worktree (`:2289`) and `mergeIntoIntegration(projectRoot, taskId, branch)` (`:2290`); on success sets `info.merged = true`, drops overlaps, saves (`:2291-2295`); returns `{ committed_new_changes, merged, integrationBranch, files | conflicts }` (`:2296`, `merge.ts:38-40`).
- `mergeIntoIntegration`: integration branch `tacet/<slug(task)>` lives in the worktree `<projectRoot>/.tacet/local/worktrees/<slug>-integration`, created on first merge from `HEAD` of the main checkout (`merge.ts:47-53`); the merge is `git merge --no-ff -m … <branch>` run inside that worktree, naming the worker's branch (`:56`); a conflict is listed and aborted (`:57-60`). Doc comment: "lives in its own worktree so the human's checkout is never touched" (`:42-45`).
- No code merges an integration branch into the base branch. The only `merge` invocation in `src/` is `merge.ts:56`. Publishing is `git push --set-upstream <remote> tacet/<slug>` from `projectRoot` and `gh pr create` (`src/providers/pullrequests.ts:59-72`; `gateway.ts:3499-3503`); README: "When a task's work is merged into its integration branch, the conductor can open a pull request for it" (`README.md:412`).
- `taskChanges` diffs `HEAD...refs/heads/tacet/<slug>` in `projectRoot`, i.e. against whatever the human's checkout currently has checked out (`src/git/changes.ts:136-145`).
- Removal of an untouched worktree counts commits with `rev-list --count <integration or HEAD>..<branch>` in `projectRoot`, then `worktree remove` and `branch -D` there (`worktree.ts:80-87`).
- Reading a file after its worktree is gone falls back to `git cat-file` on `refs/heads/<worker branch>` or `refs/heads/tacet/<slug>` in `projectRoot` (`src/files/tracker.ts:645-657`, `:679-681`); the diff fallback compares `baseCommit` with `refs/heads/<branch>` in `projectRoot` (`tracker.ts:280-284`).
- `withStaged` asks git for the absolute path of the worker's index (`rev-parse --path-format=absolute --git-path index`, `changes.ts:72`) and copies that file with `fs.copyFile` (`:76`).
- Overlap detection: `compareChanges` reads one worker's change list with `workerChanges` (`gateway.ts:2660`), stores it on `worker.files`, and compares it by path with every other worker's cached `other.files` for workers that `holdsUnmergedWork` (`:2625-2629`, `:2665-2675`); the known-overlap sets are an in-memory map (`:404`); the conductor is told once per newly shared file (`:2676-2685`). Paths are relative to each worker's tree (`changes.ts:39-48`).
- A reviewer does not get a workspace: it is started with `cwd: info.cwd` of the worker under review (`gateway.ts:3627`) and its brief tells it to run `git status --short` and `git diff <baseCommit>` there (`src/conductor/briefs.ts:164-170`).
- A non-isolated worker (no git repo, no commit, or `worktree add` failed) runs directly in `projectRoot` (`worktree.ts:31-40`, `:57-60`; `gateway.ts:1221-1223`); it is never checked, merged or diffed (`gateway.ts:2273`, `:2339-2341`, `:3688-3690`).
- User MCP servers run with `cwd: projectRoot` (`src/mcp/upstream.ts:590`); README: "Servers run in your main checkout, not in a worker's worktree" (`README.md:626`).
- Conductor session and model/workflow probes run with `cwd: projectRoot` (`gateway.ts:3845`, `:1636`, `:1668`).

### Inferences
What breaks if each worker has its own clone in its own container (no shared `.git`):
1. **W1 branch point**: the worker's clone must be given the integration branch tip (or the main `HEAD` commit) explicitly; today it is resolved by ref name in the shared repo.
2. **M2 merge**: `git merge <branch>` by name fails unless the worker's commits were first transported (push to a shared remote, or fetch from the worker's clone, or a bundle). `commitAll` must run in the worker's container and be followed by a publish step that does not exist today.
3. **W3 cleanup**: "has no commits of its own" (`rev-list base..branch`) and `branch -D` assume the branch is visible centrally.
4. **C3b / F4 / F5 fallbacks**: reading a stopped worker's committed files from `refs/heads/<branch>` in `projectRoot` only works if the branch was published before the container went away. Uncommitted work in a discarded container is simply gone, whereas today "Anything with work in it is kept" (`worktree.ts:72-75`).
5. **`withStaged`**: must run entirely on the worker side (index path, scratch dir and `git add` all refer to the worker's filesystem).
6. **Reviewer co-location**: a reviewer shares the reviewed worker's directory, so it must run in the same container (a second agent process there) or in a container given the same branch plus uncommitted state.
7. **"Bring its branch up to date"**: the conductor tells workers to update from the integration branch (`briefs.ts:67`); with a shared `.git` the worker can `git merge tacet/<task>` directly. With separate clones the worker needs a remote it can fetch from.
- What does not break: overlap detection (pure list comparison in the gateway), check gating, review bookkeeping, PR polling.
- The shared-`.git` design also means the gateway and all agents are concurrent writers of one object store and one `worktrees/` admin area. On a network filesystem (design A below) this concurrency crosses hosts.

### Gaps
- The repo does not say how the human is expected to get an integration branch into their base branch other than the PR flow; no local "land" command exists.
- Behaviour of `git worktree` admin files and the index stat-cache trick (`changes.ts:73-80`) on NFS/EFS is not addressed anywhere in the repo.

---

## 3. Worker life cycle end to end, state, resume, and death mid-turn

### Takeaway
A worker is a record (`WorkerInfo` + queue + current message + transcript tail) persisted in the `workers` collection, plus an optional live `AgentSession`. Resume after a gateway restart needs four things to survive: that record, the worktree at the same absolute path, the branch in the repo, and the agent's own session store (outside Tacet). An agent process that dies mid-turn fails the worker permanently: there is no automatic restart or `session/load` outside gateway restart recovery.

### Cited Findings
**Start**
1. `worker_start` tool → `requestWorker` (`gateway.ts:1942-1959`, `:1147`). Profile is chosen from the request, a routing rule, the per-task choice, the default, or the single available agent; otherwise an agent-choice card (`:1150-1162`). Budget and the `maxWorkers` cap (default 8, counting only workers with a session or opening) are checked (`:1165-1172`).
2. Model resolved (`:1177`, `:1233-1236`), instructions/lessons gathered (`:1178-1180`), MCP servers resolved (`:1182`) — all before any worktree exists.
3. `prepareWorkspace` (`:1185-1187`), `WorkerInfo` built with `cwd`, `branch`, `baseCommit`, `isolated`, state `starting` (`:1189-1209`).
4. Brief composed (`workerBrief` / `workflowBrief` / raw) and placed as the first queue item (`:1210-1216`); the record is saved **before** the caller is answered (`:1218-1219`).
5. `openWorker` runs in the background (`:1224`): `startSession` → `startAndNote` → `adapter.start` with `cwd: info.cwd`, `model`, `mcpServers: this.mcpServer({role:"worker", workerId})` and four hooks (`:2726-2741`, `:2744-2760`); on success `info.sessionId` is stored, `worker.started` emitted, `pumpWorker` begins (`:2762-2775`).

**Turns**
6. `runWorker` (`:2790-2866`): while the queue has messages and state is `starting`/`idle`: prepend notices, set `current`, state `running`, `turns += 1`, save, emit `worker.turn_started` (`:2799-2817`); `await Promise.race([session.prompt(message), died])` (`:2819`); record the stop reason; if the worker neither reported nor asked, synthesise an unstructured report from its last text (`:2839-2847`), or for a workflow raise a "waiting for you" card (`:2836-2838`); state `idle`, save, emit `worker.turn_ended`, then `noteChanges` (overlap) and `refreshFiles` (`:2848-2853`).
7. During a turn, ACP `session/update` notifications arrive through `hooks.onUpdate` → `onWorkerUpdate` (transcript tail of 20,000 chars, tool table, usage, `worker.update` event; `:2415-2444`, `:324`); stderr lines → `worker.log` events (`:2736`).

**Questions and permission cards**
8. Worker tool `ask` → `/internal/tool` → `askQuestion` (`:1462-1502`): stored question, routed to a card (reserved categories or no conductor) or to the conductor; a timer (default 30 min) tells the worker to carry on (`:1447-1460`). The answer becomes the worker's next queued message (`:1524-1534`). This path is not tied to the agent process.
9. ACP `session/request_permission` → `decidePermission` (`:1841-1881`): auto-answer by reviewer rule, forwarded-MCP rule, or trust policy; otherwise a `permission` card whose resolver is an in-memory callback in `permissionWaiters` (`:372`, `:1871-1879`). ACP `elicitation/create` (form mode) → `askForAgent`, one card per field, also in-memory waiters (`:1556-1598`; `acp.ts:194-200`). Both block the turn inside the agent.
10. MCP tool-call approval cards hold the full arguments in the stored card action so the call can be made after a restart (`:234-235`, `:3046-3063`, `:3097-3114`).

**Stop / close**
11. `stopWorker` → `runStop` (`:1308-1381`): an idle worker with nothing outstanding is closed at once (`:1329-1334`); otherwise cards are expired, `session.cancel()`, wait up to 10 s for the loop (`:1340-1342`), then a summary turn `session.prompt(STOP_PROMPT)` raced against abort, a 90 s limit and `session.exited` (`:1347-1357`); then `whatWasLeft` from git (`:1370`, `:1383-1397`), state `stopped`, `closeWorker`, a `stopped` report to the conductor (`:1371-1377`).
12. `closeWorker` (`:3776-3822`): abort checks, `session.close()`, clear waiting state, close open questions and cards, a last file read when needed, `removeIfUntouched`, a last overlap read when work is kept, save, emit `worker.ended`.
13. Failed and stopped workers are terminal: `isOpen` is false (`:342`) and `enqueue` throws for them (`:1281-1284`).

**Gateway shutdown and restart**
14. `shutdown` saves every worker, flushes file lists, `session.close()` for each, saves the conductor, closes MCP, server and storage (`:1407-1439`). README: "Workers are suspended, not lost" (`README.md:87`, `:133`).
15. `recover` (`:680-744`) loads `workers`, `cards`, `conductor/state`, `ledger`, `state/agentChoice`, `state/dayUsage`, `questions`; rebuilds `LiveWorker`s without sessions (`:694-706`); expires open cards whose action is `permission` or missing ("The agent that was waiting for this answer is gone", `:715-721`); re-runs a check that was `running` (`:737-739`); calls `reopenWorker` only for workers that were `running`/`starting` or have queued messages (`:740-741`). Idle workers are reattached lazily when a message is enqueued and there is no session (`:1287-1288`).
16. `reopenWorker` (`:747-791`): if `info.sessionId` exists, `startSession(worker, profile, info.sessionId)` → ACP `session/load` (`acp.ts:252-258`); on success, an interrupted worker gets "Tacet was restarted while you were working. Continue…" at the front of its queue (`:758-760`), event `worker.recovered` `how: "resumed"` (`:764`). If load fails, the worker is restarted from scratch only when it "never finished a turn" (`turns === 0`, or `turns === 1` and interrupted with `current` set; `:754`, `:776-784`), re-sending `current`; otherwise it fails with "could not be resumed after a restart" (`:769-775`, `:787-790`).
17. `session/load` re-sends `cwd` and a freshly built `mcpServers` list (`acp.ts:255` spreads `sessionRequest`; `gateway.ts:2733` calls `mcpServer()` again, which issues a new token and uses the current gateway URL: `:2401-2402`). Replayed history is suppressed (`acp.ts:182-183`, `:254-257`).
18. Resume requires the agent to advertise `loadSession` (`acp.ts:238`, `:253`); the mock agent advertises `false` (`test/fixtures/mock-agent.ts:19`).

**Where per-worker state lives**
| State | Memory | Storage / disk | Citation |
|---|---|---|---|
| `WorkerInfo` (id, task, profile, agent, `cwd`, `branch`, `baseCommit`, `isolated`, state, `sessionId`, turns, model, mcp names and grants, report, verification, review, overlaps, usage, …) | `LiveWorker.info` | `workers/<id>.info` | `src/core/types.ts:62-117`; `gateway.ts:291-296`, `:2384-2387` |
| Queue, message in flight, transcript tail | `LiveWorker.queue/current/transcript` | same record | `gateway.ts:244-249`, `:2385` |
| Live session, turn loop, tool table, turn text, notices, repeat counters, watchdog clocks, cached changed-file list, lesson count, stop/abort handles | `LiveWorker` only | not stored | `gateway.ts:239-289` |
| Callback tokens | `tokens` map; set at `:1919`, read at `:499`, `:507`; never deleted | not stored | `gateway.ts:369`, `:1917-1921` |
| Questions | `questions` map + timers | `questions/<id>` | `gateway.ts:373-374`, `:1443-1445` |
| Cards and their actions | `cards`, `cardActions`; `permissionWaiters` callbacks memory-only | `cards/<id>` = `{card, action}` | `gateway.ts:370-372`, `:916`, `:925` |
| File list rows and copy index | `FileTracker.states` | `files/<workerId>`; bytes in `.tacet/local/files/<workerId>/<fileId>` | `src/files/tracker.ts:68-85`, `:558-560`, `:661-667` |
| Overlap pairs | `overlaps` map (memory); mirrored per worker in `info.overlaps` | via `info` | `gateway.ts:404`, `:2689-2694` |
| The work itself | — | worktree dir, branch ref, objects in the main `.git` | `src/git/worktree.ts:42-55` |
| Agent conversation | inside the agent process | the agent CLI's own session store (not in this repo) | `acp.ts:252-258` |

**What happens when an agent process dies**
- During the handshake: the adapter races every request against `proc.exited`, kills, and rewrites the error from the exit code and the last five stderr lines; "not installed or not on PATH" when stderr matches `not recognized|not found|ENOENT` (`acp.ts:215-221`, `:278-291`). `openWorker` then calls `failWorker` (`gateway.ts:2776-2779`).
- Mid-turn: `runWorker` builds `died` from `session.exited` and races it with the prompt ("A process that dies mid-turn would otherwise leave the prompt pending forever", `:2793-2797`, `:2819`); the rejection goes to `failWorker` (`:2855-2856`).
- `failWorker` (`:3754-3774`): state `failed`, `info.error` set; waits up to 500 ms for the exit code and, if non-zero, rewrites the error to "agent process exited with code N mid-turn" (`:3759-3764`); maps "authentication required" to a login message (`:3765-3767`); `closeWorker` (so an untouched worktree is removed, one with work is kept); the conductor receives a `blocked` report "The worker failed: …" (`:3769-3773`).
- Between turns: nothing observes `exited` while a worker is idle. The next `pumpWorker` call creates `died` from the already-resolved `exited`, so the next prompt rejects immediately and the worker fails (`:2783-2797`). Because `worker.session` is still set, `enqueue` takes the `pumpWorker` branch, not `reopenWorker` (`:1287-1289`), so `session/load` is not attempted.
- During a stop summary: `session.exited` is one of the raced outcomes and counts as "cut" (`:1356`).
- Conductor: same `died` pattern (`:3914-3917`, `:3935`); on failure the queue is dropped, the session closed, state `failed`, and the human is told "Send a message to restart it" (`:3952-3964`); the next message opens a new session.
- No test drives a real process death mid-turn: `MOCK_FAIL` is implemented in the fixture (`test/fixtures/mock-agent.ts:53`) but a grep for `MOCK_FAIL` in `test/`, `scripts/` and `src/` finds only the fixture itself.

### Inferences
- For remote workers, "the container was replaced" is the common failure, and today's behaviour for it is the harshest one: a worker whose process vanished while idle is failed on its next message even though its agent might support `session/load`. A remote design probably wants "session lost → try `reopenWorker`" as a new path; the pieces (`reopenWorker`, `canStartOver`) exist but are only reached from restart recovery.
- Resume is only possible if the agent's session store is on storage that outlives the container (a volume for the agent's home directory), and the checkout reappears at the same path the session was created with, since `cwd` is re-sent on `session/load`.
- Permission and elicitation cards cannot outlive the connection by construction (`:236-237`), so any transport drop while a worker waits on such a card loses the pending request even if the agent process survives.
- Tokens accumulate for the life of the gateway and are never revoked when a worker ends; with a network-reachable callback endpoint this deserves revocation on `closeWorker` (recommendation).

### Gaps
- Where Kiro, Claude Code and Codex keep resumable session data, and whether `session/load` works after the process moved to another machine with the same files, is not answered by this repo.
- `info.overlaps` is persisted but the `overlaps` map and `worker.files` are not rebuilt in `recover`; whether stale overlap flags are corrected after a restart was not traced further.

---

## 4. The ACP boundary: what crosses `AgentProcess`, and what assumes a local process

### Takeaway
The runner contract is five members: two byte streams, an exit promise, a stderr line callback and `kill()`. Everything else (session, prompts, cancel, permissions, model choice) is NDJSON inside the two streams. The gateway never uses an agent's pid or a signal by name; the local assumptions are subtler: paths inside ACP messages, inherited environment, unbounded waits on `exited`, a 500 ms exit-code window, and no notion of reconnect.

### Cited Findings
- `ProcessSpec` = `{ command, args, cwd, env? }`; `AgentProcess` = `{ stdin: WritableStream<Uint8Array>, stdout: ReadableStream<Uint8Array>, exited: Promise<{code, error?}> (never rejects), onStderrLine(listener), kill() }` (`src/providers/runner.ts:5-24`).
- The adapter connects with `app.connect(ndJsonStream(proc.stdin, proc.stdout))` (`src/adapters/acp.ts:213`). Requests it sends: `initialize` (`:231-237`), `session/new` (`:260`), `session/load` (`:256`), `session/set_config_option` or `session/set_model` (`:225-228`), `session/prompt` (`:309-312`); notification `session/cancel` (`:316`). Messages it receives: `session/update` notifications (`:178-193`), requests `elicitation/create` (`:194-200`) and `session/request_permission` (`:201-211`), both answered asynchronously after a human or policy decision.
- Client capabilities advertised: only `elicitation: { form: {} }` (`:234`). No file-system or terminal client capability is advertised, so the agent does its own file and command work on its own host. Of the agent's capabilities only `loadSession` is read (`:238`).
- Paths cross the boundary inside the protocol in both directions: `cwd` and MCP `command`/`args` go to the agent in `session/new`/`session/load` (`:242-250`, `:255`); tool-call `locations[].path` and diff `content[].path` come back (`:19-25`) and are then `stat`-ed on the gateway's filesystem (`src/files/tracker.ts:165-168`). The worker's `artifact` tool sends a `path` that the gateway resolves and reads locally (`tracker.ts:233-251`).
- stderr: every line goes to `hooks.onLog` (a `worker.log` event for workers, dropped for the conductor: `gateway.ts:2736`, `:3864`) and the last five lines are kept for start-up error text (`acp.ts:170-175`, `:284-290`).
- `kill()` is `child.kill()` with no argument and no process-tree handling (`runner.ts:68`). `close()` is `connection.close(); proc.kill(); await proc.exited` with no timeout (`acp.ts:318-322`); the start-up error path also awaits `proc.exited` unboundedly after `kill()` (`:280-283`). `Gateway.shutdown` awaits `session.close()` for every worker (`gateway.ts:1416-1423`).
- Timing assumptions on `exited`: `failWorker` gives the exit 500 ms to arrive (`gateway.ts:3759-3762`); the adapter comment "The connection can report 'closed' before the exit is observed; the exit says more" (`acp.ts:282`).
- Local-machine assumptions in `LocalProcessRunner`: `command === "node"` is replaced by `process.execPath`, and "is this Node" is decided by comparing with the gateway's own `process.execPath` (`runner.ts:35-36`); Windows `.cmd` shims need `shell: true` with hand-quoted arguments (`:33-37`, `:26-28`, `:45-48`); the child inherits `{ ...process.env, ...spec.env }` (`:41`); a write to a dead process is swallowed (`:60-61`).
- Start-up error classification matches shell error text in stderr (`/not recognized|not found|ENOENT/`, `acp.ts:286`).
- Model list wait is a 100 ms poll for up to 3 s raced with `diedEarly` (`acp.ts:68-69`, `:267-270`).
- Reconnect: none. A closed stream ends the session; `session/load` is only issued when a new process is started with `resumeSessionId` (`acp.ts:252-258`), which the gateway does only from `reopenWorker` and the conductor's `resumeId` (`gateway.ts:757`, `:3877-3892`).
- Backpressure: the contract is WHATWG streams (`Writable.toWeb` / `Readable.toWeb`, `runner.ts:64-65`); no other flow control exists in the adapter or gateway.
- `tacet doctor` constructs `new LocalProcessRunner()` and `new AcpAdapter()` itself with `cwd: tmpdir()` (`src/commands/doctor.ts:39-42`) and checks "installed" by `where`/`which` or `existsSync` of the script arguments on the local disk (`:18-27`).

### Inferences
- A network transport can satisfy `AgentProcess` as written if it provides: an ordered, reliable, bidirectional byte stream (a WebSocket or TCP stream to a small stdio shim in the container), a separate channel or framing for stderr lines, and an exit notification with code. Web-stream backpressure maps naturally onto a socket. Nothing in the gateway needs the pid.
- What a network transport needs that the interface does not express today:
  1. **A guarantee that `exited` resolves** after `kill()` and after a lost connection (synthesise `{ code: null, error }`), otherwise `close()` and therefore `shutdown()` hang.
  2. **Kill semantics for a tree**: `kill()` locally signals one child; remotely it should stop the task/container, which also takes the agent's MCP helpers and any commands it started.
  3. **A distinction between "transport dropped" and "process exited"**. Today both are "exited → worker failed". With a remote process that is still alive, a reconnect-and-continue would need ACP-level support (re-attaching a JSON-RPC stream mid-request is not something the adapter does), so the practical recovery is: declare the process dead, start a new one, `session/load`.
  4. **Start latency**: `Promise.race([... , diedEarly])` has no start timeout; a task that takes a minute to pull an image just makes `openWorker` wait, with the worker shown as `starting` and counted against `maxWorkers` (`gateway.ts:1169`). Probes (`probeModels`, `probeWorkflows`) are synchronous inside `worker_start` when the catalogue is cold (`:1177`, `:1654-1657`), which would put a container start in the conductor's tool call.
  5. **Environment**: `spec.env` is only the profile's `env`; everything else comes from the gateway's environment today. A remote runner has to decide explicitly what the container gets.
  6. **Path namespace**: `spec.cwd` and the MCP helper paths are gateway-host paths; either the same paths exist remotely (design A) or the runner/worker host rewrites them (design B).
- The 500 ms exit-code window (`:3759-3762`) will usually miss a remote exit code, degrading the error text to the raw connection error. Harmless, but the message "agent process exited with code N mid-turn" would rarely appear.

### Gaps
- Whether `ndJsonStream` from `@agentclientprotocol/sdk` tolerates partial lines across network chunk boundaries and how it reports a half-closed stream could not be checked: the package is not installed in this checkout.

---

## 5. The MCP callback path, and whether agents could be given an HTTP MCP endpoint

### Takeaway
Each session is handed stdio MCP server specs whose command is the gateway host's Node binary and whose arguments are absolute paths into the gateway's own installation, with a loopback URL and a per-session bearer token in env. The helper scripts are stateless HTTP clients of two endpoints on the gateway. Tacet's ACP code only ever emits stdio entries and never reads the agent's MCP capabilities; the gateway serves no MCP-over-HTTP endpoint today.

### Cited Findings
- Spec construction: `mcpServer(caller)` returns `[]` if the server is not listening; otherwise takes `url = this.toolServer.url`, issues a token, and returns one entry named `tacet-conductor` or `tacet-worker` built from `nodeScript("src/mcp/server.ts")` with env `TACET_URL`, `TACET_TOKEN`, `TACET_ROLE` (+ `TACET_ARTIFACTS=1` for workers), plus one entry per attached user server named exactly as that server, built from `nodeScript("src/mcp/forward.ts")` with env `TACET_URL`, `TACET_TOKEN`, `TACET_MCP_SERVER` (`gateway.ts:2398-2413`).
- `nodeScript`: compiled package → `{ command: process.execPath, args: [<package root>/dist/…js] }`; source checkout → `{ command: process.execPath, args: ["--import", <absolute URL of the tsx loader>, <package root>/src/…ts] }` (`src/config.ts:7-11`, `:15-19`, `:28-31`). Reason given: "Agent and MCP processes start in a worker's own directory, where a bare `--import tsx` would not resolve" (`:15-18`).
- `McpServerSpec` is stdio-only by type: `{ name, command, args, env }`, documented as "A stdio MCP server the agent should start and connect to for this session" (`src/adapters/adapter.ts:40-46`). The adapter maps each to `{ name, command, args, env: [{name, value}] }` in `session/new` and `session/load` (`src/adapters/acp.ts:242-250`, `:255`). There is no `type`, `url` or `headers` field anywhere in that mapping, and `init.agentCapabilities` is read only for `loadSession` (`acp.ts:238`). A grep of `src/` and `test/` for `mcpCapabilities`, `McpServerHttp`, `type: "http"`, `type: "sse"` returns nothing.
- Token: `randomBytes(24).toString("hex")` stored in an in-memory `Map<string, Caller>` where `Caller` is `{role:"conductor"}` or `{role:"worker", workerId}` (`gateway.ts:214`, `:369`, `:1917-1921`). A new token is issued on every session start, including resumes (`:2402`). Tokens are never removed (only `.set` at `:1919` and `.get` at `:499`, `:507`).
- Endpoint: `POST /internal/tool` rejects any request with an `Origin` header (403), requires `Authorization: Bearer <token>` (401), reads a JSON body `{ tool, args }` capped at 1,000,000 bytes, and answers `{ ok: true, result }` or `{ ok: false, error }` with HTTP 200 (`src/server/http.ts:23`, `:53-67`). `GET /internal/tools?server=<name>` is the same for tool lists (`:68-80`). Both are handled before the public routes (`:81`), so the loopback `Host` allow-list in `createApi` (`src/server/api.ts:56-62`) does not apply to them. The server binds `127.0.0.1` only and reports its URL as `http://127.0.0.1:<port>` (`http.ts:93`, `:107`).
- Dispatch: the handler maps token → caller, "unknown token" otherwise, then `handleTool(caller, tool, args)` (`gateway.ts:497-502`). Worker callers may call only `ask`, `lesson`, `mcp.call`, `artifact`, `report` (`:1924-1939`); everything else is the conductor's switch (`:1941-2318`). `tools` maps to `mcpToolList` (`:506-510`, `:3142-3154`).
- Helper scripts: `src/mcp/server.ts` reads the three env vars, exits 2 if missing (`:13-19`), registers a static, role-dependent tool set with zod schemas (conductor tools from `:44`; worker tools `ask`, `lesson`, optional `artifact`, `report` at `:317-376`), forwards every call with `fetch(${url}/internal/tool)` (`:21-38`) and serves over `StdioServerTransport` (`:378`). `src/mcp/forward.ts` fetches the tool list once at start-up (`:25-38`, `:55`) and forwards each call as `mcp.call` (`:40-53`).
- Runtime needs of the helpers: Node, the package's own files at the given absolute path, `@modelcontextprotocol/sdk` and `zod` resolvable from there (`server.ts:9-11`, `forward.ts:9-11`), the tsx loader in a source checkout, and network reach to `TACET_URL`.
- Dependency versions: `@agentclientprotocol/sdk ^2.9.1`, `@modelcontextprotocol/sdk ^1.32.2` (`package.json:56-57`; lockfile pins 2.9.1 at `package-lock.json:60-61`).
- The gateway already acts as an MCP **client** over stdio, Streamable HTTP and SSE for user servers (`src/mcp/upstream.ts:12-14`), and the test fixture `test/fixtures/mock-mcp.ts` can serve MCP over HTTP or SSE (used at `test/mcp-registry.test.ts:548`, `:559`).

### Inferences
- For remote workers the stdio helper approach needs three things at once in the worker image: a Node binary at the gateway's `process.execPath` path (or a rewritten command), Tacet's `dist/mcp/server.js` and `forward.js` with their `node_modules` at the gateway's install path (or rewritten args), and a non-loopback `TACET_URL`. The gateway code that must change is small and concentrated: `mcpServer()` (`gateway.ts:2399-2413`), `nodeScript` (`config.ts:28-31`) and the bind/URL in `http.ts:93`, `:107`. A cheap way is to make the helper command/args and the advertised callback URL configurable per runner ("how do I start `tacet-mcp` over there, and what URL do I give it").
- HTTP MCP alternative: not supported by Tacet's code as it stands on either side. It would need (1) `McpServerSpec` to become a union with an `http` variant, (2) `acp.ts:244-249` to emit it, gated on the agent's advertised MCP capabilities, (3) an MCP Streamable HTTP server endpoint in the gateway that exposes the role-specific tool definitions now living in `src/mcp/server.ts` and the forwarded tool lists, authenticating by the same bearer token as a header. General knowledge, not verified here because the SDK is not installed: the ACP schema defines `http` and `sse` MCP server variants (`type`, `name`, `url`, `headers`) alongside stdio, and agents advertise support through `agentCapabilities.mcpCapabilities.{http,sse}`; stdio is the only transport every agent must support. So an HTTP endpoint would remove the "Tacet files inside the worker image" requirement only for agents that advertise HTTP MCP, and the stdio helper would have to stay as the fallback.
- Either way the callback endpoint stops being loopback. Its only protections are "no Origin header" and a bearer token sent in clear over `http://`; in a VPC that argues for a separate internal listener, TLS or a private network, and token revocation when a worker ends.
- A 1,000,000-byte request cap (`http.ts:23`) sits below the artifact tool's 1 MiB content limit (`tracker.ts:25`) once JSON overhead is added; this is already true locally and would simply carry over.

### Gaps
- **Not verifiable in this checkout**: the exact `McpServer` union and `McpCapabilities` types in `@agentclientprotocol/sdk@2.9.1`, and which of Kiro, Claude Code (`claude-agent-acp@0.109.1`) and Codex advertise HTTP MCP. `node_modules` is absent and no copy of the SDK exists elsewhere on this machine. This must be checked against the installed package or the published schema before choosing the HTTP route.

---

## 6. Agent profiles: commands, detection, host assumptions, models

### Takeaway
A profile is just `{ name, agent, command, args?, env?, entry?, tags?, installHint? }`. Built-in commands are either bare names resolved on the gateway host's PATH or, for Claude Code and the mock, the gateway's own Node binary plus an absolute path inside the gateway's `node_modules`/checkout. Detection inspects the gateway host only. Models are not part of launching: they are selected over ACP after the session opens.

### Cited Findings
- Profile shape: `src/core/types.ts:2-15`. Projects add or replace profiles by name through `profiles` in `.tacet/config.json` (`src/settings.ts:64-65`, `:88-92`).
- Claude Code: `command: process.execPath`, `args: [claudeAdapter()]` where `claudeAdapter()` resolves `@agentclientprotocol/claude-agent-acp/package.json` from the gateway's module tree and returns `<that dir>/dist/index.js`, falling back to `<package root>/node_modules/…` (`src/config.ts:33-41`, `:49-56`). Hint: "Log in to Claude Code (run: claude), or set ANTHROPIC_API_KEY" (`:55`).
- Kiro: `kiro-cli acp` (`config.ts:57-64`), hint "kiro-cli login". Codex: `codex-acp` with no args (`:65-71`), hint "npm install -g @agentclientprotocol/codex-acp, then sign in to Codex". Others: `opencode acp`, `goose acp`, `gemini --acp` (`:72-95`).
- Mock: only when running from source, `nodeScript("test/fixtures/mock-agent.ts")` (`config.ts:43-44`).
- Detection (`src/agents/detect.ts:21-30`): `mock` is never "available"; `claude-code` is available iff `ANTHROPIC_API_KEY` is set or `~/.claude/.credentials.json` exists on the gateway host (`:13-15`, `:24`); any profile whose command is `process.execPath` is available (`:25`); otherwise `where` (Windows) / `which` on PATH (`:7-11`, `:26`). It can be bypassed with the `availableProfiles` option (`gateway.ts:136-137`, `:496`).
- `available` feeds the default choice of worker agent, the "no usable agent was detected on this machine" error and the agent-choice card (`gateway.ts:1155-1161`, `:1249-1252`), the workflow profile (`:821-823`) and `worker_list` (`:2022-2024`).
- Launch: `profile.command`, `profile.args ?? []`, `profile.env` are passed straight to the runner with the worker's `cwd` (`src/adapters/acp.ts:149-154`). `profile.env` is not `${env:…}`-expanded (expansion exists only in `src/mcp/registry.ts:177-213`). Windows `.cmd` shims: `runner.ts:33-37`.
- Login problems surface late: `needsLogin` is hard-coded `false` in the adapter (`acp.ts:229`); the gateway recognises `authentication required` in an error text (`gateway.ts:3765-3767`, `:3956`).
- Models: sources are the request, a routing rule's `model`, or `review.model` for reviewers; there is deliberately no blanket worker default (`gateway.ts:1228-1236`); the conductor's model comes from options/config and can be changed at run time (`:466`, `:1752-1776`, `:3842`). A name is resolved to an agent model id by `resolveFor` against the agent's own list with aliases (`:1711-1724`; `src/models.ts`). The list comes from the catalogue cached in memory and in storage `state/models` (`:380`, `:494-495`, `:1695`), refreshed by a throwaway probe session started with `cwd: projectRoot` (`:1662-1686`) or noted for free from any fresh session (`:2744-2753`). Selection is `session/set_config_option` (when the agent exposes a model config option) or `session/set_model` (`acp.ts:225-228`, `:271-277`); the list is read from the `session/new` response or a later `config_option_update` (`acp.ts:77-112`, `:181`, `:265-270`).
- A profile `entry` makes every worker on it start with a workflow slash command (`types.ts:11-12`, `gateway.ts:1174`).
- Workflows list: another throwaway session with `cwd: projectRoot`, waiting up to 5 s for `available_commands_update` (`gateway.ts:1633-1649`).

### Inferences
- For remote workers every built-in profile needs a remote meaning: bare names (`kiro-cli`, `codex-acp`) work if the image has them on PATH; the Claude Code profile does not, because both its command (`process.execPath`) and its argument (an absolute path under the gateway's `node_modules`) are gateway-host paths. A cloud profile set should name commands that exist in the worker image (for example `node /opt/tacet/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js`), which the existing `profiles` config already allows.
- `detectAvailable` answers the wrong question for remote workers ("is it installed here"). `availableProfiles` is the existing override; a worker-host design could ask the image instead.
- Probe sessions are agent processes too. In a remote design they either run in a gateway-local agent install (then the gateway image still needs the CLIs and logins) or each probe is a container start. Caching in `state/models` softens this but the first `worker_start` naming a model on a cold catalogue blocks on a probe.
- Logged-in user profile directories (`~/.claude`, Kiro's and Codex's own stores) must exist inside whatever container runs the agent; only `ANTHROPIC_API_KEY` is an env-only path known to this code.

### Gaps
- How Kiro CLI and Codex authenticate headlessly, and where they store credentials and sessions, is not in the repo.

---

## 7. User-declared MCP servers with remote workers

### Takeaway
Confirmed: user MCP servers are started once by the gateway and shared; agents reach them only through `forward.ts` → `/internal/tools` and `/internal/tool`. Nothing in that path depends on where the agent runs, so it works unchanged for remote workers as long as the forwarder script can run next to the agent and reach the gateway URL. What does not carry over is anything that expected the server to see the worker's files.

### Cited Findings
- The hub starts every enabled, approved server whose `runs` is `gateway` (the default), with `cwd: projectRoot`, env expanded from the gateway's `process.env`, one connection per server shared by all callers (`src/mcp/upstream.ts:1-7`, `:577-598`; `gateway.ts:476-483`, `:2891-2903`). `runs: "agent"` is accepted but reported as "agent placement is not built yet" (`upstream.ts:605`; `src/mcp/registry.ts:32`, `:95`; `README.md:561`).
- A worker's server set is fixed at start (`gateway.ts:1182`, `:1204`) and re-judged on resume (`:2982-3007`); each becomes a `forward.ts` entry (`:2411`).
- `forward.ts` is stateless: one `GET /internal/tools?server=<name>` at start-up, then `POST /internal/tool` with `{ tool: "mcp.call", args: { server, name, arguments } }` per call (`src/mcp/forward.ts:25-53`).
- Gateway side: `mcpToolList` checks the server was given to this caller, waits up to 20 s for readiness, filters to read-only tools for reviewers (`gateway.ts:3142-3154`, `:3013-3018`); `mcpCall` checks the caller's set and the tool, applies the project's per-tool rules and trust mode, raises an approval card for workers when needed, then calls the upstream (`:3156-3204`, `:3024-3064`). An approved call is made later by the gateway and its result delivered as the worker's next message (`:3097-3114`).
- The agent's own permission prompt for a forwarded tool is auto-allowed by matching the request title against the server's tool names (`gateway.ts:1883-1894`).
- README: "Servers run in your main checkout, not in a worker's worktree, so one that writes files should wait for agent placement" (`README.md:626`); servers needing interactive OAuth are unsupported (`README.md:575`, `:624`, per the earlier notes).

### Inferences
- Unchanged with remote workers: declaration, approval, start/restart, tool caching, rules, cards, auditing (`mcp.call` events), secrets expansion (stays in the gateway, so worker containers never see the server's credentials — an advantage of the current design).
- What would not work or changes character:
  1. The forwarder is one more Tacet script that must exist in the worker image (same problem as `server.ts`, Q5).
  2. Servers that operate on files relative to their `cwd` act on the gateway's main checkout, which in a remote design is not even on the worker's machine; the README's local caveat becomes absolute.
  3. Local-only servers that the human runs on their workstation (a browser, a desktop app bridge) are reachable only from wherever the gateway runs.
  4. Every tool call adds a network hop worker → gateway → server; results are capped and truncated in the hub (`upstream.ts:60-75`) so payload size is bounded.
  5. `runs: "agent"` is the hook the code already reserves for "start this server next to the agent"; a worker-host design is the natural place to build it.

### Gaps
- None specific; the path was read end to end.

---

## 8. Evaluation of three seam designs against the inventory (all inference / recommendation)

### Takeaway
(A) is the smallest code change but keeps every awkward operation and adds cross-host concurrent git on a network filesystem. (C) changes nothing at the worker boundary and is the honest "first cloud" step. (B) is the only design that gives per-worker isolation and independent clones; it needs a new workspace interface of roughly a dozen coarse methods, a split of four mixed functions, and a publish step for merges, touching about 26 call sites in `gateway.ts` plus the internals of `FileTracker`.

### Cited Findings (code facts each evaluation rests on)
- Only the agent process goes through an injectable seam: `runner` is passed at `gateway.ts:1637`, `:1669`, `:2730`, `:3846`; `adapter.start` is called at `:1634`, `:1666`, `:2748`.
- Direct workspace call sites in `gateway.ts`: `prepareWorkspace` `:1187`; `workerChanges` `:1389`, `:2345`, `:2660`, `:3614`, `:3691`; `taskChanges` `:2207`, `:2348`; `commitAll` `:2289`; `mergeIntoIntegration` `:2290`; `runCheck` `:3701`; `holdsOnlyCommitted` `:3804`; `removeIfUntouched` `:3811`; `existsSync(info.cwd)` `:1385`, `:2342`, `:2476`, `:2657`, `:2879`, `:3610`, `:3688`; `FileTracker` entry points `:2462`, `:2480`, `:2508`, `:2525`, `:2530`, `:2535`. Total 26. Pull-request provider calls: `:2235`, `:2243`, `:3502`, `:3503`, `:3536`, `:3572` (6). MCP spec builder: `:2399-2413` (1).
- `FileTracker` is constructed with `projectRoot`, `storage`, `storeDir` and only ever receives a `TrackedWorker` with a local `cwd` (`gateway.ts:470-475`, `:2448-2450`; `src/files/tracker.ts:33-52`). `api.ts:325`, `:335` read a located path directly.
- `PullRequestProvider` methods take `projectRoot` (`src/providers/pullrequests.ts:34-42`).
- Composition root hard-wires local providers (`src/settings.ts:151-168`, per the earlier notes).
- Checks inherit the gateway environment and run project commands through a shell in the gateway process (`src/checks.ts:23`).

### Inferences

**(A) Thin remote runner: only the agent process is remote; workspace on a shared filesystem mounted at the same path in both**

Must change:
- New `RunnerProvider` implementation (start task, stream stdio, map exit, stop on `kill()`), satisfying the extra guarantees in Q4.
- `src/config.ts:28-31` / `gateway.ts:2399-2413`: helper command and paths valid in the worker image, or identical install paths in both images; `src/server/http.ts:93`, `:107`: bind and advertise a reachable address.
- Profiles: replace the `process.execPath`-based Claude profile (`config.ts:52-53`); `runner.ts:35-36` logic is local-only and stays in the local runner.
- `src/agents/detect.ts` → use `availableProfiles` or a remote check.
- Explicit environment for the remote process (today `runner.ts:41`).
- `src/settings.ts:151-168`: a way to select the runner.
- `gateway.ts` itself: essentially one function (`mcpServer`), nothing else.

Remains awkward:
- All of W1-W4, C1-C4, M1-M2, F1-F5, K1 still run in the gateway container against the shared mount. So the gateway image needs git plus the project's entire toolchain for checks, and untrusted project commands (`npm test`) still execute inside the gateway (K1).
- Two hosts write one `.git` concurrently over a network filesystem: agent-side `git` in the worktree versus gateway-side `add -A` with a throwaway index every minute (C1), `status` sweeps (F2), commits (M1) and merges (M2). The index-copy logic deliberately depends on file times ("Git trusts a file's size and time only when the file is older than the index", `src/git/changes.ts:73-76`); cross-host clock skew and NFS attribute caching are new failure modes. `birthtimeMs` is used to guess "created" (`src/files/tracker.ts:391-393`), which network filesystems often do not provide (general knowledge).
- F1's synchronous `statSync` on every write tool call becomes a network filesystem call in the ACP update path.
- Windows path/case handling in the tracker (`tracker.ts:89-98`) versus Linux containers only matters if the gateway is not also Linux.
- Conductor, probes, reviewers: reviewers share a worker's `cwd` (fine on a shared mount); conductor/probes need agent CLIs either locally or via the same remote runner with `cwd: projectRoot` on the mount.
- Isolation gain is small: every worker container mounts the whole repository including other workers' worktrees and the main `.git`.

**(B) Worker host: a small Tacet process in each worker container owns that worker's checkout, git operations, checks and agent process; the gateway talks to it over one protocol**

Protocol operations derived from the inventory (each row of Q1 that is `W` must be reachable; each `M` row stays with the gateway or an "integration repo" service). Proposed minimal interface, in two halves so that a `LocalWorkspaces` implementation is today's code moved behind it and a `RemoteWorkspaces` implementation is an RPC client:

```ts
// One per worker. Local impl = today's functions on a worktree path; remote impl = RPC to the worker host.
interface WorkerWorkspace {
  /** W1. Creates the tree. Local: git worktree add. Remote: clone/fetch `base` from `source`, create branch. */
  prepare(input: { taskId: string; workerId: string; base: { ref?: string; commit?: string }; source: RepoSource }):
    Promise<{ cwd: string; branch?: string; baseCommit?: string; isolated: boolean; note?: string }>;
  /** W4. Replaces every existsSync(info.cwd). */
  exists(): Promise<boolean>;
  /** C1 + C2. Throwaway-index staging happens wherever the tree is. */
  changes(opts?: { limit?: number; withStatus?: boolean }): Promise<{ branch: string; files: FileChange[]; truncated: boolean }>;
  /** C3. */
  fileDiff(path: string): Promise<string>;
  /** F1 (batched, async), F2's sweep + ls-tree + check-ignore + ls-files + sniff, F3's path checks. Returns rows, not raw fs calls. */
  scanFiles(input: { since: string; known: string[]; reported?: string[]; deadlineMs: number }):
    Promise<{ rows: ScannedFile[]; truncated: boolean }>;
  /** F4/F5 and kept copies: bytes of one file inside the tree (link-checked on the worker side), optionally a range. */
  readFile(path: string, range?: { start: number; end?: number }): Promise<{ size: number; stream: ReadableStream<Uint8Array> } | undefined>;
  /** K1. */
  runCheck(check: Check, timeoutMs: number, signal?: AbortSignal): Promise<CheckResult>;
  /** M1, plus the step that does not exist today: make the commits reachable by the integration side. Local: no-op beyond commit. Remote: push the branch. */
  commitAndPublish(message: string): Promise<{ committed: boolean; branch: string; head: string }>;
  /** W2 + the worker-side half of W3. */
  holdsOnlyCommitted(): Promise<boolean>;
  isClean(): Promise<boolean>;
  /** Local: git worktree remove. Remote: stop the container / delete the volume. */
  dispose(): Promise<void>;
  /** A1. The existing AgentProcess contract, started inside the workspace. A reviewer is a second start on the same workspace. */
  startAgent(spec: { command: string; args: string[]; env?: Record<string, string>; mcp: McpHelperSpec[] }): Promise<AgentProcess>;
}

// One per project, next to the main/integration repository. Local impl = today's code on projectRoot.
interface IntegrationRepo {
  /** Half of W1: where a new worker on this task starts from. */
  baseFor(taskId: string): Promise<{ ref: string; commit: string }>;
  /** M2. Remote: fetch the published branch first. */
  merge(taskId: string, branch: string): Promise<MergeResult>;
  /** C4. */
  taskChanges(taskId: string): Promise<Changes | undefined>;
  /** Half of W3: unmerged-commit count and branch deletion. */
  branchHasOwnCommits(taskId: string, branch: string): Promise<boolean>;
  deleteBranch(branch: string): Promise<void>;
  /** C3b, F4/F5 fallbacks once a workspace is gone. */
  diffCommitted(baseCommit: string, branch: string, path: string): Promise<string>;
  readCommitted(ref: string, path: string): Promise<{ size: number; stream: ReadableStream<Uint8Array> } | undefined>;
}

interface WorkspaceProvider {
  forWorker(info: Pick<WorkerInfo, "id" | "taskId" | "cwd" | "branch" | "baseCommit" | "isolated">): WorkerWorkspace;
  integration(): IntegrationRepo;
}
```

Notes on the shape:
- `PullRequestProvider` (P1-P4) already is the interface for the remaining `M` + network operations and can stay as is, running beside `IntegrationRepo`.
- `startAgent` returning `AgentProcess` keeps `AcpAdapter` untouched; `RunnerProvider` becomes "the local implementation of `startAgent`". `McpHelperSpec` lets the worker host supply its own paths for `server.js`/`forward.js` (or be told an HTTP MCP URL), which removes the gateway-host-path problem of Q5.
- `scanFiles` is deliberately coarse: `FileTracker.read` makes dozens of small git and stat calls per pass (Q1 F2). The gateway keeps the list, ids, kinds policy, storage document and kept-copy store; the worker host does the walking and returns rows; copies are pulled with `readFile`.
- `cwd` in `WorkerInfo` becomes a worker-host-side path that the gateway never dereferences.

Size of the refactor:
- `src/gateway.ts`: 26 call sites rerouted (23 to `WorkerWorkspace`, 3 to `IntegrationRepo`: `:2207`, `:2290`, `:2348`), the 7 `existsSync` among them becoming awaited calls (two sit in synchronous methods: `recordReport` `:2879` and `refreshFiles` `:2476`, which need small restructuring); 4 `runner` hand-offs and `mcpServer()` adjusted; plus one new path for "session lost → reopen" (Q3). No change to cards, questions, conductor, schedules, MCP hub, events, storage.
- `src/git/worktree.ts`, `merge.ts`, `changes.ts`: `prepareWorkspace` and `removeIfUntouched` split into worker-side and repo-side halves; the rest moves behind the interface unchanged as the local implementation.
- `src/files/tracker.ts`: the largest piece. About 20 direct `fs`/`git` sites (`statSync` `:168`, `:238`, `:381`; `realpath` `:323`, `:625-626`; `open` `:422`; `stat`/`copyFile` `:595-606`; `existsSync` `:266`, `:278`, `:464`, `:553`, `:598`; `git` `:283`, `:408`, `:506`, `:527`, `:579`, `:650`, `:680-681`) to be regrouped into `scanFiles`/`readFile`/`readCommitted`; `noteTool` must stop being synchronous.
- `src/server/api.ts:322-337`: range reads go through `readFile` instead of `createReadStream` on a local path.
- `src/checks.ts`: moves behind `runCheck` unchanged; the cross-worker serialisation (`gateway.ts:3697-3706`, justified by shared ports and caches, `README.md:408`) becomes unnecessary for remote workers and could be per-provider.
- New code: the worker-host process and its transport; a `RemoteWorkspaces` client; a publish/fetch step; image build.

Remains awkward in (B):
- Merge needs a rendezvous for commits (a remote both sides can reach, or gateway-initiated fetch from the worker host). Until a worker's branch is published, its work exists only in its container; today's guarantee "anything with work in it is kept" needs an explicit persist-on-stop.
- Reviewer co-location (second agent in the same container, or a second container from the published branch, which loses uncommitted files the review brief expects to see through `git status`).
- A worker told to "bring its branch up to date with the integration branch" needs fetch access to that branch.
- Kept copies and the file viewer for a stopped worker depend on the container or its volume still existing, or on eager copying at stop.
- Conductor and probes still need an agent somewhere; simplest is a gateway-local agent install for the conductor and a "probe" operation on any worker host.
- Start latency of a container per `worker_start`, and `maxWorkers` becoming a real quota.

**(C) Whole gateway in one container: no seam**

Must change at the worker boundary: nothing. All inventory rows keep working because gateway, agents, checks and `.git` share one filesystem and loopback. What is needed is outside this inventory and already listed in the earlier notes (bind address, Host/Origin checks, auth provider, health route, port fallback).
Remains awkward: no isolation between workers or between workers and the gateway (same environment and credentials: `runner.ts:41`, `checks.ts:23`); one container must hold git, Node, every agent CLI with its login, `gh`, and the project's toolchain; capacity is one container's CPU/memory for up to 8 agents (`gateway.ts:1167`) with checks serialised; persistence needs a volume for the repository, `.tacet/local` (database, worktrees, kept copies) and the agents' home directories so `session/load` works after a task restart; a container restart behaves exactly like today's gateway restart (Q3), which is the best-tested recovery path in the suite (`test/m4.test.ts:118-228`).

Recommendation (mine): do (C) first; introduce the `WorkspaceProvider` seam of (B) with only the local implementation and re-run the existing suite against it, which is a pure refactor with tests as the safety net; build the remote implementation afterwards. Treat (A) as a trap: it looks cheapest but relocates none of the risky operations and adds shared-filesystem git.

### Gaps
- No measurement of how chatty a worker-host protocol would be on a real project; the call frequencies in Q1 are defaults read from code.
- The transport for `startAgent` on ECS (stdio shim over TCP/WebSocket versus ECS Exec) is outside this codebase investigation.

---

## 9. Tests: what exercises the worker life cycle, and what could become a contract suite

### Takeaway
Only `test/m1.test.ts` (and the `doctor` case in `m4`) drives a real agent process through `LocalProcessRunner` + `AcpAdapter` + the mock agent. Every other life-cycle test injects an in-test fake `AgentAdapter` and never starts a process, but does use real temporary git repositories and the gateway's real git/check/file code. So the suite splits cleanly into a small runner contract and a large workspace contract.

### Cited Findings
- Real process path: `test/m1.test.ts:44-53` builds the gateway with `new LocalProcessRunner()`, `new AcpAdapter()` and the `mock` profile with `MOCK_DELAY_MS=400` (`:35`). Its cases: two workers in parallel each in its own worktree and branch (`:63-86`), an unstructured report when `report` is never called (`:88-94`), `worker_send`/`worker_read`/`worker_list`/`worker_stop` (`:96-112`), the worker limit and unknown profiles (`:114-120`), worker-token restrictions (`:122-130`), the tool endpoint's token and Origin checks (`:132-147`), and the injected MCP server started directly from the test with `nodeScript("src/mcp/server.ts")` (`:149-184`).
- `AcpAdapter` is referenced by tests only in `test/m1.test.ts` (grep); also by `scripts/spike.ts:37-39` and `scripts/chat.ts`. `test/m4.test.ts:312-323` runs `checkAgent` (`src/commands/doctor.ts:33-76`) against the mock profile, a missing command, and `node -e "process.exit(3)"` ("exited with code 3"), which is the only test of a real process exiting.
- m1 assumes a shared filesystem with the worker: it asserts `existsSync(join(worker.cwd, "README.md"))` and lists branches in the repo from the test process (`test/m1.test.ts:74-80`).
- Fake-adapter pattern: a class implementing `AgentAdapter` whose sessions never exit (`exited = new Promise(() => {})`) and whose `prompt` is scripted, e.g. `test/stop.test.ts:17-61`, `test/verify.test.ts` (fake session and adapter at its lines 19-46), `test/m4.test.ts` (`World`, around `:36-59`). `LocalProcessRunner` is constructed but never used in these files (`test/stop.test.ts:84`).
- In those tests the "agent's" file writes are done by the test process itself into `session.options.cwd` (`test/verify.test.ts:112`, `:134-137`; `test/overlap.test.ts:121-127`), and worker tools are invoked by calling `gateway.handleTool({ role: "worker", workerId }, …)` directly (`test/verify.test.ts` `report` helper).
- Workspace-side coverage with real git: stop and "what was left" (`test/stop.test.ts:111-237`, 8 cases); checks, fix rounds, `checks_run`, merge after fix, timeout (`test/verify.test.ts:108-248`, 9 cases; the check command is a `node -e` one-liner, line 53 of the file); stuck-worker watchdog (`test/watch.test.ts:121-224`, 7 cases; no git dependence beyond set-up); overlap (`test/overlap.test.ts:117-190`, 5 cases); review in the worker's worktree (`test/review.test.ts:114-231`, 8 cases); contract + integration merge with conflict (`test/m2.test.ts:319`); file list, sweep, copies (`test/files.test.ts`, 33 cases) and the file HTTP API including diff, ranges, link escape, kept copies (`test/files-api.test.ts:117-254`, 13 cases); PR flow with `FakeGitHub` (`test/pr.test.ts`, per the earlier notes).
- Restart/resume coverage uses a fake adapter that "knows" session ids: `test/m4.test.ts:118-166` (running workers resume, idle ones wait), `:167-194` (cannot resume → restart or fail), `:195-225` (cards and questions survive), `:226-259` (conductor resume).
- `test/session-leak.test.ts:42` checks that a conductor that fails after its agent started closes that agent on every retry (fake adapter).
- Mock agent facts (`test/fixtures/mock-agent.ts`): imports only Node built-ins and `@agentclientprotocol/sdk` (`:8-11`); talks over its own stdin/stdout (`:83-88`); handles `initialize` (advertising `loadSession: false`, `:17-21`), `session/new` (returns a random id and ignores `cwd` and `mcpServers`, `:22`), `session/cancel` (`:23-25`) and `session/prompt` (`:26-81`); each prompt streams text, a plan, one `tool_call` titled "Write notes.md" gated by `session/request_permission`, and ends `end_turn` (`:37-80`). It writes no file and calls no MCP tool. Knobs: `MOCK_DELAY_MS` (default 150, `:13`), `MOCK_FAIL=1` exits with code 3 mid-turn (`:53`).
- `MOCK_FAIL` is not used by any test or script (grep over `test/`, `scripts/`, `src/`).
- The mock profile exists only when running from source and is launched as `<process.execPath> --import <tsx loader> <repo>/test/fixtures/mock-agent.ts` (`src/config.ts:19`, `:28-31`, `:43-44`). The compiled package contains only `src` → `dist` (`tsconfig.build.json`, `include: ["src"]`) and ships `bin`, `dist`, `themes` (`package.json:33-39`), so the fixture is not in an installed package.
- Tests are listed explicitly in the `test` script (`package.json:44`); Node ≥ 22.13 (`package.json:27-29`).

### Inferences
- **Runner contract suite** (re-runnable against a remote/containerised `RunnerProvider` or `WorkerWorkspace.startAgent`): the `m1` cases at `:63-120` and the `m4` doctor case, parameterised by runner. To be meaningful remotely they need two small changes: replace the test-host `existsSync(worker.cwd)`/branch assertions with assertions through the seam, and add the missing cases the mock already supports — `MOCK_FAIL=1` (mid-turn death → `failed`, conductor told, exit code text), kill-on-stop (`exited` resolves), and stderr line delivery.
- **Workspace contract suite** (re-runnable against a `WorkspaceProvider`): `stop`, `verify`, `overlap`, `review`, `m2:319`, `files`, `files-api`. These already isolate the agent behind a fake, so the only coupling to "local" is that the test writes files with `writeFileSync(join(cwd, …))`. A remote run needs a test hook on the worker host to write files into the workspace (or a mock agent that really writes), and the check command (`node -e …`) available in the worker image.
- **Resume**: cannot be tested with the current mock (`loadSession: false`). A contract suite for remote workers should extend the mock with an opt-in `session/load` (for example `MOCK_RESUME=1` keeping session ids in a file under its home directory) to cover "container replaced, session reloaded".
- **What the mock agent needs inside a container**: Node ≥ 22.13; the fixture file plus `@agentclientprotocol/sdk` resolvable from its location; either the tsx loader (to run the `.ts` directly, as `nodeScript` does) or a one-off compile/bundle to `.js`, since it is not in `dist`; stdin/stdout wired to the transport; the env knobs passed through `profile.env`. It needs no git, no network, no credentials, no Tacet MCP helper scripts and no writable workspace. Because it ignores `mcpServers`, it does **not** prove that the MCP callback path works from the container; a second fixture step (or a mock that calls `report`) is needed for that, plus Tacet's `mcp/server` script and a reachable `TACET_URL` in the image.
- A custom profile in the test (`{ name: "mock-remote", agent: "mock", command: "node", args: ["/opt/tacet/mock-agent.js"] }`) avoids the gateway-host absolute paths that the built-in mock profile carries. Note `detectAvailable` reports `agent: "mock"` as never available (`src/agents/detect.ts:23`), so tests must name the profile or pass `availableProfiles`, as existing tests do (`test/stop.test.ts:88-89`).

### Gaps
- The suite was not run here (brief: do not run tests; `node_modules` absent), so current pass/fail on Linux is unknown; the project itself marks Linux CI as experimental (earlier notes, `.github/workflows/ci.yml:19-30`).
- `test/files.test.ts`, `test/review.test.ts`, `test/pr.test.ts`, `test/mcp-forward.test.ts` and `test/mcp-permissions.test.ts` were surveyed by test names and grep, not read line by line; there may be further direct filesystem assumptions in them beyond the ones cited.
