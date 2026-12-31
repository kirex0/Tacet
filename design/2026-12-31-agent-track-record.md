# Choosing an agent by its track record: design

Approved by the owner on 2026-12-31, subject to a review for gaps; what that review changed is listed under "Found in review". Not built when this was written. The owner chose the direction (Tacet decides in `auto` mode, by track record) and accepted the calls listed under "Agreed". Choices marked **(my call)** are proposals the owner can overturn.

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
| 2. The conductor always judges | Can weigh details of the task | Varies from run to run, costs tokens. Used only until there are enough results |
| 3. A constantly adjusting score | Learns fastest | Hard to explain, sensitive to early luck |

## Agreed

- An agent the person names, a confirmed rule and a default agent always beat the record.
- A result is **clean** when checks passed the first time, nothing was sent back, and any review approved it in the first round. Login problems and usage limits do not count against an agent.
- An agent needs at least 5 counted results of a kind before it is compared on that kind.
- Kinds are a fixed list: `frontend`, `backend`, `tests`, `docs`, `bugfix`, `refactor`.
- Until there are enough results, the conductor chooses.
- About 1 job in 10 goes to an agent that is not in the lead.

## Design

### The kind of work

`worker_start` gains an optional `kind`, one of the six, in both the conductor's tools and headless mode. The conductor sets it from the task and leaves it out when none fits. It is stored on `WorkerInfo`. Tags keep their present meaning. A handover keeps the first worker's kind.

Work without a kind, and workers from before this change, add nothing to the record. **(my call)**

### What counts

A worker counts once its checks or conditions have run, or a review of it has come back. Projects without checks can therefore still build a record from reviews. **(my call)**

- A crash counts as not clean. **(my call)**
- Not counted: reviewers, workers that ended through a login problem or a usage limit, and work passed between two agents, because it cannot be credited to one of them. **(my call)**
- A review with no clear verdict says nothing about the work, so it is ignored. **(my call)**
- Results belong to a profile, not to the agent program: two profiles of one agent, set up differently, have separate records. **(my call)**
- Only the latest 30 counted results per agent and kind are used, so an old record fades. **(my call)**

### Choosing in auto mode

The choice starts from the agents `rankProfiles` already allows: available, under their cap, not in trouble. If some share a tag with the work, only those are considered, as the person set those tags up.

1. **Still learning:** fewer than two of them have 5 counted results of the kind. **The conductor chooses** from what it knows of the task and the agents. So that it cannot stay with a favourite and leave nothing to compare, an agent that already has 5 results is not offered while another allowed agent has fewer. **(my call)** Workers of the kind that are still open count towards the 5 here, so several started at once are spread too. An agent started 10 times at a kind that still has fewer than 5 results stops holding the others back; otherwise one whose work is never checked would keep learning from ever ending. **(my call)** If the conductor names nobody, or an agent that is not offered, Tacet picks the fewest active workers, then the fewest counted results of that kind, then profile order.
2. **Leading group:** the agent with the highest clean share, and any other with enough results within 20 percentage points of it. **(my call)** Within the group Tacet picks the fewest active workers, then the fewest counted results, then profile order. Two agents that are about as good share the work.
3. **Another try:** every tenth job of a kind that Tacet picked itself goes to an agent outside the group, the one with the fewest counted results. It is a count, not chance, so it can be tested and explained. When every agent is in the group there is nothing to try. **(my call)**

A handover in `auto` mode with no agent named is chosen the same way, among the other agents.

A workflow command or a model that only another agent offers still moves the choice, as today.

### When an agent is out of credit

What happens today stays: an agent that hits a usage limit is marked as in trouble and `auto` skips it, its unfinished work is handed to another agent, and the failure does not count against it. An agent in trouble is not "allowed" in any step above, so the learning step does not wait for it to reach 5 results and the tenth job is not spent on it.

Two gaps are closed:

- **More messages are recognised.** `LIMIT` in `src/agents/health.ts` knows "out of credits" and "quota", but not wordings such as "credit balance is too low" or "insufficient credits". Those failures are not seen as a limit, so the agent is not skipped and no handover is offered. Add them, with a test for each.
- **The wait grows.** A limit is forgotten after 15 minutes, so an agent out of credit for days would be given a job, and fail it, again and again. Each further limit failure with no finished turn in between doubles the wait, up to 4 hours. A finished turn resets it. The count must be kept apart from the trouble entry, which is deleted when it expires, and failures while a wait is already running are the same outage and do not lengthen it. The conductor's own limit pause stays at 15 minutes: a longer one would hold back worker reports after credit is back. **(my call)**

An agent the person names is still tried at once, so topping up and saying "use codex" works without waiting. When every agent is in trouble Tacet still tries one, as today, and the conductor tells the person when it fails.

### How the conductor names its choice

`worker_start` gains an optional `pick`: the conductor's own choice, with a short reason. It is separate from `profile`, which stays for an agent the person named and always wins. Without that split Tacet could not tell the person's choice from the conductor's. The conductor's instructions say so plainly: `profile` only for an agent the person named. Tacet also looks for an agent in the person's own words before it uses `pick` or the record; today it does that only in `ask` mode. The reason in `pick` is cut to 120 characters. `pick` is used only in step 1; once the record decides, it is ignored and the result says so. `worker_list` shows the conductor each agent's counts by kind and which agents are offered. In `ask` mode `pick` does nothing: the person chooses on the card. **(my call)**

Work with no kind also uses `pick` in `auto` mode, and falls back to today's choice without one. **(my call)**

### Saying why

The reason is stored on the worker and shown in the chat when it starts, in the web GUI and the terminal, and returned from `worker_start`:

- Lead: `Started "Login form" on codex. Frontend work: 9 of 11 clean, against 6 of 10 for claude-code.`
- Another try: `Started "Login form" on kiro, to see how it does now. Frontend work: codex leads with 9 of 11 clean.`
- Still learning: `Started "Login form" on kiro, the conductor's choice: it knows this UI library. Not enough frontend results yet to compare agents.`

If a command or model moved the choice, no reason from the record is shown.

### The card in ask mode

Each "Use ... for this task" option gets a line such as `Frontend work: 9 of 11 clean`, or `only 2 results so far`. The clear leader is marked when the leading group is one agent. The order of the options, the focus and what the answers do are unchanged. Without a kind the card is as it is today.

## Where it goes

- New `src/measure/track-record.ts`: pure functions for counting, the leading group, the choice and the sentences. Percentages stay internal; people see counts.
- `src/agents/health.ts`: the limit wordings and the growing wait.
- `src/gateway.ts`: `requestWorker` and `askWhichAgent` call it. `src/core/types.ts`, `src/mcp/server.ts`, `src/mcp/headless.ts` and `src/conductor/briefs.ts` carry `kind` and `pick`; `gui/` and `src/tui/` show the reason and the option lines.
- Docs: `docs/agents-and-models.md`, `docs/dashboard.md`, `docs/http-api.md`, `CHANGELOG.md`.

## Testing

Unit tests for each counting rule, the threshold at 4 and 5 results, the 20-point edge, every tenth job, the 30-result window, caps and trouble, each credit wording, and the wait doubling, stopping at 4 hours and resetting. Gateway tests with scripted agents: a named agent, a rule and a default each beat the record; `auto` follows the conductor's `pick` early, keeps it off an agent that has enough results while others do not, then follows the lead and ignores `pick`; the reason and card lines appear; records survive a restart; an agent named in the person's words wins in `auto`; five workers started at once are spread; an agent with 10 starts and no results stops holding others back; a handover follows the record.

## Risks

- **The conductor may mislabel the kind.** The reason names the kind, so a wrong one is visible.
- **Agents get different work,** and harder jobs may go to a better agent and lower its share. The 20-point margin and the tenth job soften this; they do not remove it.
- **It takes a while.** Two agents need at least 10 counted jobs of one kind between them before the record decides anything.

- **The conductor may put its own choice in `profile`.** Tacet cannot always tell, because the person may have named the agent several messages earlier. The instructions are the only guard.
- **An agent added later learns slowly,** because it gets only the tenth jobs once two others have enough results. Naming it for a few jobs speeds this up.

## Found in review

1. In `auto` mode an agent the person named, and the conductor forgot to pass on, would have lost to `pick` or the record.
2. An agent whose work is never checked would have blocked learning for ever.
3. Several workers started at once would all have gone to one agent, because none had a result yet.
4. A review with no clear verdict would have counted against the worker.
5. A handover would have ignored the record.
6. Two profiles of one agent would have shared a record.

## Left to the builder

Names of fields and functions, and how the option lines are laid out.
