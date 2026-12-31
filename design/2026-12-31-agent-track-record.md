# Choosing an agent by its track record: design

Waiting for the owner's approval. Not built. The owner chose the direction (Tacet decides in `auto` mode, by track record) and accepted the calls listed under "Agreed". Choices marked **(my call)** are new here and can be overturned.

## Intent

You should not have to guess which agent is good at what. Tacet already records how each worker's work turned out; in `auto` mode it should use that record to choose, and say why in one line.

## Goals

- In `auto` mode, work of a kind goes mostly to the agents that do that kind well in this project.
- Every choice made from the record is explained with counts a person can check.
- When Tacet asks which agent to use, the card shows the same counts.

## Non-goals

- Choosing a model. An agent runs on whatever model it would have run on.
- Choosing a reviewer. Reviews are picked as they are today.
- Offering or creating rules from the record.
- Sharing records between projects.

It has failed if a few lucky results lock work to one agent, or if a person cannot tell why an agent was picked.

## How it works today

- `requestWorker` in `src/gateway.ts` takes the agent from, in order: the profile named in the request, a routing rule, the person's earlier answer for the task, the default agent, the only agent there is. With none of those it picks (`auto`) or raises the `agent_choice` card (`ask`).
- `auto` uses `rankProfiles`: agents sharing a tag with the work first, then the fewest active workers, ties in profile order. **When every agent is idle this is always the first in the list,** so the others never build a record.
- `WorkerInfo.measure` holds the first check result, send-backs, reviews and the kind of failure. Tags are free text written by the conductor, so "ui" and "frontend" differ.

## Approaches

| Approach | For | Against |
| --- | --- | --- |
| **1. Track record with a threshold (chosen)** | Easy to explain and test | Slow to start |
| 2. The conductor judges from the numbers | Can weigh details of the task | Varies from run to run, costs tokens |
| 3. A constantly adjusting score | Learns fastest | Hard to explain, sensitive to early luck |

## Agreed

- An agent the person names, a confirmed rule and a default agent always beat the record.
- A result is **clean** when checks passed the first time, nothing was sent back, and any review approved it in the first round. Login problems and usage limits do not count against an agent.
- An agent needs at least 5 counted results of a kind before it is compared on that kind.
- Kinds are a fixed list: `frontend`, `backend`, `tests`, `docs`, `bugfix`, `refactor`.
- About 1 job in 10 goes to an agent that is not in the lead.

## Design

### The kind of work

`worker_start` gains an optional `kind`, one of the six, in both the conductor's tools and headless mode. The conductor sets it from the task and leaves it out when none fits. It is stored on `WorkerInfo`. Tags keep their present meaning. A handover keeps the first worker's kind.

Work without a kind, and workers from before this change, have no part in any of this: the agent is picked as today. **(my call)**

### What counts

A worker counts once its checks or conditions have run, or a review of it has come back. Projects without checks can therefore still build a record from reviews. **(my call)**

- A crash counts as not clean. **(my call)**
- Not counted: reviewers, workers that ended through a login problem or a usage limit, and work passed between two agents, because it cannot be credited to one of them. **(my call)**
- Only the latest 30 counted results per agent and kind are used, so an old record fades. **(my call)**

### Choosing in auto mode

The choice starts from the agents `rankProfiles` already allows: available, under their cap, not in trouble. If some share a tag with the work, only those are considered, as the person set those tags up.

1. **Still learning:** fewer than two of them have 5 counted results of the kind. Pick the fewest active workers, then **the fewest counted results of that kind**, then profile order. The middle step is new and spreads the early work.
2. **Leading group:** the agent with the highest clean share, and any other with enough results within 20 percentage points of it. **(my call)** Pick within the group as in step 1. Two agents that are about as good share the work.
3. **Another try:** every tenth job of a kind that Tacet picked itself goes to an agent outside the group, the one with the fewest counted results. It is a count, not chance, so it can be tested and explained. When every agent is in the group there is nothing to try. **(my call)**

A workflow command or a model that only another agent offers still moves the choice, as today.

### Saying why

The reason is stored on the worker and shown in the chat when it starts, in the web GUI and the terminal, and returned from `worker_start`:

- Lead: `Started "Login form" on codex. Frontend work: 9 of 11 clean, against 6 of 10 for claude-code.`
- Another try: `Started "Login form" on kiro, to see how it does now. Frontend work: codex leads with 9 of 11 clean.`
- Still learning: `Started "Login form" on kiro. Not enough frontend results yet to compare agents.`

If a command or model moved the choice, no reason from the record is shown.

### The card in ask mode

Each "Use ... for this task" option gets a line such as `Frontend work: 9 of 11 clean`, or `only 2 results so far`. The clear leader is marked when the leading group is one agent. The order of the options, the focus and what the answers do are unchanged. Without a kind the card is as it is today.

## Where it goes

- New `src/measure/track-record.ts`: pure functions for counting, the leading group, the choice and the sentences. Percentages stay internal; people see counts.
- `src/gateway.ts`: `requestWorker` and `askWhichAgent` call it. `src/core/types.ts`, `src/mcp/server.ts`, `src/mcp/headless.ts` and `src/conductor/briefs.ts` carry `kind`; `gui/` and `src/tui/` show the reason and the option lines.
- Docs: `docs/agents-and-models.md`, `docs/dashboard.md`, `docs/http-api.md`, `CHANGELOG.md`.

## Testing

Unit tests for each counting rule, the threshold at 4 and 5 results, the 20-point edge, every tenth job, the 30-result window, caps and trouble. Gateway tests with scripted agents: a named agent, a rule and a default each beat the record; `auto` spreads early work, then follows the lead; the reason and card lines appear; records survive a restart.

## Risks

- **The conductor may mislabel the kind.** The reason names the kind, so a wrong one is visible.
- **Agents get different work,** and harder jobs may go to a better agent and lower its share. The 20-point margin and the tenth job soften this; they do not remove it.
- **It takes a while.** Two agents need at least 10 counted jobs of one kind between them before the record decides anything.

## Left to the builder

Names of fields and functions, and how the option lines are laid out.
