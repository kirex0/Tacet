# Troubleshooting

Start with `tacet doctor`. It checks that each agent profile is installed, starts and can open a session, and connects once to each MCP server that is enabled and approved. It sends no prompts, so it shows that an agent starts and not that it can answer. `tacet doctor --prompt` (or `tacet doctor --prompt <agent>`) also sends each agent one small prompt and reports whether an answer came back and how long it took, or the error it failed with; it spends one small request per agent.

## Starting Tacet

| What you see | Why | What to do |
| --- | --- | --- |
| "Tacet is already running for this project" | One gateway runs per project, and one is up | `tacet open` to use it, or `tacet stop` to stop it |
| "the terminal UI needs an interactive terminal" | `tacet` was run in a pipe or a script | Use `tacet serve`, or `npm run chat` in a clone |
| "could not read .tacet/config.json" | The config file is not valid JSON, or is not an object | Fix the file; the message has the parse error |
| "The Tacet web GUI has not been built yet" | A linked clone has no `dist/gui` | `npm run build:gui` |
| "This sign-in link has expired or was already used" | A sign-in link works once | `/ui` in the terminal UI, or `tacet open`, for a new one |
| The port is taken | Another program has 4747 | `--port <n>`, `TACET_PORT`, or `port` in the config file |
| A background gateway will not start | | Read `.tacet/local/gateway.log`; `tacet start` prints its last lines when it fails |

## Agents

| What you see | Why | What to do |
| --- | --- | --- |
| Every message fails with "The conductor failed: `<agent>` could not log in", although `tacet doctor` says the agent is fine | `tacet doctor` sends no prompt. The agent starts but cannot answer: not logged in, or its own installation is broken. The message includes the agent's own error. | Run `tacet doctor --prompt <agent>` and read the error. Fix the agent's own CLI (log in, or reinstall it), then send a message to try again. |
| `tacet doctor` says an agent is not ready | It is not installed, or not logged in | Follow the hint it prints. Each agent is signed in with its own CLI; Tacet holds no credentials. |
| A card asks which agent to use every time | `worker` is `ask` and several agents are ready | Set `worker` to a profile name, or to `auto` |
| "several agents are available; name a profile" | The same, when no one can be asked | The same |
| A worker fails because its agent is full | The profile's `maxWorkers` is reached and the work was sent there by name or by a rule | Raise the limit, or let `auto` choose |
| A worker failed with "is not logged in" or an authentication error halfway through | The agent's login expired while Tacet was running | Log in to the agent again (`claude`, or the agent's own sign-in). The work is kept in the worker's worktree. Ask the conductor to hand it to another agent, or back to the same one once you are logged in (`worker_handoff`). Tacet passes over that agent for new work until one of its workers finishes a turn. |
| A model name is refused | Nothing the agent offers matches it | The message lists what the agent offers. Add a name of your own under `modelAliases`. |

## Workers

| What you see | Why | What to do |
| --- | --- | --- |
| Workers share your working folder | The project is not a git repository, or has no commit | `git init` and make a first commit |
| A report says "not checked" | The worker changed no files, or no checks are set up | List `checks` in the config file; see [Checks](workers.md#checks-verifying-done) |
| Checks pass on your machine and fail for workers | Checks run in the worker's worktree, a fresh checkout without your untracked files or installed dependencies | Make the check command set up what it needs, or record a [lesson](rules-and-lessons.md#lessons) so workers know |
| Work will not merge | Its checks failed, a required review is missing, or it conflicts | The conductor is told which; conflicts are reported, never forced |
| A card says a worker is stuck | It repeated a tool call, went silent, or ran one very long turn | Answer the card; tune `watch` in the config file. See [Stuck workers](workers.md#stuck-workers). |
| Work is paused with a budget card | `budget` is used up | Allow more turns on the card, or raise the limit |
| A worker failed with "could not be resumed after a restart" | Its agent could not reopen the session | Ask the conductor to start a new worker on the task; the ledger and the worker's branch are kept |

## Pull requests

Tacet uses the GitHub CLI and holds no token. If opening a pull request fails, check that `gh auth status` succeeds in the project folder and that the remote named in `pullRequests.remote` (default `origin`) exists.

## MCP servers

`tacet mcp list` shows every server and how it stands. `tacet mcp test <name>` starts one and lists its tools.

| Status or message | Why | What to do |
| --- | --- | --- |
| `needs approval` | It is declared in the project and you have not allowed it on this machine | Answer its card, or run `tacet mcp test <name>` in a terminal |
| "NAME is not set" | The entry reads `${env:NAME}` and the variable is missing | Set it in the environment Tacet starts from |
| "<server> is not available" | The server exited or could not be reached; it is retried after 1, 5 and 30 seconds, then every 5 minutes | Read the reason beside it in `tacet mcp list` |
| "<server> is busy" | A call waited more than 120 seconds for its turn | Raise `concurrency`, if the server is safe to call in parallel |
| A server appears twice, or its tools clash | It is declared in the agent's own config as well as in Tacet | Declare it in one place |
| A reviewer sees none of a server's tools | The server marks no tool read-only | List its read tools under `tools.readOnly` |
| A remote server is unavailable with a sign-in request | Interactive sign-in is not supported yet | Use a header or an environment variable |

## Display

| What you see | Why | What to do |
| --- | --- | --- |
| Boxes or glyphs are garbled | The terminal cannot draw them | `TACET_ASCII=1`, or the `safe` theme |
| No colour | `NO_COLOR` is set, or the terminal reports none | Unset it |
| Nothing animates | A reduced-motion signal, SSH, or motion `off` | `/motion calm` or `/motion full` lifts it for that surface |
| No scene strip | Motion is not `full`, or the terminal is smaller than 80 by 30 | `/motion full`, `/scene small`, a larger window |
| "theme ... failed to load" | The file has a problem; its last good version stays in use | `tacet theme check <file>` prints every problem |

## Still stuck

`tacet status` shows what the last run left without starting anything. Open an issue with what you ran, what you expected, your operating system and which agent was in use. For a security problem, follow `SECURITY.md` instead of opening a public issue.
