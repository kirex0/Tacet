# MCP servers

You may already rely on MCP servers: Figma, a database, a design tool. Tacet runs them for you, once, and offers them to its agents the same way whichever agent a worker runs on. The conductor sees one line per server and chooses which workers get which, so a worker carries only the tools it needs.

> **Not merged yet** ([kirex0/Tacet#5](https://github.com/kirex0/Tacet/pull/5)). A hosted gateway adds a third, company layer of servers set by whoever deploys it, and can limit which other servers may run. See [Company standards](hosted-mode.md#company-standards).

## Declaring servers

Servers are declared in two places. A project entry replaces a user entry of the same name.

| File | For | Commit it? |
| --- | --- | --- |
| `mcp` in `.tacet/config.json` | Servers this project uses | Yes. Each needs your approval on every machine (see [Approving a project's servers](#approving-a-projects-servers)). |
| `~/.tacet/mcp.json` | Servers you want in every project. The same shape as the `mcp` object, with the names at the top level. | It is not in the project |

```json
{
  "mcp": {
    "figma": {
      "description": "Read Figma designs and their components",
      "url": "https://mcp.figma.com/mcp",
      "headers": { "Authorization": "Bearer ${env:FIGMA_TOKEN}" },
      "tools": { "allow": ["get_*"], "card": ["*"] }
    },
    "postgres": {
      "description": "Query the dev database (read-only role)",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-postgres", "${env:DEV_DB_URL}"],
      "concurrency": 1,
      "attach": { "tags": ["backend", "data"] }
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `description` | Required. One line. It is all the conductor sees of the server, so it decides when the server is chosen. |
| `command`, `args`, `env` | A server Tacet starts on this machine. |
| `url`, `headers` | A remote server. Tacet tries Streamable HTTP, then the older SSE transport. Exactly one of `command` and `url` is required. |
| `runs` | `"gateway"` (default): Tacet runs it. `"agent"` is accepted, but such a server is listed as unavailable until agent placement is built. |
| `roles` | Who may be given it: `"conductor"`, `"worker"`. Default `["worker"]`. |
| `attach` | When it is given without being asked for: `"always"`, or `{ "tags": [...] }` for workers with any of those tags. |
| `tools` | Permission rules: lists of tool-name patterns `allow`, `card`, `deny`, and `readOnly` for tools you vouch for as read-only. |
| `concurrency` | A whole number of 1 or more: how many calls to this server run at once, across everyone. Calls beyond it wait their turn. Left out: no limit. Use 1 for a server with one shared state, such as a desktop app, a browser or a database session. |
| `timeoutSeconds` | How long one call may run. Default 120. |
| `enabled` | `false` keeps the entry without using it. |

Names are lowercase letters, digits and hyphens, at most 31 characters. `tacet-worker` and `tacet-conductor` are reserved. An entry that is wrong does not stop Tacet: it is listed as unavailable with what is wrong with it. A call that waits more than 120 seconds for its turn fails with "<server> is busy". Text in a result is cut at 200,000 characters, with a line saying how much was dropped.

## Secrets

Any string in an entry may contain `${env:NAME}`, which is filled in from Tacet's environment when the server is started. If the variable is not set the server is unavailable with the reason "NAME is not set" and nothing is started. Filled-in values are never shown in a listing, an event, a card or an error message. Keep tokens out of `.tacet/config.json`; put them in your environment.

## Approving a project's servers

**Servers declared in a project need your approval.** `.tacet/config.json` is meant to be committed, so a cloned repository could otherwise make Tacet run commands and read your environment just by being opened. A server from the project stays `needs approval` and nothing is started, connected or read for it until you allow it on a card. The card shows where it is declared, the exact command and arguments or the address (with `${env:...}` left as written), the names of the headers and the variables it reads. Your approval is kept in `~/.tacet/approved-mcp.json`, outside the project, against a hash of its `command`, `args`, `env`, `url` and `headers`. Change any of those and you are asked again; changing the description, `attach`, `tools`, `roles`, `concurrency` or `enabled` does not. Servers in your own `~/.tacet/mcp.json` are trusted and start at once.

## Where servers run

The gateway starts every enabled, approved server when it starts, with the project folder as its working directory, and keeps it up. A server that exits is started again after 1 second, then 5, then 30, then every 5 minutes, and calls made meanwhile fail at once with "<server> is not available" and the reason. It is stopped when Tacet stops. In this version servers run in your main checkout, not in a worker's worktree, so a server that writes files to the project is not a good fit. Servers that need an interactive sign-in are not supported yet: a remote server that answers with a sign-in request is listed as unavailable.

`tacet mcp list` shows every server, whether it is declared in the project or in your file, and its status. `tacet mcp test <name>` starts one, lists its tools and stops it; for a project server you have not approved it asks on the terminal, and when there is no terminal it refuses and says how to approve. `tacet doctor` checks every enabled, approved server the same way.

## How an agent gets a server

The conductor chooses. `mcp_list` shows it each server with its description, status and tool count (never the tools), and `worker_start` and `review_start` take `mcp: ["figma", ...]`. A worker carries only the tools of the servers it was given, so give a worker only what its task needs. Three things decide the set, and the result is stored on the worker (`worker_list` and `worker_read` show it):

- the servers the conductor names;
- every server with `attach: "always"`, and every server whose `attach.tags` matches one of the worker's tags;
- limited to servers whose `roles` include `"worker"` (a reviewer counts as a worker). A server with `"conductor"` in `roles` is given to the conductor when its session opens, and not to workers unless it also lists `"worker"`.

A name that is unknown, unavailable, waiting for your approval or disabled makes `worker_start` fail with the reason, and nothing starts. A server that would only have been attached, and cannot be used, is left out, and the worker's brief says so. The brief of every worker that has servers names each one with its description, and tells it to say in its report which server it lacked instead of working around it. A running worker's servers cannot be changed; the conductor starts a new worker for that. A resumed worker gets the same set, minus any server that has since been removed, disabled or has failed: its next message says which, and an event is recorded.

## How tools appear to an agent

**Tools look the same as they do natively.** Each server is given to the agent as an MCP server of its own, named exactly as in your config, with the server's own tool names, descriptions and schemas; the agent cannot tell it is going through Tacet. Calls go through the gateway, which runs the one connection to the server. If the server is still starting, the agent's first request for its tools waits up to 20 seconds; after that the server is left out of the session and the worker is told in its next message. The tool list is fixed for the life of a session.

A server declared both in the agent's own config (for example Claude Code's `.mcp.json`) and in Tacet under the same name will clash or appear twice. Declare it in one place.

## Who may call what

Tacet decides every call to a server's tools, the same way for every agent. Some agents never ask permission for these tools themselves, so this decision is often the only check. The `tools` rules of an entry are lists of tool-name patterns, where `*` is the only wildcard, it matches any run of characters, and the whole name must match (case matters):

```json
"tools": {
  "deny": ["delete_*"],
  "allow": ["get_*", "list_*"],
  "card": ["create_*", "update_*"],
  "readOnly": ["search_*"]
}
```

The first list with a matching pattern wins, in the order `deny`, `allow`, `card`. `deny` refuses the call and the tool result says so ("figma › delete_file is not allowed by this project's rules for figma"). `allow` forwards it. `card` asks you first. `readOnly` is not a verdict by itself: it lists tools you vouch for as read-only, for servers that do not mark their tools.

**With no matching rule**, a tool is trusted only as far as it says it is read-only. A tool the server marks `readOnlyHint: true`, or one in your `readOnly` list, is allowed in every trust mode. Any other tool needs a card in `ask` and `standard` mode, and is allowed in `trust` mode. So a server you have written no rules for can read freely and cannot change anything without you, unless you chose `trust`.

### Approval cards for tool calls

A call that needs your approval raises a card, "Worker 3f2a wants to call figma › create_frame", with the tool's description and the arguments shortened to 500 characters. The call is not held open: agents give up on tool calls at different, often short, times. The tool returns at once and tells the worker to end its turn, and the result arrives as the worker's next message. The card offers three answers:

- **Allow once** makes the call and sends the worker its result (text as it is, an image or other non-text item as a line saying what it was).
- **Allow this tool for this worker** does the same and remembers it for that worker: later calls of that tool go straight through and their results come back in the tool call as normal. It also settles any other open cards for that worker and tool, making each call. Another worker still gets its own card.
- **Refuse** tells the worker not to retry and to carry on without it or report that it is blocked.

If the worker ended or was stopped before you answered, the card expires and nothing is called. Cards and grants survive a restart of Tacet. The same call from the same worker with the same arguments does not raise a second card while the first is open.

### Reviewers are read-only

A reviewer is shown only the tools that are marked `readOnlyHint: true` or listed in `readOnly`; the others are left out of its context, and if it calls one anyway it is told that a reviewer may not use a tool that can change things. For a server that marks nothing, list its read tools under `readOnly` or its reviewers will see none.

### The conductor cannot wait on a card

A call from the conductor that would need one is refused with "start a worker for it or ask the human with card_raise". `deny` and `allow` rules work for it as for workers.

**Every call is recorded**, with who made it, the server and tool, whether it was allowed, sent to a card or denied, how long it took and whether it failed. Arguments and results are never recorded, because they can hold secrets or personal data. The card you decide on is the one place the arguments are shown.

If the agent does ask permission for a forwarded tool, Tacet answers for it when the whole title of the request is exactly the tool as that agent names it (Claude Code shows `figma: get_file`), because the real decision is made when the call is forwarded. A command that merely mentions a tool's name still gets its own card, and the blocklist always applies.

## Limits

- No sign-in flow yet: servers that need an interactive OAuth sign-in are unavailable. Use a header or an environment variable.
- Tools only. Resources and prompts of a server are not offered.
- Servers run in your main checkout, not in a worker's worktree, so one that writes files should wait for agent placement.
- A session's servers are fixed when it opens. A running worker cannot be given another server, and a tool a server adds later shows up in sessions opened afterwards.
