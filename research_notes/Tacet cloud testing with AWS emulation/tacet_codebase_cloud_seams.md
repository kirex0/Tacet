# Tacet codebase: cloud-hosting seams and what an AWS emulator could test

Scope and method: read-only investigation of the checkout at `/home/user/Tacet` (HEAD `7d165d7`, 145 tracked files). Every citation is `path:line(s)` relative to that root. "Cited Findings" are what the code or docs literally say. "Inferences" are my reading or recommendation and are not stated anywhere in the repo. AWS service limits and behaviours mentioned in Inferences come from general knowledge, not from the repo, and were not verified here.

---

## 1. Runtime architecture: processes, gateway start-up, ports, front ends, agents, worktrees

### Takeaway
Tacet is one Node process (the gateway) per project that owns all state, binds one HTTP server to `127.0.0.1` (default port 4747), spawns every agent as a local child process speaking ACP over stdio, and runs `git` itself against worktrees under `<project>/.tacet/local/worktrees`. `tacet serve` is already a headless, SIGTERM-aware entry point, but loopback binding, loopback-only Host checks and absolute local paths are assumed throughout.

### Cited Findings
**Entry points and process model**
- `bin/tacet.mjs` runs `src/cli.ts` through `tsx` in a checkout, or `dist/cli.js` in an installed package — `bin/tacet.mjs:8-16`.
- Commands: `serve, start, stop, open, init, doctor, mcp, theme, status, help, version`; anything else is the TUI — `src/cli.ts:31-33`.
- `tacet serve`: refuses if a gateway already runs for the project, builds the gateway, `await gateway.listen()`, writes a "running" record, prints a one-time sign-in link, then waits for `SIGINT`, `SIGTERM` or a shutdown request and calls `gateway.shutdown()` — `src/cli.ts:156-172`.
- `tacet start` spawns `serve --detached --cwd <project>` as a detached child with stdout/stderr appended to `.tacet/local/gateway.log`, and polls up to 45 s for it to come up — `src/commands/background.ts:73-102`, `:15-16`.
- One gateway per project, enforced by a state file `.tacet/local/gateway.json` holding `{pid, url, token, startedAt, background}` written with mode `0o600`; liveness is `process.kill(pid, 0)` plus a `GET /v1/state` call — `src/commands/background.ts:6-13`, `:18-26`, `:40-54`, `:57-60`; reason given: "Two gateways on one project would both write its database and both run its workers" — `src/cli.ts:36`.
- The gateway "Owns every agent session. Front ends only send commands here and render the event stream" — `src/gateway.ts:365`; README: "The gateway is the only thing that holds state" — `README.md:306`.
- All live state is in in-memory maps on the `Gateway` object (live workers, SSE listeners, per-session tokens, cards, questions, ledger, login codes, PRs, timers) — `src/gateway.ts:367-422`.

**Gateway start-up (`listen`)**
- Order: load rules → read cached model lists from storage → detect usable agent profiles → start the HTTP server → load schedule runs → load file lists → load MCP declarations → `recover()` earlier workers/cards/conductor → start MCP servers → load watched PRs → load schedules → start timers — `src/gateway.ts:492-530`.
- Timers are in-process `setInterval`s: schedules every 30 s, stuck-worker watch every 15 s, PR poll every `pollSeconds` (default 60) — `src/gateway.ts:526-528`, `:3523`.
- `createGateway` hard-wires the local providers: `SqliteStorage` (or `MemoryStorage` with `--memory`), `new LocalTokenAuth()`, `new LocalProcessRunner()`, `new AcpAdapter()` — `src/settings.ts:151-168`. There is no flag, env var or config key that selects a different provider.

**Ports and HTTP surface**
- Port resolution: `--port` → `TACET_PORT` env → `config.port` → `4747` — `src/settings.ts:178`; README default 4747 — `README.md:110`.
- The server listens on `127.0.0.1` only — `src/server/http.ts:93`; if the preferred port is taken it silently falls back to any free port — `src/server/http.ts:98-103`. Its advertised URL is hard-coded as `http://127.0.0.1:${port}` — `src/server/http.ts:107`.
- One server carries everything: `POST /internal/tool` and `GET /internal/tools` (callbacks from injected MCP servers), `/auth/<code>`, `/v1/*` (public API), and the static GUI — `src/server/http.ts:44-82`, `src/server/api.ts:55-102`.
- Request bodies are capped at 1,000,000 bytes — `src/server/http.ts:23`, `:30-36`.
- Static GUI is served from `dist/gui` (built by Vite), with a 503 text response if it has not been built — `src/config.ts:22`, `src/server/api.ts:360-379`, `gui/vite.config.ts:7`.

**How the front ends talk to the gateway**
- Web GUI: same-origin relative `fetch('/v1' + path)` and one `EventSource("/v1/events?after=0")` — `gui/src/store.ts:46`, `:93-94`. No WebSocket: a grep for `WebSocket` over `src/` and `gui/src/` returns nothing.
- Server side of the stream is Server-Sent Events: `content-type: text/event-stream`, `x-accel-buffering: no`, replay from `Last-Event-ID` / `?after=`, a named `appearance` event, a `ready` marker, and a `: ping` comment every 25 s — `src/server/api.ts:135-162`.
- Terminal UI: runs in the same process as the gateway and calls the `Gateway` object directly (`gateway.subscribe`, `gateway.chat`, `gateway.answerCard`, `gateway.loginLink`, `gateway.shutdown`) — `src/cli.ts:179-199`, `src/tui/app.tsx:270`, `:284`, `:373`, `:437`, `:505`.
- Conflict in the docs: `src/server/api.ts:48` says "Both front ends use only this [the /v1 API]" and the README diagram draws both front ends over "HTTP API" (`README.md:296-300`), but the TUI code uses in-process method calls as cited above.
- The Vite dev server proxies `/v1` and `/auth` to `http://127.0.0.1:4747` — `gui/vite.config.ts:9`.

**How agents are spawned**
- `AcpAdapter.start` calls `runner.start({ command, args, cwd, env })`, wraps the process's stdin/stdout in `ndJsonStream`, then does ACP `initialize` → `session/new` (or `session/load` to resume) → optional model selection — `src/adapters/acp.ts:148-154`, `:213`, `:231-277`. Turns are `session/prompt`; stop is `session/cancel`; `close()` kills the process — `src/adapters/acp.ts:308-322`.
- `LocalProcessRunner` is `child_process.spawn` with piped stdio; on Windows non-Node commands go through a shell because agent CLIs are `.cmd` shims; the child inherits the gateway's whole environment (`{ ...process.env, ...spec.env }`) — `src/providers/runner.ts:31-48`.
- Built-in profiles and their commands: `claude-code` (`node <@agentclientprotocol/claude-agent-acp>/dist/index.js`), `kiro` (`kiro-cli acp`), `codex` (`codex-acp`), `opencode acp`, `goose acp`, `gemini --acp`; plus `mock` only when running from source — `src/config.ts:44`, `:47-96`.
- Agent availability is detected with `where`/`which` on PATH, and for Claude Code by `ANTHROPIC_API_KEY` or the file `~/.claude/.credentials.json` — `src/agents/detect.ts:7-30`.
- The conductor is an ordinary agent session with `cwd = projectRoot` — `src/gateway.ts:3838-3849`. Workers get `cwd = info.cwd` (their worktree) — `src/gateway.ts:2726-2741`.
- Every session is handed stdio MCP servers that *the agent process itself* spawns: `tacet-conductor`/`tacet-worker` (`node <abs path>/src/mcp/server.ts` or `dist/mcp/server.js`) plus one `forward.ts` per attached user MCP server, with env `TACET_URL` (the loopback URL), `TACET_TOKEN`, `TACET_ROLE` — `src/gateway.ts:2399-2413`, `src/config.ts:28-31`, `src/adapters/adapter.ts:40-46`. Those scripts hold no state and `fetch` back to `${TACET_URL}/internal/tool(s)` with the bearer token — `src/mcp/server.ts:1-38`, `src/mcp/forward.ts:13-53`.
- Per-session callback tokens are random 24-byte hex values kept only in an in-memory map — `src/gateway.ts:369`, `:1917-1921`.
- Default cap is 8 concurrent workers holding an agent process — `src/gateway.ts:1167-1172`.

**How worktrees are created**
- `prepareWorkspace(projectRoot, taskId, workerId)` runs `git -C <root> worktree add -b tacet/<slug(task)>-<workerId> <root>/.tacet/local/worktrees/<slug>-<workerId> <base>`, where base is the task's integration branch `tacet/<slug(task)>` if it exists, else `HEAD` — `src/git/worktree.ts:30-56`.
- If the project is not a git repo, has no commit, or `worktree add` fails, the worker runs in the main checkout with a note — `src/git/worktree.ts:31-40`, `:57-60`; README — `README.md:78`.
- Integration branch lives in its own worktree `.tacet/local/worktrees/<slug>-integration`; the gateway commits a worker's worktree (`git add -A` + `commit`) and merges with `--no-ff`, aborting on conflict — `src/git/merge.ts:26-36`, `:46-64`; called from `src/gateway.ts:2289-2290`.
- All git work is `execFile("git", ["-C", path, ...])` from the gateway process — `src/git/worktree.ts:19-22`, `src/git/merge.ts:10-13`, `src/git/changes.ts:27-30`, `src/files/sweep.ts:29-34`.
- Project checks (`npm run typecheck`, `npm test`, …) are run by the gateway with `spawn(command, { cwd: <worker worktree>, shell: true })`, one at a time across workers — `src/checks.ts:18-23`, `src/gateway.ts:3684-3706`; README — `README.md:408`.
- "Worktrees are not a sandbox" — `README.md:643`.

### Inferences
- The gateway is a stateful singleton by design: in-memory token map, in-memory SSE listener set, in-process timers, a serialised event chain. A cloud version is most naturally *one long-lived gateway task per project (or per tenant)*, not a horizontally scaled stateless service. Anything behind a load balancer would need a single target or sticky routing.
- The gateway and every agent must currently share (a) a filesystem path namespace (worktree `cwd`, absolute path of `mcp/server.ts`, the Node binary path `process.execPath`) and (b) a loopback network (`TACET_URL=http://127.0.0.1:<port>`). Running workers in separate containers breaks both unless they share a network namespace and a volume mounted at identical paths (e.g. one ECS task with several containers, or a sidecar model), or the code changes.
- The silent port fallback (`http.ts:98-103`) is hostile to container port mappings and target groups; a cloud entry point should fail instead of picking a random port.
- There is no unauthenticated health endpoint: `/v1/*` needs a token and every non-internal route rejects a non-loopback `Host` (see Q4), so a load-balancer health check would get 403 as the code stands.

### Gaps
- No architecture or design document beyond the README exists in the repo (`docs/` is git-ignored — `.gitignore:6`), so there is no written cloud roadmap to cite.
- Not measured: memory/CPU footprint of the gateway or of each agent process; nothing in the repo states it.

---

## 2. Existing provider/abstraction interfaces and whether they are meant to be swapped

### Takeaway
Five seams exist and three of them are explicitly commented as local-vs-cloud swap points (storage, auth, runner); the README confirms "only the local implementations exist". The interfaces are small and injectable through `GatewayOptions`, but a large share of persistence and execution bypasses them (direct `fs`, `git`, `spawn`, `~/.tacet`).

### Cited Findings
**Verbatim interface definitions**

`src/providers/storage.ts:3-16`
```ts
/**
 * Persists the event log and the gateway's documents (workers, cards, questions, ledger, ...).
 * Local and cloud deployments plug in different ones.
 */
export interface StorageProvider {
  /** Assigns the next sequence number and stores the event. */
  appendEvent(body: GatewayEventBody): Promise<GatewayEvent>;
  listEvents(afterSeq?: number): Promise<GatewayEvent[]>;
  put(collection: string, id: string, value: unknown): Promise<void>;
  get<T>(collection: string, id: string): Promise<T | undefined>;
  list<T>(collection: string): Promise<T[]>;
  remove(collection: string, id: string): Promise<void>;
  close?(): Promise<void>;
}
```

`src/providers/runner.ts:5-24`
```ts
export interface ProcessSpec {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

export interface AgentProcess {
  stdin: WritableStream<Uint8Array>;
  stdout: ReadableStream<Uint8Array>;
  /** Resolves when the process exits. Never rejects. */
  exited: Promise<{ code: number | null; error?: Error }>;
  onStderrLine(listener: (line: string) => void): void;
  kill(): void;
}

/** Starts an agent process in a workspace. Local runs a child process; cloud runs a container. */
export interface RunnerProvider {
  start(spec: ProcessSpec): Promise<AgentProcess>;
}
```

`src/providers/auth.ts:3-16`
```ts
export interface Principal {
  userId: string;
  tenantId: string;
}

/** Identifies the caller of an API request. Local and cloud deployments plug in different ones. */
export interface AuthProvider {
  authenticate(credentials: { token?: string }): Promise<Principal | null>;
  /**
   * The token a browser session should hold after following a sign-in link.
   * Only local providers implement this; hosted ones sign users in their own way.
   */
  sessionToken?(): string;
}
```

`src/providers/pullrequests.ts:30-42`
```ts
/**
 * Where pull requests live. The gateway only pushes a branch, opens a pull request for it and reads its state;
 * anything that can do those three things can stand in for GitHub.
 */
export interface PullRequestProvider {
  readonly name: string;
  /** Publishes a local branch to the remote. */
  push(projectRoot: string, branch: string, remote: string): Promise<void>;
  open(projectRoot: string, request: { branch: string; base?: string; title: string; body: string; draft: boolean }): Promise<{ number: number; url: string }>;
  status(projectRoot: string, number: number): Promise<PullRequestStatus>;
  /** The end of the log of a failed check, when the provider can get it. */
  failureLog?(projectRoot: string, check: PullRequestCheck): Promise<string | undefined>;
}
```

`src/adapters/adapter.ts:94-97` (plus `StartSessionOptions` `:48-63`, `AgentSession` `:72-92`)
```ts
/** The one interface the gateway uses to drive any agent. ACP is the reference implementation. */
export interface AgentAdapter {
  start(options: StartSessionOptions): Promise<AgentSession>;
}
```

**Implementations that exist**
- Storage: `MemoryStorage` ("for tests and throwaway runs") — `src/providers/storage.ts:18-51`; `SqliteStorage` ("The local default: one SQLite file per project, using Node's built-in driver. Every write is committed before the call returns") using `node:sqlite` `DatabaseSync`, WAL mode, two tables `events(seq INTEGER PRIMARY KEY AUTOINCREMENT, at, body)` and `docs(collection, id, value, PRIMARY KEY (collection, id))` — `src/providers/sqlite.ts:3`, `:7-28`.
- Runner: `LocalProcessRunner` only — `src/providers/runner.ts:30-70`.
- Auth: `LocalTokenAuth` only ("one random token per install, one implicit user"; returns `{ userId: "local", tenantId: "local" }`) — `src/providers/auth.ts:18-35`.
- Pull requests: `GhPullRequests` only (shells out to `gh` and `git push`) — `src/providers/pullrequests.ts:44-128`; it is the default when none is injected — `src/gateway.ts:3478`.
- Adapter: `AcpAdapter` only — `src/adapters/acp.ts:146-147`.

**Injection points**
- `GatewayOptions` takes `auth`, `storage`, `runner`, `adapter` (required) and `pullRequests` (optional) — `src/gateway.ts:117-120`, `:163`. It also takes overridable file paths `rulesFile`, `schedulesFile`, `configFile`, `userMcpFile`, `mcpApprovalsFile` and `themes` — `src/gateway.ts:116`, `:135`, `:146`, `:149`, `:167-170`.
- Tests already inject fakes through these: a fake `AgentAdapter` and a `FakeGitHub implements PullRequestProvider` — `test/pr.test.ts:18-60`, `:103`; a throwing adapter — `test/session-leak.test.ts:17-30`.

**Explicit statements about cloud / hosted / remote**
- "Local and cloud deployments plug in different ones." — `src/providers/storage.ts:5`, `src/providers/auth.ts:8`.
- "Only local providers implement this; hosted ones sign users in their own way." — `src/providers/auth.ts:13`.
- "Local runs a child process; cloud runs a container." — `src/providers/runner.ts:21`.
- "Local and single-user only. The auth, storage and runner layers are pluggable interfaces, but only the local implementations exist." — `README.md:647`.
- "providers/ auth, storage (memory, SQLite) and runner interfaces" — `README.md:669`.
- MCP servers have a `runs` field: `"gateway"` (default) or `"agent"`; `"agent"` is accepted but reported "agent placement is not built yet" — `src/mcp/registry.ts:32`, `:95`, `src/mcp/upstream.ts:605`, `README.md:561`, `:626`.
- A repo-wide keyword scan (cloud, hosted, s3, dynamo, postgres, container, docker, kubernetes, fargate, lambda, aws, tenant, multi-user) over `*.ts, *.tsx, *.md, *.json, *.yml, *.mjs` (excluding `node_modules`, `package-lock.json`, themes) finds only the comments above, `tenantId` in `auth.ts`, an example Postgres MCP server in the README (`README.md:545-548`), and incidental words ("team", "container" in CSS comments, "Docker" in a lessons test). No mention of S3, DynamoDB, RDS, ECS, Fargate, Lambda, Cognito, SNS, SES, EventBridge or AgentCore anywhere. CHANGELOG, CONTRIBUTING and SECURITY contain none of these terms.

**Behaviour a replacement `StorageProvider` must reproduce (from the code and its test)**
- `appendEvent` assigns a strictly increasing integer `seq` and an ISO `at`; sequence continues after reopen — `src/providers/sqlite.ts:39-43`, `test/m4.test.ts:96-110`.
- `listEvents(afterSeq)` returns events with `seq > afterSeq` in order — `src/providers/sqlite.ts:45-51`.
- `list(collection)` returns documents in first-insert order (`ORDER BY rowid`; an upsert keeps the row) — `src/providers/sqlite.ts:35`, asserted by `test/m4.test.ts:111`.
- Values are JSON-serialised; callers must not share object identity — `src/providers/storage.ts:35-36`.
- The gateway serialises event writes itself through one promise chain "so sequence numbers match arrival order" — `src/gateway.ts:421-422`, `:2372-2382`.
- Many `put` calls are fire-and-forget (`void this.options.storage.put(...)`) — e.g. `src/gateway.ts:916`, `:1244`, `:1444`, `:1910`, `:2808`; but a worker start is awaited before it is acknowledged "so an acknowledged start survives a crash" — `src/gateway.ts:1218-1219`.
- The interface has no tenant, project or user key: one storage instance equals one project (one SQLite file per project) — `src/providers/sqlite.ts:8`, `src/settings.ts:74`, `:154`.
- `Principal` is returned by `authenticate` but its fields are never read: the API only checks for non-null — `src/server/api.ts:90-91`; a grep for `tenantId|userId` finds them only in `src/providers/auth.ts`.

**State and execution that bypass the provider seams**
- Rules and schedules: direct `readFile`/`writeFile` of JSON — `src/rules/store.ts:32-40`, `src/schedules.ts:105-155`.
- Themes/appearance: `~/.tacet/themes`, `~/.tacet/appearance.json`, with `fs.watch` — `src/theme/store.ts:19-21`, `:243`.
- MCP user config and approvals: `~/.tacet/mcp.json`, `~/.tacet/approved-mcp.json` — `src/mcp/registry.ts:123-124`.
- Kept file copies: direct `mkdir`/`writeFile`/`copyFile`/`rename` under `storeDir` — `src/files/tracker.ts:558-612`.
- Model changes written back into `.tacet/config.json` — `src/gateway.ts:135`, `:1780`.
- `tacet status` opens `SqliteStorage` directly, not through an abstraction — `src/cli.ts:135-146`.
- Worktree creation, commit, merge, diff, file sweep and checks all run in the gateway process with `execFile`/`spawn`, not through `RunnerProvider` — `src/git/worktree.ts:19-22`, `src/git/merge.ts:10-13`, `src/checks.ts:23`, `src/files/tracker.ts:106`.
- User MCP servers are spawned by the gateway via the MCP SDK's `StdioClientTransport` with `cwd: projectRoot`, not through `RunnerProvider` — `src/mcp/upstream.ts:177`, `:582-598`.
- `tacet doctor` constructs `new LocalProcessRunner()` itself — `src/commands/doctor.ts:39-42`.

### Inferences
- The seams are real and sufficient for a first cloud slice: a DynamoDB- or Postgres-backed `StorageProvider`, a Cognito/JWT `AuthProvider`, and a container `RunnerProvider` can be passed to `new Gateway({...})` without touching `gateway.ts`. What is missing is a *composition root* other than `createGateway` (`src/settings.ts:151`), e.g. a `createCloudGateway` or an env-driven provider factory.
- `RunnerProvider` abstracts only "give me a process with stdin/stdout"; it does not abstract the *workspace*. A "WorkspaceProvider" (worktree create/commit/merge/diff/checks/file read) and an "ArtifactStore" (kept copies) are the two seams that do not exist yet and that a cloud version needs most.
- `PullRequestProvider` methods take `projectRoot` (a local checkout path), so even a non-GitHub implementation (e.g. CodeCommit) is assumed to have the repo on local disk.
- `StorageProvider.list()` ordering by insertion is easy to miss in a DynamoDB port (a Query returns sort-key order); the m4 contract test would catch it if reused.

### Gaps
- No interface versioning or documented contract beyond the doc comments and `test/m4.test.ts:96-113`; the m4 test covers only `SqliteStorage` basics (order, upsert, reopen), not concurrency or large values.
- Whether the author intends multi-tenant (many projects in one gateway) or one gateway per project in the cloud is not stated anywhere. `tenantId` exists but is unused.

---

## 3. What state Tacet persists, where, and what would have to move

### Takeaway
Persistent state is spread over four places: the per-project SQLite file (events plus nine document collections), JSON files inside the repo's `.tacet/`, files under `.tacet/local/` (worktrees, kept artifact copies, gateway record and log), and per-user files in `~/.tacet/`. Agent CLIs additionally keep their own session and login state outside Tacet's control.

### Cited Findings
| State | Location today | Access path | Citation |
| --- | --- | --- | --- |
| Event log (every `GatewayEvent`, append-only, "never trimmed") | `.tacet/local/tacet.db` table `events` | `StorageProvider.appendEvent/listEvents` | `src/settings.ts:74`, `src/providers/sqlite.ts:26`, `README.md:645` |
| Documents: collections `workers`, `cards`, `conductor` (id `state`), `ledger`, `questions`, `prs`, `scheduleRuns`, `files`, and `state` (ids `models`, `agentChoice`, `dayUsage`, `scheduleRuns`) | same DB, table `docs` | `StorageProvider.put/get/list/remove` | `src/gateway.ts:494`, `:519`, `:523`, `:682-691`, `:707`, `:1049`, `:2386`, `:2391`, `:2808`, `:3278`, `:3293`, `:3493`; `src/files/tracker.ts:135`, `:663` |
| Worker record = info + queued messages + current turn + transcript tail (`TRANSCRIPT_LIMIT = 20_000` chars) | `workers` collection | storage | `src/gateway.ts:324`, `:2384-2387` |
| Project settings and custom agent profiles | `<project>/.tacet/config.json` (meant to be committed) | direct fs; rewritten on model change | `src/settings.ts:73`, `:76-86`, `src/gateway.ts:1780`, `README.md:347-349` |
| Standing rules and lessons | `<project>/.tacet/rules.json` (committed) | `RuleStore`, direct fs | `src/gateway.ts:468`, `src/rules/store.ts:32-33`, `README.md:350`, `:521` |
| Schedules | `<project>/.tacet/schedules.json` | `ScheduleStore`, direct fs | `src/gateway.ts:469`, `src/schedules.ts:105-155`, `README.md:515` |
| Project themes | `<project>/.tacet/themes/*.json` | fs + watch | `src/settings.ts:157`, `README.md:185` |
| Worker worktrees and integration worktrees, and their branches in the repo's `.git` | `<project>/.tacet/local/worktrees/…`, refs `tacet/*` | `git` CLI | `src/git/worktree.ts:42-45`, `src/git/merge.ts:47-49` |
| Kept copies of worker files/artifacts (≤ 5 MB per file, ≤ 50 MB per worker; kinds document/diagram/image/data, files outside the worktree, declared artifacts) | `<project>/.tacet/local/files/<workerId>/<fileId>` | direct fs | `src/gateway.ts:473`, `src/files/tracker.ts:22-23`, `:31`, `:48-49`, `:558-612` |
| File bytes served to the GUI | read live from the worktree path, from the kept copy, or via `git cat-file` from the worker's branch | `openLocated` | `src/files/tracker.ts:43`, `:671-680`; HTTP Range only for on-disk audio/video — `src/server/api.ts:322-337` |
| Running-gateway record (pid, URL, **local session token**) | `.tacet/local/gateway.json` (0600) | direct fs | `src/commands/background.ts:6-16`, `:57-60` |
| Background gateway log | `.tacet/local/gateway.log` | fd append | `src/commands/background.ts:16`, `:80-88`, `README.md:99` |
| Appearance and user themes | `~/.tacet/appearance.json`, `~/.tacet/themes/*.json` | fs + watch | `src/theme/store.ts:20-21`, `README.md:156` |
| User-level MCP servers | `~/.tacet/mcp.json` | fs | `src/mcp/registry.ts:123`, `README.md:534` |
| MCP approvals (hash of command/args/env/url/headers) | `~/.tacet/approved-mcp.json` ("outside the project") | fs | `src/mcp/registry.ts:124`, `:229-232`, `README.md:573` |
| GUI-only conveniences | browser `localStorage` (paint cache, "seen" marker for schedules) | browser | `gui/src/theme.ts:81-89`, `gui/src/schedules.tsx:15-25` |
| Not persisted (lost on restart) | per-session callback tokens, login codes, SSE listeners, notification timers, the auth token itself (new random token each process) | memory | `src/gateway.ts:369`, `:376`, `:933-938`; `src/settings.ts:155`, `src/providers/auth.ts:22` |

- `.tacet/local/` is described as "SQLite database and worker worktrees … No [do not commit]" and `tacet init` adds it to `.gitignore` — `README.md:351`, `src/commands/init.ts:60-66`.
- Restart recovery reads workers, cards, conductor state, ledger, questions back from storage and reattaches agents by ACP `session/load` where the agent supports it, else restarts them — `src/gateway.ts:680-729`, `:764`, `:784`; `src/adapters/acp.ts:238`, `:252-258`. Open permission cards are expired because "the agent that was waiting for this answer is gone" — `src/gateway.ts:715-720`.
- Some reads load the whole event log: `listEvents()` with no cursor in `saidSinceClear` — `src/gateway.ts:875-877`; a GUI connects with `?after=0` and gets full history — `gui/src/store.ts:94`, `src/server/api.ts:144-146`.
- Claude Code's login is looked for at `~/.claude/.credentials.json` — `src/agents/detect.ts:14-15`.

### Inferences (proposed cloud homes; none of this is in the repo)
| State | Candidate AWS home | AWS API surface the code would call |
| --- | --- | --- |
| Event log + `docs` collections | DynamoDB (events table: PK project, SK seq; docs table: PK project#collection, SK id) **or** RDS/Aurora PostgreSQL (near-literal port of the two SQLite tables) | DynamoDB: `CreateTable`, `PutItem` (conditional), `UpdateItem` (atomic counter for `seq`) or `TransactWriteItems`, `Query` (SK > afterSeq, paginated), `GetItem`, `DeleteItem`, `DescribeTable`. RDS: `CreateDBInstance`/`CreateDBCluster` + a Postgres wire connection (the emulator must actually run a database engine, not just the control plane) |
| Kept artifact copies, large file bodies | S3 | `PutObject`, `GetObject` (with `Range`), `HeadObject`, `DeleteObject`, `ListObjectsV2`; optionally presigned URLs |
| Repo checkout + worktrees | EFS mounted into gateway and agent containers at one path, or a per-task volume with a git remote as the source of truth | EFS: `CreateFileSystem`, `CreateMountTarget`, `CreateAccessPoint` (control plane only; data plane is NFS) |
| `.tacet/config.json`, `rules.json`, `schedules.json` | Stay in the repo on the shared volume (they are designed to be committed), or move to DynamoDB/S3 if the cloud UI edits them | as above |
| `~/.tacet/*` (appearance, user MCP list, MCP approvals) | Per-user rows keyed by `Principal.userId` in DynamoDB | as above |
| `gateway.json` single-instance lock | A lease item with a conditional write, or simply ECS service `desiredCount: 1` | DynamoDB `PutItem` with `ConditionExpression`; ECS `CreateService`/`UpdateService` |
| `gateway.log`, agent stderr | CloudWatch Logs | `CreateLogGroup`, `CreateLogStream`, `PutLogEvents`, `GetLogEvents`/`FilterLogEvents` |
| Agent CLI session/login state (`~/.claude`, Kiro, Codex homes) | Persistent volume per agent home, or API-key auth injected from Secrets Manager | see Q6 |

- DynamoDB caveat (general knowledge, unverified here): items are capped at 400 KB. A `workers` document carries up to 20,000 transcript characters plus an unbounded message queue, and `chat.message` events carry unbounded text, so a DynamoDB port needs either size guards or S3 overflow. A Postgres port has no such issue.
- The unbounded, never-trimmed event log replayed from `after=0` on each GUI connect will become a cost/latency issue in any remote store; pagination or snapshotting is a likely prerequisite.
- `SqliteStorage` on EFS is a tempting shortcut but SQLite WAL mode on NFS is generally unsafe (general knowledge); it would also keep the single-writer constraint.

### Gaps
- Exact shapes/sizes of stored documents (`StoredWorker`, `Card`, `Question`, `LedgerEntry`, `WatchedPr`, `ScheduleRun`) were not all read line by line; sizes above are bounded only where a constant is cited.
- Where each agent CLI keeps its resumable session data is not in this repo (it is the agent's own behaviour); only the Claude credentials path is referenced.

---

## 4. Sign-in / auth today, and what Cognito / ALB / IAM would replace

### Takeaway
Auth is a single random bearer token per gateway process, delivered to the browser by a one-time `/auth/<code>` link as an HttpOnly cookie, with CSRF/DNS-rebinding protection built on the assumption that the server is loopback-only. There are no users, roles or tenants in practice; the `Principal` returned by the provider is discarded.

### Cited Findings
- `LocalTokenAuth` generates `randomBytes(24).toString("hex")` in its constructor and compares with `timingSafeEqual`; success returns `{ userId: "local", tenantId: "local" }` — `src/providers/auth.ts:18-35`. A new instance (so a new token) is created every time the gateway is built — `src/settings.ts:155`.
- Sign-in link: `loginLink()` mints a 16-byte code valid 5 minutes, single use, and returns `${this.url}/auth/${code}`; it throws for providers without `sessionToken` — `src/gateway.ts:545-558`.
- `GET /auth/<code>` redeems the code and sets `tacet_session_<port>=<token>; HttpOnly; SameSite=Strict; Path=/` then redirects to `/` — `src/server/api.ts:70-86`. No `Secure` attribute is set (`:81`). The cookie is named after the port so two local gateways do not clash — `src/server/api.ts:9-13`.
- Credentials are read from `Authorization: Bearer …` or that cookie — `src/server/api.ts:37-45`; every `/v1/*` request calls `gateway.authenticate(token)` and gets 401 "not signed in" on null — `src/server/api.ts:88-92`.
- Host and Origin guards: any request whose `Host` is not `127.0.0.1`, `localhost` or `[::1]` (optionally with port) gets 403 "unexpected Host header"; any request with an `Origin` other than `http://${req.headers.host}` gets 403 — `src/server/api.ts:56`, `:60-68`. Documented rationale: "given that the server is loopback-only" — `src/server/api.ts:50-54`.
- Local helper endpoints that rely on possession of the token: `POST /v1/login-link` and `POST /v1/shutdown` — `src/server/api.ts:116-120`; used by `tacet open`/`stop` via the token in `gateway.json` — `src/commands/background.ts:28-37`, `:70`, `:120`.
- Agent callbacks: `/internal/tool(s)` reject any request carrying an `Origin` header and require a per-session bearer token; "the bearer token identifies the caller; the request body never does" — `src/server/http.ts:44-48`, `:55-58`, `:69-72`. A worker's token cannot use conductor tools — `README.md:689`.
- README security notes: loopback only; cookie from a one-time link or a bearer token; other origins / non-loopback Host refused — `README.md:687-688`. "Cards cannot be answered remotely… answering needs the machine Tacet runs on" — `README.md:646`, `:491`.
- SECURITY.md treats "reaching the gateway's API from another origin, another host, or without signing in" as in-scope vulnerabilities — `SECURITY.md:27`.
- Tests of this behaviour: `test/m3.test.ts:86-121` (wrong bearer → 401; one-time link; HttpOnly SameSite cookie; foreign Origin/Host → 403), `test/files-api.test.ts:141`, `test/background.test.ts:45-48`.

### Inferences
- What changes for a hosted deployment:
  1. `AuthProvider.authenticate({ token })` would verify a Cognito-issued JWT (ID/access token) against the user pool's JWKS and map `sub` → `userId`, a group/custom claim → `tenantId`. The interface already fits (single opaque token in, `Principal` out) and `sessionToken` is optional, so `loginLink()` would simply be unsupported (`gateway.ts:546` throws), which also disables TUI `/ui` and `tacet open`.
  2. The loopback `Host` allow-list (`api.ts:56`) and the hard-coded `http://` origin check (`api.ts:65`) must become configurable (public hostname, `https://`), and the cookie needs `Secure`. These are code changes, not provider swaps.
  3. `tokenFrom` (`api.ts:37-45`) would need to accept whatever the edge supplies: an `Authorization` bearer, an ALB `x-amzn-oidc-data` header when using ALB's authenticate-cognito action, or an API Gateway authorizer context.
  4. Authorization does not exist: once authenticated, every route is open, and `Principal` is dropped (`api.ts:90-91`). Multi-user needs per-route checks and per-tenant storage scoping.
  5. `POST /v1/shutdown` should not be reachable by ordinary users in a hosted deployment.
  6. The internal callback endpoints share the public listener. In the cloud they should stay on a private interface/security group, or a separate port, since their only protection is "no Origin header + bearer".
- AWS APIs involved (for emulator coverage checks): Cognito user pools — `CreateUserPool`, `CreateUserPoolClient`, `AdminCreateUser`, `AdminSetUserPassword`, `InitiateAuth`/`AdminInitiateAuth`, `GetUser`, plus the pool's hosted JWKS endpoint (`/.well-known/jwks.json`) and, if the hosted UI/OAuth code flow is used, the `/oauth2/authorize` and `/oauth2/token` endpoints. ELBv2 — `CreateLoadBalancer`, `CreateTargetGroup`, `CreateListener`, `CreateRule` with an `authenticate-cognito` action. IAM — task roles and policies for the gateway's own AWS calls (`CreateRole`, `PutRolePolicy`, `sts:AssumeRole`). IAM would replace nothing user-facing; it replaces "the gateway runs with the human's own credentials" (`SECURITY.md:23`).

### Gaps
- No session expiry, logout, refresh or CSRF-token mechanism exists to compare against; the cookie lives until the gateway restarts (new token) — inferred from `auth.ts:22` and `settings.ts:155`, not stated in docs.
- Whether the owner wants edge auth (ALB/API Gateway does it) or in-app JWT verification is undecided in the repo.

---

## 5. How worker agents run, and what ECS/Fargate, Lambda, AgentCore or EC2 would require

### Takeaway
A worker is a long-lived local child process (an agent CLI in ACP mode) connected to the gateway by an NDJSON stream on stdin/stdout, working in a directory the gateway also reads and writes, and calling back to the gateway over loopback HTTP through MCP helper processes it spawns itself. `RunnerProvider` abstracts only the process and its three stdio streams.

### Cited Findings
- Process contract the runner must satisfy: writable stdin and readable stdout as web streams, an `exited` promise that never rejects, a stderr line callback, and `kill()` — `src/providers/runner.ts:12-19`.
- The adapter depends on those streams for the whole session lifetime: `ndJsonStream(proc.stdin, proc.stdout)`; it races the handshake against `proc.exited` and reads the last five stderr lines for error messages — `src/adapters/acp.ts:170-175`, `:213-221`, `:278-291`.
- The protocol is bidirectional: the agent sends `session/update` notifications and makes requests *to* the gateway (`session/request_permission`, `elicitation/create`) that block the turn until answered — `src/adapters/acp.ts:177-211`.
- `ProcessSpec.cwd` is a filesystem path chosen by the gateway (worktree) and the same path is sent inside the ACP `session/new` request along with stdio MCP server commands — `src/adapters/acp.ts:149-153`, `:242-250`.
- The MCP helper commands are absolute paths into the gateway's own installation (`process.execPath` + `…/src/mcp/server.ts` with the tsx loader, or `…/dist/mcp/server.js`) — `src/config.ts:19`, `:28-31`; "Agent and MCP processes start in a worker's own directory, where a bare `--import tsx` would not resolve" — `src/config.ts:15-18`.
- Those helpers reach the gateway at `TACET_URL`, which is `http://127.0.0.1:<port>` — `src/gateway.ts:2401-2408`, `src/server/http.ts:107`.
- Long-running by design: default stuck-worker thresholds are 15 minutes of silence and 60 minutes in a single turn — `README.md:451-453`, `src/gateway.ts:589-593`; a stopping worker gets 90 s to write a summary — `src/gateway.ts:1351`; workers idle between turns and are resumed by later messages — `src/gateway.ts:676-679`.
- On gateway shutdown every agent process is closed; workers are "suspended, not lost" and reattached on next start — `src/gateway.ts:1407-1439`, `README.md:86-87`, `:37`.
- Resume depends on the agent advertising `loadSession`; otherwise the worker is restarted — `src/adapters/acp.ts:238`, `:252-253`; `src/gateway.ts:764`, `:784`. The mock agent advertises `loadSession: false` — `test/fixtures/mock-agent.ts:19`.
- The gateway itself operates on the worker's directory: commit and merge — `src/gateway.ts:2289-2290`; run checks there — `src/gateway.ts:3701`; diff/sweep/copy files — `src/files/tracker.ts:283`, `:473`, `:590-612`; remove untouched worktrees — `src/gateway.ts:3811`.
- User MCP servers run once in the gateway with `cwd: projectRoot`, shared by all workers — `src/mcp/upstream.ts:582-598`, `README.md:575`.
- Agents need their own login: `installHint`s such as "Log in to Claude Code (run: claude), or set ANTHROPIC_API_KEY", "kiro-cli login", "sign in to Codex" — `src/config.ts:55`, `:63`, `:70`; "At least one supported coding agent, installed and logged in" — `README.md:45`.
- Agents inherit the gateway's environment — `src/providers/runner.ts:41`.
- Tested status: "works end to end with Kiro CLI and Claude Code on Windows, which are the only agents and platform it has been run on so far" — `README.md:28`; but the agents table says of `claude-code`: "Handshake works; not run with a logged-in account" — `README.md:320` (the two statements conflict). "macOS and Linux are untested" — `README.md:648`; CI marks ubuntu and macOS as experimental — `.github/workflows/ci.yml:19-21`, `:29-30`.

### Inferences
Requirements per compute option (my analysis):

| Option | What a `RunnerProvider` would have to do | Fit |
| --- | --- | --- |
| **Same task, child process (gateway + agents in one ECS/Fargate task or one EC2 instance)** | Nothing: keep `LocalProcessRunner`. Container image must include git, Node ≥ 22.13, the agent CLIs, `gh`. Shared volume (EFS or task storage) for the repo. | Lowest effort; all current assumptions hold (loopback, shared paths). Scales by "one task per project". This is the path an emulator can exercise most honestly, because the only AWS calls are storage/auth/secrets/etc. |
| **One ECS/Fargate task per worker** | `ecs:RunTask` with a per-worker task definition/overrides, wait `DescribeTasks` → RUNNING, obtain a bidirectional byte stream to the agent's stdio, map exit to `exited`, `StopTask` on `kill()`, tail stderr from CloudWatch Logs. | ECS has no native attach-to-stdin API; options are ECS Exec (`ExecuteCommand`, an SSM Session Manager WebSocket) or a small stdio↔TCP/WebSocket shim as the container entrypoint with the gateway dialling it over the VPC. Also needs: shared EFS at identical paths, `TACET_URL` reachable from the task (not loopback), Tacet's `mcp/server.js` present in the worker image at the path the gateway sends, and the HTTP server bound beyond `127.0.0.1`. |
| **Lambda** | Not a fit for the agent process: no persistent stdin/stdout session, and (general knowledge) a 15-minute limit against 60-minute turns. Could host small stateless pieces (schedule trigger, notification fan-out). | Poor for workers |
| **Bedrock AgentCore Runtime** | Would replace the `AgentAdapter`, not just the runner: ACP-over-stdio would have to be bridged to AgentCore's invoke/session API, and the agent CLI packaged as an AgentCore-hosted agent. | Speculative; nothing in the repo anticipates it. Emulator coverage for AgentCore should be checked separately and is likely thin. |
| **EC2** | Same as the first row (child processes), with an AMI or user-data installing the toolchain; or SSM `StartSession`/`SendCommand` as a remote runner. | Simple, and the closest to "the user's own machine" |

- AWS APIs a per-worker ECS runner would call: ECS `RegisterTaskDefinition`, `RunTask`, `DescribeTasks`, `StopTask`, `ExecuteCommand`, `ListTasks`; ECR `GetAuthorizationToken`/image pull; CloudWatch Logs `GetLogEvents`/`FilterLogEvents`; EC2 networking (`CreateSecurityGroup`, subnets) and EFS mount targets; IAM `PassRole`.
- `spec.cwd`, `process.execPath` and `nodeScript(...)` paths are produced on the gateway host and consumed on the agent host. A remote runner needs either identical images/mounts or a path-translation layer in `ProcessSpec` and in `mcpServer()`.
- Because the gateway runs `git` and project checks inside worker directories, moving only the agent process to another container still leaves untrusted project commands (`npm test`) executing in the gateway container. Isolation would require routing checks through the runner too.
- `maxWorkers` (default 8) is counted in-process; with remote tasks it becomes a quota on `RunTask`.

### Gaps
- No code or comment says how a container runner would carry stdio; "cloud runs a container" (`runner.ts:21`) is the only hint.
- Whether Kiro CLI / Claude Code / Codex can authenticate non-interactively in a headless Linux container is not answered by the repo (only `ANTHROPIC_API_KEY` is recognised for Claude — `src/agents/detect.ts:15`). Licensing terms for running these CLIs server-side on behalf of multiple users are outside the repo entirely.
- Linux behaviour of the whole stack is unverified by the project itself (`README.md:648`).

---

## 6. Secrets handling, and what Secrets Manager / SSM Parameter Store would replace

### Takeaway
Tacet deliberately holds almost no secrets: it expands `${env:NAME}` from the gateway's process environment only for MCP server entries at launch time, reads `TACET_NOTIFY_URL` from env, and otherwise relies on each external CLI (`gh`, the agent CLIs) being signed in on the machine. The two secrets it does create are the local session token (written to `gateway.json`) and per-session callback tokens (memory only, but passed to agents as env vars).

### Cited Findings
- `${env:NAME}` grammar: `/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g`, applied to an MCP entry's `command`, `args`, `env` values, `url` and `headers` values — `src/mcp/registry.ts:163-168`.
- Expansion happens in exactly one function, only when a server is about to start, from `process.env` by default (an `env` argument is injectable); a missing variable makes the server unavailable with "NAME is not set"; a `scrub` function puts placeholders back into any error text — `src/mcp/registry.ts:177-213`; `src/mcp/upstream.ts:584`. README: "Filled-in values are never shown in a listing, an event, a card or an error message. Keep tokens out of `.tacet/config.json`; put them in your environment." — `README.md:571`.
- Approval hashes are computed over the unexpanded entry — `src/mcp/registry.ts:229-232`.
- MCP call arguments and results are never recorded "because they can hold secrets or personal data" — `README.md:618`.
- Notification webhook: "A webhook address is usually a secret"; it may come from `TACET_NOTIFY_URL` — `src/notify.ts:3-7`, `:50`; `src/settings.ts:192`; `README.md:487`.
- GitHub: "This uses the GitHub CLI, `gh`, which you sign in to yourself; Tacet holds no token." — `README.md:419`; `src/providers/pullrequests.ts:44`.
- Agent credentials: `ANTHROPIC_API_KEY` or `~/.claude/.credentials.json` for Claude Code — `src/agents/detect.ts:14-15`; other agents via their own `login` commands — `src/config.ts:63`, `:70`, `:78`, `:86`, `:94`.
- Agent profiles may carry an `env` map in `.tacet/config.json`, passed to the process — `src/core/types.ts:8`, `src/adapters/acp.ts:153`. This map is *not* run through `${env:}` expansion (expansion is only in `mcp/registry.ts`).
- Agents and check commands inherit the gateway's full environment — `src/providers/runner.ts:41`, `src/checks.ts:23`.
- Local session token is written to `.tacet/local/gateway.json` ("It sits beside the database it protects, readable by the same user only") — `src/commands/background.ts:9`, `:60`.
- Callback tokens are handed to agent-spawned helpers as `TACET_TOKEN` env — `src/gateway.ts:2408`, `:2411`.
- Env vars the source reads: `TACET_PORT`, `TACET_NOTIFY_URL`, `ANTHROPIC_API_KEY`, `TACET_URL`, `TACET_TOKEN`, `TACET_ROLE`, `TACET_MCP_SERVER`, `TACET_ARTIFACTS` (plus display ones such as `NO_COLOR`, `TACET_ASCII`) — `src/settings.ts:178`, `:192`; `src/agents/detect.ts:15`; `src/mcp/server.ts:13-15`; `src/mcp/forward.ts:13-15`; `README.md:177`.

### Inferences
- Least-change mapping: keep `${env:NAME}` and let the platform populate the environment. ECS task definitions can inject Secrets Manager / SSM SecureString values as container env vars (the `secrets` block), so `expandLaunch` works unchanged. The AWS APIs exercised are then `secretsmanager:GetSecretValue`, `ssm:GetParameters` and `kms:Decrypt`, called by the ECS agent rather than by Tacet.
- Alternative: add a second reference form (e.g. `${secret:name}` / `${ssm:/path}`) resolved in `expandLaunch` via the SDK. `expandLaunch` already accepts an injectable `env` map (`registry.ts:191`) and `McpHubOptions.env` exists (`upstream.ts:584`), so a resolver that pre-fetches secrets into a map and passes it as `env` needs no change to the expansion logic. This is directly emulator-testable: `CreateSecret`/`PutSecretValue`/`GetSecretValue`, `PutParameter`/`GetParameter(s)`/`GetParametersByPath` with `WithDecryption`.
- New secrets a hosted deployment introduces: a GitHub token for `gh`/`git push` (env `GH_TOKEN`), model-provider or agent API keys, the notify webhook URL, DB credentials if RDS is used, and Cognito client secrets. Per-user GitHub/agent credentials (rather than one shared service identity) would need per-`Principal` secret namespaces.
- Risk to flag: because agents inherit the gateway environment (`runner.ts:41`) and "worktrees are not a sandbox" (`README.md:643`), every secret injected into the gateway container is readable by every agent and by any project check command. In the cloud the runner should pass an explicit allow-list instead of `...process.env`.

### Gaps
- No secret rotation, encryption-at-rest or redaction of the event log exists to map (events store card bodies, tool inputs truncated to 400 chars — `src/adapters/acp.ts:43`); whether events can contain secrets depends on what agents print.

---

## 7. Notifications and schedules, and the AWS services that map

### Takeaway
Notifications are a single outbound webhook POST fired by an in-memory timer when a card goes unanswered; schedules are a JSON file polled by a 30-second in-process timer using the machine's local time, firing a prompt at the conductor. Both work only while the gateway process is alive.

### Cited Findings
**Notifications**
- Options: `url`, `format` (`slack | discord | ntfy | json`, auto-detected from the URL), `afterSeconds` (default 60), `includeBody` (default off) — `src/notify.ts:2-14`, `:23-29`.
- `sendNotice` does `fetch(url, { method: "POST", … signal: AbortSignal.timeout(10_000) })`, never throws, returns `{ sent, error? }` — `src/notify.ts:48-58`.
- Trigger: when a card is raised, a `setTimeout` sends the notice if the card is still open; the outcome is recorded as a `notify.sent` event — `src/gateway.ts:933-938`, `src/core/types.ts:369`.
- Payload carries project name, card title, kind, optionally up to 600 chars of body — `src/notify.ts:16-21`, `src/gateway.ts:938`.
- "Notifications only tell you. To answer, you go back to Tacet: the gateway listens on this machine only, so cards cannot be answered from a phone yet." — `README.md:491`.
- Test pattern: a local `node:http` server stands in for the webhook — `test/notify.test.ts:53`, `:64`, `:100`.

**Schedules**
- Shape: `{ name, prompt, every? ("30m"/"2h"/"1d", min 5 minutes), at? ("HH:MM" "in the machine's local time"), days?, paused?, createdAt }` — `src/schedules.ts:5-18`, `:23`, `:25-31`.
- Due logic: `isDue` / `nextDue`; a time of day missed while the gateway was down "still runs once, later the same day; it never runs twice for one day" — `src/schedules.ts:70-103`.
- Store: `.tacet/schedules.json`, read once at `listen`, rewritten on each change — `src/schedules.ts:105-155`, `src/gateway.ts:469`, `:521`.
- Driver: `setInterval(() => this.runSchedules(), scheduleTickMs ?? 30_000)` — `src/gateway.ts:526`; `:3263` checks `paused` and `isDue`.
- Last-fired times are in storage under `state/scheduleRuns`; run records are in the `scheduleRuns` collection; the last 30 runs per schedule are kept — `src/gateway.ts:523`, `:3278`, `:3293`, `README.md:499`.
- "Schedules run only while Tacet is running, so they go with `tacet start`." — `README.md:515`.
- No API creates a schedule: the conductor proposes one and the human confirms on a card; API has list/runs/run/pause/resume/delete — `src/server/api.ts:240-253`, `README.md:503-511`.
- PR polling is a third in-process timer (default 60 s) calling `gh` — `src/gateway.ts:3523`, `README.md:415`, `:422`.
- The daily turn budget uses a UTC date (`new Date().toISOString().slice(0, 10)`) while schedules use local time — `src/gateway.ts:326`, `src/schedules.ts:11`, `:79`.

### Inferences
- If the cloud gateway is an always-on service, both features work unchanged (webhook egress needs a NAT/egress path). The AWS mapping only becomes necessary if the gateway is allowed to scale to zero or if native channels are wanted.
- Notifications → **SNS** `Publish` to a per-project/per-user topic (`CreateTopic`, `Subscribe` with email/SMS/HTTPS/SQS/Lambda protocols) or **SES** `SendEmail`/`SendRawEmail` (v1) or SESv2 `SendEmail`. Implementation seam: `sendNotice` is a free function, not an interface; adding `format: "sns" | "ses"` or extracting a `Notifier` interface is a small change. With remote access (Q4) the notice could finally carry a link that answers the card.
- Schedules → **EventBridge Scheduler** `CreateSchedule`/`UpdateSchedule`/`DeleteSchedule`/`GetSchedule`/`ListSchedules`: `every: "2h"` → `rate(2 hours)`; `at: "09:00", days: [mon..fri]` → `cron(0 9 ? * MON-FRI *)` with `ScheduleExpressionTimezone`; `paused` → `State: DISABLED`. Target: SQS `SendMessage` (gateway consumes with `ReceiveMessage`/`DeleteMessage`) or a Lambda that calls `POST /v1/schedules/<name>/run` (which already exists — `api.ts:245-246`) and, if needed, first wakes the gateway (`ecs:UpdateService` desiredCount 1). Semantics to preserve: "runs once later the same day if missed, never twice" (`schedules.ts:72`) differs from EventBridge Scheduler's flexible-window/retry semantics and would need an idempotency check against `state/scheduleRuns`.
- "Machine's local time" becomes ambiguous in a container (UTC by default); a schedule needs an explicit time zone field in the cloud.
- PR status polling → could become GitHub webhooks through API Gateway/Lambda or stay as polling; this is not an AWS-emulator concern unless CodeCommit/CodeBuild replace GitHub.

### Gaps
- No retry, dedupe or delivery guarantee exists for notifications today (one attempt, 10 s timeout), so there is no stated requirement to map onto SNS/SES delivery semantics.
- How schedule firing should behave with multiple gateway instances is undefined (today a second instance is refused).

---

## 8. Test structure, CI, and where emulator-backed integration tests would slot in

### Takeaway
There are 39 `node:test` files run by one explicit `npm test` command, with no real agent or network dependency: a scripted ACP mock agent, a scripted MCP server, in-test fake adapters and a fake PR provider, and real temporary git repositories. CI is a single job matrix whose required legs are Windows; Linux and macOS are experimental. There is no service container, no Docker and no env-gated test today.

### Cited Findings
- Runner and file list: `node --import tsx --test test/m1.test.ts … test/session-leak.test.ts` — 39 files named explicitly in the script — `package.json:44`; "A new test file must be added to the `test` script in `package.json`" — `CONTRIBUTING.md:44`.
- "all tests; no real agent needed" — `README.md:654`; "no real agent or login needed" — `CONTRIBUTING.md:31`.
- Mock agent: `test/fixtures/mock-agent.ts` is a full ACP agent over stdio (initialize, `session/new`, prompt with text, a plan, one permission-gated tool call; `MOCK_DELAY_MS`, `MOCK_FAIL=1`) — `test/fixtures/mock-agent.ts:1-22`, `:53`, `:60-68`. It is registered as profile `mock` only when running from source ("part of a checkout, not of the installed package") — `src/config.ts:43-44`. Usable by hand: `tacet --conductor mock --worker mock` — `CONTRIBUTING.md:38`.
- Mock MCP server: stdio, Streamable HTTP or SSE, with crash/delay/log knobs — `test/fixtures/mock-mcp.ts:1-19`.
- Typical gateway test set-up: make a temp git repo with one commit, then `new Gateway({ auth: new LocalTokenAuth(), storage: new MemoryStorage(), runner: new LocalProcessRunner(), adapter: new AcpAdapter(), profiles, projectRoot: repo, … })`, `listen()`, and poll `gateway.isQuiet()` — `test/m1.test.ts:28-55`.
- Provider usage across tests (grep counts): 25 test files use `MemoryStorage`; 3 use `SqliteStorage` (`test/m4.test.ts`, `test/clear.test.ts`, `test/blocks.test.ts`); 26 use `LocalTokenAuth`; 26 use `LocalProcessRunner`.
- Storage contract and restart tests: `test/m4.test.ts:96-113` (event order, upsert, list order, reopen) and gateway restart on the same SQLite file — `test/m4.test.ts:72`, `test/clear.test.ts:281-290`, `test/blocks.test.ts:350-360`.
- Fakes at the seams: `class World implements AgentAdapter`, `class FakeGitHub implements PullRequestProvider` injected as `pullRequests: github` — `test/pr.test.ts:18-60`, `:103`.
- HTTP/auth tests hit the real server over loopback — `test/m3.test.ts:86-121`, `:189-191`; CLI/background tests spawn the real CLI — `test/background.test.ts:19-27`, `:40-66`.
- Test options exist to speed timers (`scheduleTickMs`, `mcpTuning`, `askTimeoutMs`, `watch.intervalMs`) — `src/gateway.ts:141-151`, `:171-174`, `:528`.
- CI: triggers on push to `main` and PRs; matrix `windows-latest` Node 22 and 24 (required), `ubuntu-latest` and `macos-latest` Node 22 with `continue-on-error` ("Tacet has only been run on Windows so far. The other systems are here to find out what breaks, and do not fail the run until they have passed once."); 20-minute timeout — `.github/workflows/ci.yml:3-6`, `:18-30`. Steps: checkout, setup-node with npm cache, set a git identity ("The tests make real git repositories and commits"), `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, `npm pack --dry-run --ignore-scripts` — `.github/workflows/ci.yml:32-48`. No `services:` block.
- Dependabot groups `@agentclientprotocol/*` and `@modelcontextprotocol/*` — `.github/dependabot.yml:10-11`.
- Conventions that constrain new tests: "Line endings… the project is developed on Windows" and "No new runtime dependency without a reason… The installed package is kept small" — `CONTRIBUTING.md:46-47`.
- Other harnesses: `npm run spike` (two mock workers through a memory gateway) and `npm run chat` (scripted conductor chat) — `package.json:41`, `:43`; `scripts/spike.ts:1-40`.

### Inferences (recommended slotting; not in the repo)
- **Separate script, natural gating.** Because `npm test` lists files explicitly, new files under e.g. `test/cloud/*.test.ts` will not run unless added. Add `"test:cloud": "node --import tsx --test test/cloud/*.test.ts"` and leave `npm test` untouched, so Windows CI legs and contributors without Docker are unaffected.
- **Env-var gate inside the tests** as a second guard, e.g. skip unless an endpoint variable such as `AWS_ENDPOINT_URL` (honoured natively by AWS SDK for JavaScript v3) or a `TACET_CLOUD_TEST=1` flag is set, using `node:test`'s `{ skip }` option.
- **CI job.** Add a distinct job on `ubuntu-latest` (GitHub-hosted service containers require a Linux runner — general knowledge) that starts the emulator as a `services:` container or with `docker run`, exports dummy credentials and the endpoint URL, and runs `npm run test:cloud`. It should be `continue-on-error` at first, matching how the repo already treats Linux.
- **Dependencies.** Put `@aws-sdk/*` clients in `devDependencies` or `optionalDependencies`, or in a separate package/entry point (e.g. `src/providers/aws/`) loaded by dynamic `import()` the way `cli.ts` already lazy-loads commands (`src/cli.ts:113`, `:118`, `:124`), to respect `CONTRIBUTING.md:47`.
- **Highest-value emulator tests, in order:**
  1. *Storage contract suite* parameterised over providers: lift the assertions of `test/m4.test.ts:96-113` into a shared function and run it against `MemoryStorage`, `SqliteStorage` and the DynamoDB/Postgres provider; add concurrency (`appendEvent` ordering), `list` insertion order, large values, pagination past 1 MB of query results.
  2. *Gateway restart-recovery on cloud storage*: rerun the restart scenarios of `m4`/`clear`/`blocks` with the cloud `StorageProvider` and the mock agent (two `Gateway` instances in sequence on the same table).
  3. *Artifact store on S3*: put/get/range/delete of kept copies, including the 5 MB / 50 MB limits (`tracker.ts:22-23`) and the audio/video `Range` path (`api.ts:322-337`).
  4. *Secrets resolution*: `${env:…}`/secret references resolved from Secrets Manager / SSM, including the "NAME is not set" path and scrubbing (`registry.ts:191-213`).
  5. *Auth provider*: JWT issued by the emulated user pool accepted, tampered/expired rejected, `Principal` mapping; then the `m3` HTTP tests rerun with that provider and a non-loopback host configuration.
  6. *Schedules*: translation of `every`/`at`/`days`/`paused` to scheduler expressions and state (API-level round trip); firing into SQS if the emulator actually triggers targets.
  7. *Notifications*: SNS `Publish` observed through an SQS subscription; SES send recorded by the emulator.
  8. *Runner control plane*: `RunTask`/`DescribeTasks`/`StopTask` lifecycle mapping to `AgentProcess.exited`/`kill()` with the mock agent image, if the emulator really runs containers.
  9. *Infrastructure smoke*: deploy the IaC (once it exists) to the emulator and assert the resources and IAM wiring resolve.
- An end-to-end "cloud mode" test is feasible without real agents: run `Gateway` with cloud storage/auth providers plus `LocalProcessRunner` and the `mock` profile, drive it over `/v1`, and assert on rows/objects in the emulator. Note the mock profile is absent from a compiled/packed build (`config.ts:44`), so a containerised gateway under test must run from source or be given a custom profile through `profiles` in config (`README.md:341-343`).

### Gaps
- No coverage tooling or test-duration data is in the repo; how long the current suite takes on Linux is unknown (Linux leg is experimental and its pass/fail history is not in the checkout).
- Whether Linux currently passes `npm test` was not run as part of this investigation (read-only brief; no `node_modules` present in the checkout).

---

## 9. AWS SDK dependencies or infrastructure-as-code already present

### Takeaway
None. The repo has no AWS SDK, no emulator tooling, no Dockerfile, no compose file and no IaC of any kind.

### Cited Findings
- Runtime dependencies are exactly: `@agentclientprotocol/claude-agent-acp`, `@agentclientprotocol/sdk`, `@modelcontextprotocol/sdk`, `ink`, `react`, `zod` — `package.json:54-61`. Dev dependencies are fonts, React types/DOM, Vite, `lowlight`, `mermaid`, `react-markdown`, `remark-gfm`, `tsx`, `typescript` — `package.json:62-77`.
- `package-lock.json` contains zero matches (case-insensitive) for `@aws-sdk`, `aws-sdk`, `@smithy`, `localstack`, `aws-cdk` or `testcontainers` (grep count 0).
- `git ls-files` (145 files) contains no path matching `docker`, `compose`, `.tf`, `cdk`, `sam`, `template.yml/yaml`, `serverless`, `Procfile`, `.devcontainer`, `k8s` or `helm`.
- Storage uses Node's built-in `node:sqlite`, so there is no native database dependency — `src/providers/sqlite.ts:3`; engine floor is Node ≥ 22.13 — `package.json:27-29`.
- Package is `private: true`, version `0.0.1`, "not published to npm yet; it installs from a clone" — `package.json:3`, `:5`; `README.md:28`. The published file set would be `bin`, `dist`, `themes`, README, LICENSE — `package.json:33-39`.
- Build: `npm run build` = Vite GUI build + `tsc -p tsconfig.build.json` into `dist/` — `package.json:51`; `tsconfig.build.json:1-10`.

### Inferences
- A container image is straightforward to derive from the existing packaging (`npm pack` → install tarball → `tacet serve --cwd /workspace`), plus git, `gh` and agent CLIs. `tacet serve` already handles `SIGTERM` (`src/cli.ts:165-166`), which is what ECS sends on stop.
- Everything cloud-related (SDK clients, IaC, Dockerfile, emulator config, CI job) is greenfield, so the emulator choice is unconstrained by existing code.

### Gaps
- None for this question; absence was checked by grep over tracked files and the lockfile.

---

## 10. Hardest parts of a cloud version that an emulator will not validate well

### Takeaway
The emulator can validate Tacet's calls to data-plane style services (DynamoDB/S3/Secrets/SNS/SQS/Scheduler/Cognito token checks). It cannot validate the parts that make Tacet what it is: long-lived interactive agent processes, shared-filesystem git worktrees, streaming through a load balancer, agent CLI sign-in inside containers, and the project's Windows-first/untested-on-Linux status.

### Cited Findings (the code facts behind each risk)
1. **Long-lived, bidirectional agent sessions.** stdin/stdout NDJSON for the life of the session with agent-initiated requests that block on the gateway — `src/adapters/acp.ts:177-213`; turns expected to run up to tens of minutes — `README.md:451-453`; resume only if the agent supports `loadSession` — `src/adapters/acp.ts:238`, `:252-253`.
2. **Shared filesystem and identical paths.** Worktrees under the project root — `src/git/worktree.ts:44-45`; gateway-side git/commit/merge/diff/checks in the worker's directory — `src/gateway.ts:2289-2290`, `:3701`; absolute helper paths handed to the agent — `src/config.ts:28-31`; file viewer reads worktree paths and `git cat-file` — `src/files/tracker.ts:671-680`; `GIT_OPTIONAL_LOCKS=0` is set specifically to avoid writing a worker's index — `src/files/sweep.ts:30-32`.
3. **Loopback assumptions.** Bind address — `src/server/http.ts:93`; advertised URL — `:107`; Host allow-list and `http://` origin — `src/server/api.ts:56-68`; callback URL given to agents — `src/gateway.ts:2401-2408`; README — `README.md:687`.
4. **Streaming.** SSE with a 25 s heartbeat, full-history replay, and `x-accel-buffering: no` — `src/server/api.ts:135-162`; listeners are an in-memory set on one process — `src/gateway.ts:368`, `:647-654`. No WebSocket is used.
5. **Single instance, in-memory coordination.** Token map, timers, event chain, card waiters — `src/gateway.ts:367-422`; second gateway refused — `src/cli.ts:36-45`; pid-file liveness — `src/commands/background.ts:18-26`.
6. **Agent CLI installation and sign-in.** Detection by PATH and a credentials file in the home directory — `src/agents/detect.ts:7-30`; interactive `login` hints — `src/config.ts:55-94`; "installed and logged in" — `README.md:45`; MCP servers needing interactive OAuth are unsupported — `README.md:575`, `:624`.
7. **Platform.** "Kiro CLI and Claude Code on Windows… the only agents and platform it has been run on" — `README.md:28`; "macOS and Linux are untested" — `README.md:648`; Windows-specific branches: shell spawning of `.cmd` shims — `src/providers/runner.ts:33-37`; `taskkill /T /F` for process trees with plain `child.kill("SIGKILL")` elsewhere — `src/checks.ts:30-34`, `src/mcp/upstream.ts:85`; `where` vs `which` — `src/agents/detect.ts:9`; `cmd /c start` vs `xdg-open` — `src/cli.ts:52-60`; `windowsHide: true` passed on spawns (e.g. `src/providers/runner.ts:43`, `src/git/worktree.ts:20`); CI treats Linux as experimental — `.github/workflows/ci.yml:19-21`.
8. **No sandbox, inherited environment.** `README.md:643`; `src/providers/runner.ts:41`; `src/checks.ts:23`; SECURITY.md: "Tacet runs coding agents on your machine with your credentials" — `SECURITY.md:23`.
9. **Unbounded growth.** "The event log is never trimmed" — `README.md:645`; whole-log reads — `src/gateway.ts:875-877`.
10. **External non-AWS dependencies.** `gh` CLI and GitHub for PRs — `src/providers/pullrequests.ts:48-57`; model providers behind each agent CLI; user MCP servers (remote HTTP/SSE or local commands) — `src/mcp/upstream.ts:12-14`, `:177`.

### Inferences (why an emulator falls short on each)
1. Emulators typically accept ECS/Fargate control-plane calls but either do not run real containers or run them without ECS Exec-style interactive attach; whether a remote runner can hold an hours-long stdio stream, survive a task replacement, and resume a session can only be shown on real compute. The mock agent also hides real agents' start-up time, memory and resume behaviour.
2. EFS in an emulator is a control-plane stub or a local bind mount; it will not reproduce NFS latency, locking and consistency under concurrent `git worktree add`/`merge`/`status` from several containers, nor `fs.watch` behaviour on network filesystems (themes use `fs.watch` — `src/theme/store.ts:243`). On Linux `child.kill("SIGKILL")` kills only the shell, not its children (the Windows branch uses `taskkill /T`), so check timeouts may leak processes in containers (general knowledge about process groups; the branch is at `src/checks.ts:30-34`).
3. Emulated ALBs generally do not model idle timeouts, HTTP/2 buffering, TLS termination or the `authenticate-cognito` redirect flow faithfully. The 25 s heartbeat is below ALB's default 60 s idle timeout (general knowledge), which is promising but must be proven on a real load balancer, as must SSE reconnection through deploys.
4. Emulated Cognito is usually enough for token issuance and JWKS verification, but hosted-UI/OAuth flows, MFA, and ALB integration are weaker; treat a pass there as "the provider code parses tokens", not "sign-in works".
5. Single-instance correctness (leases, failover, no double-firing of schedules, no two gateways merging the same branch) depends on real service consistency and task lifecycle timing.
6. Agent licensing/sign-in is a vendor and legal matter, not a technical one the emulator can touch: whether Kiro CLI, Claude Code or Codex may be run headlessly as a shared hosted service, and how each authenticates without a browser, must be established per vendor. Only `ANTHROPIC_API_KEY` is recognised by Tacet's own detection.
7. An emulator-based CI job will run on Linux, which is the platform Tacet itself declares untested; early failures are as likely to be Linux portability bugs in Tacet as cloud bugs. Getting the existing `npm test` green on `ubuntu-latest` is a prerequisite that needs no emulator.
8. IAM in emulators is commonly permissive or unenforced by default, so least-privilege task roles, tenant isolation and "agent cannot read the gateway's secrets" cannot be trusted from emulator results.
9. Cost, throttling, item-size and payload limits (DynamoDB 400 KB items, 1 MB query pages, API rate limits) are often not enforced identically by emulators; size/limit tests should be written as explicit assertions in Tacet's provider code.
10. GitHub, model APIs and third-party MCP servers are outside any AWS emulator; they need their own fakes (the repo already has `FakeGitHub`, the mock agent and the mock MCP server).

### Gaps
- Which emulator is used and its exact fidelity for ECS, EFS, ELBv2, Cognito, EventBridge Scheduler and AgentCore is being researched separately; the statements above about emulator behaviour are general expectations, not findings about a specific product.
- Vendor terms for server-side use of the agent CLIs were not researched (out of scope: codebase only).

---

## Appendix A. Consolidated component → AWS service/API map (inference; for emulator coverage checks)

| Tacet component (file) | Today | AWS service(s) | Operations Tacet-in-the-cloud would call |
| --- | --- | --- | --- |
| `StorageProvider` events + docs (`src/providers/storage.ts`, `sqlite.ts`) | SQLite file | DynamoDB *or* RDS/Aurora PostgreSQL | DynamoDB: `CreateTable`, `DescribeTable`, `PutItem` (+ConditionExpression), `UpdateItem` (ADD counter), `TransactWriteItems`, `GetItem`, `Query`, `DeleteItem`, `BatchWriteItem`. RDS: `CreateDBInstance`/`CreateDBCluster`, `DescribeDBInstances`, then SQL over the Postgres protocol; optionally RDS Data API `ExecuteStatement` |
| Kept file copies / artifacts (`src/files/tracker.ts`) | `.tacet/local/files` | S3 | `CreateBucket`, `PutObject`, `GetObject` (Range), `HeadObject`, `DeleteObject`, `ListObjectsV2`, presigned GET |
| Repo + worktrees (`src/git/*`) | local disk | EFS (or EBS/ephemeral + git remote; optionally CodeCommit) | EFS `CreateFileSystem`, `CreateMountTarget`, `CreateAccessPoint`, `DescribeFileSystems`; data plane is NFS |
| `AuthProvider` + sign-in (`src/providers/auth.ts`, `src/server/api.ts`) | random token + cookie | Cognito user pools; ALB (or API Gateway) | `cognito-idp`: `CreateUserPool`, `CreateUserPoolClient`, `AdminCreateUser`, `AdminSetUserPassword`, `InitiateAuth`/`AdminInitiateAuth`, `GetUser`, JWKS endpoint, OAuth2 endpoints. `elasticloadbalancingv2`: `CreateLoadBalancer`, `CreateTargetGroup`, `RegisterTargets`, `CreateListener`, `CreateRule` |
| `RunnerProvider` (`src/providers/runner.ts`) | child process | ECS on Fargate/EC2 (alt. EC2+SSM; AgentCore Runtime) | `ecs`: `RegisterTaskDefinition`, `CreateCluster`, `RunTask`, `DescribeTasks`, `StopTask`, `ExecuteCommand`, `ListTasks`, `CreateService`/`UpdateService`. `ecr`: `CreateRepository`, `GetAuthorizationToken`. `ssm`: `StartSession`/`SendCommand` (EC2 variant). `iam`: `PassRole` |
| Gateway + agent logs (`gateway.log`, `onStderrLine`) | file / events | CloudWatch Logs | `CreateLogGroup`, `CreateLogStream`, `PutLogEvents`, `GetLogEvents`, `FilterLogEvents` |
| Secrets (`${env:NAME}`, `TACET_NOTIFY_URL`, `gh`/agent tokens) (`src/mcp/registry.ts`) | process env | Secrets Manager, SSM Parameter Store, KMS | `secretsmanager`: `CreateSecret`, `PutSecretValue`, `GetSecretValue`, `DescribeSecret`. `ssm`: `PutParameter`, `GetParameter`, `GetParameters`, `GetParametersByPath`. `kms`: `Decrypt`, `GenerateDataKey` |
| Notifications (`src/notify.ts`) | webhook POST | SNS and/or SES | `sns`: `CreateTopic`, `Subscribe`, `Publish`. `ses`/`sesv2`: `SendEmail`, `VerifyEmailIdentity`/`CreateEmailIdentity` |
| Schedules (`src/schedules.ts`, gateway timer) | JSON + 30 s tick | EventBridge Scheduler (+ SQS or Lambda target) | `scheduler`: `CreateSchedule`, `UpdateSchedule`, `GetSchedule`, `ListSchedules`, `DeleteSchedule`, `CreateScheduleGroup`. `sqs`: `CreateQueue`, `SendMessage`, `ReceiveMessage`, `DeleteMessage`. `lambda`: `CreateFunction`, `Invoke` |
| Single-gateway lock (`src/commands/background.ts`) | pid file | DynamoDB conditional write or ECS service | `PutItem` with condition / `UpdateService` |
| Static GUI (`dist/gui`) | served by gateway | unchanged, or S3 + CloudFront | `PutObject`; `cloudfront:CreateDistribution` (optional) |
| Pull requests (`src/providers/pullrequests.ts`) | `gh` CLI | unchanged (GitHub), token in Secrets Manager; alt. CodeCommit | `GetSecretValue`; CodeCommit `CreatePullRequest`, `GetPullRequest` (only if replacing GitHub) |
| IAM for all of the above | user's own creds | IAM, STS | `CreateRole`, `PutRolePolicy`/`AttachRolePolicy`, `sts:AssumeRole`, `GetCallerIdentity` |

## Appendix B. Code changes a cloud mode needs before any emulator test is meaningful (inference)

1. A second composition root (provider factory) beside `createGateway` — `src/settings.ts:151-195`.
2. Configurable bind address, public base URL, allowed hosts/origins, `Secure` cookie; fail instead of port fallback; an unauthenticated health route — `src/server/http.ts:93-107`, `src/server/api.ts:56-86`.
3. Use of `Principal` for authorisation and storage scoping — `src/server/api.ts:90-91`.
4. New seams: artifact store (`src/files/tracker.ts:558-612`), workspace/git operations (`src/git/*`, `src/checks.ts`), rules/schedules/appearance/MCP-approval stores (`src/rules/store.ts`, `src/schedules.ts`, `src/theme/store.ts`, `src/mcp/registry.ts:123-124`).
5. Path and URL indirection for remote runners: `spec.cwd`, `nodeScript()`, `TACET_URL` — `src/config.ts:28-31`, `src/gateway.ts:2399-2413`.
6. Explicit env allow-list for agents and checks — `src/providers/runner.ts:41`, `src/checks.ts:23`.
7. Event-log pagination/retention — `README.md:645`, `src/gateway.ts:875-877`.
8. Linux green on the existing suite — `.github/workflows/ci.yml:19-30`.
