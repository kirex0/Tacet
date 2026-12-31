# Agents and models

Which coding agents Tacet can drive, how it chooses one for a piece of work, and how a model is chosen.

## Agents

Tacet drives agents through the [Agent Client Protocol](https://agentclientprotocol.com), so any ACP agent can be the conductor or a worker. Profiles are built in for these:

| Profile | Started with | State |
| --- | --- | --- |
| `kiro` | `kiro-cli acp` | Works. Used for all end-to-end testing. |
| `claude-code` | bundled `claude-agent-acp` adapter | Works. Has done real tasks as a worker on Windows. |
| `codex` | `codex-acp` (`npm i -g @agentclientprotocol/codex-acp`) | Ran as a worker. As the conductor it sends no title with its permission requests for its MCP calls, which Tacet used to refuse; that is fixed. One run with a real Codex conductor started a worker, took its report and merged it; nothing longer has been tried. |
| `opencode` | `opencode acp` | Untested |
| `goose` | `goose acp` | Untested |
| `antigravity` | `agy acp` | Ran as the conductor and as workers in short runs on Windows. |

`tacet doctor` reports the agents it finds and flags missing agents configured for the project. Run `tacet doctor <agent>` for an individual agent's status and install hint. `conductor` in the config file, or `--conductor`, names the profile the conductor runs on (default `kiro`); `worker` names the one workers use (default: the same as the conductor).

## Agent profiles

Add an agent of your own, or replace a built-in profile of the same name, under `profiles` in `.tacet/config.json`:

```json
{
  "profiles": [
    { "name": "my-agent", "agent": "my-agent", "command": "my-agent", "args": ["acp"], "tags": ["backend"], "description": "In-house agent", "maxWorkers": 2 }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `name` | What you call the profile in `conductor`, `worker`, rules and chat |
| `agent` | Which agent it is. Several profiles can share one agent. |
| `command`, `args` | How the agent is started. It must speak ACP over stdio. |
| `tags` | The kinds of work it suits, such as `backend` or `review`. Used by `auto` mode and by rules with a `tag:` scope. |
| `loads` | Globs, relative to the project, of files this agent loads by itself when a session starts; see [Files an agent loads by itself](#files-an-agent-loads-by-itself) |
| `description` | One line on what the agent is. The conductor reads it when choosing. |
| `maxWorkers` | How many workers this agent may have open at once |
| `entry` | A workflow command every worker of this profile starts on; see [Running your own workflows](automation.md#running-your-own-workflows) |
| `sessionMode` | The agent's own session mode Tacet selects when a session opens; see [Session modes](#session-modes) |

## Several agents

`"worker": "auto"` (or `--worker auto`) is for projects with more than one agent set up. Instead of raising a card, Tacet picks an agent for each task by [how well each has done that kind of work](#choosing-by-track-record), among those whose `tags` share a tag with the work if there are any. The conductor can still name an agent when you do ("have codex do it"). When it forgets to, and your message names exactly one usable agent (by profile or agent name, as a whole word), Tacet starts the worker on that agent without asking; a message that names two, or none, leaves the choice to Tacet. An agent the conductor has already passed on for one job in your message is not taken to be meant for the others, one at its worker limit is passed over, and one that has just run out of usage has to be asked for ("use codex"), not only mentioned. `"ask"` raises a card instead of choosing, and a profile name always uses that agent.

A profile's `description` is one line on what the agent is; the conductor reads it in `worker_list`. `maxWorkers` limits how many workers that agent has open at once. Work that was sent to a full agent by name or by a rule fails with that said; otherwise, in `auto` mode, it goes to another agent.

### Choosing by track record

The conductor marks each piece of work with a kind: `frontend`, `backend`, `tests`, `docs`, `bugfix` or `refactor`. Tacet counts how each agent's work of that kind turned out, and in `auto` mode uses it:

1. **Until two agents have five results of the kind, the conductor chooses,** and gives a short reason. An agent that already has five is not open to it while another has fewer, so that there is something to compare. If the conductor does not choose, the agent with the fewest open workers gets the work, then the one with the fewest results.
2. **After that the record decides.** The agent with the largest share of clean results gets the work. Others within 20 percentage points of it are treated as equally good and share it.
3. **Every tenth job of the kind goes to an agent outside that group,** so one that has improved can show it.

The chat says why each time: `Started "Login form" on codex. Frontend work: 9 of 11 clean, against 6 of 10 for claude-code.` With `"worker": "ask"`, the card shows the same counts under each agent and marks the best one when there is a clear one.

When an agent with a better record could not be used, the sentence says so: `codex has a better record, 9 of 11, but is out of usage.`

A result is **clean** when the checks passed the first time, nothing was sent back and any review approved the work in its first round. A crash counts as not clean. These are not counted: work nothing checked or reviewed, a review with no clear verdict, a worker that ended because of a login problem or a usage limit, and work handed from one agent to another. Only an agent's latest 30 results of a kind are used. Results belong to a profile, so two profiles of one agent have separate records.

An agent you name, a routing rule, your answer on the agent card for that task, and a default agent all come before the record. So does a model or a workflow that only one agent offers. The record never chooses a model. Work with no kind goes to the agent the conductor picks, or to the one with the fewest open workers.

A named model or workflow picks its agent when nothing firmer does. If you ask for a model only one of your agents offers, or a workflow only one of them defines, the worker starts on that agent. A name you give in the request or in a routing rule is never overridden. The `/` menu lists the workflows of every agent, and says which agents offer each.

## Files an agent loads by itself

Some agents read certain project files at the start of every session without being asked, such as steering or memory files. A profile's `loads` lists them as globs relative to the project:

```json
{ "name": "my-agent", "agent": "my-agent", "command": "my-agent", "args": ["acp"], "loads": [".my-agent/context/**"] }
```

When a standing rule's `doc` matches one of these globs and the file is in the worker's folder, the worker's brief does not ask it to read the rule first. It says the agent normally loads that file by itself, and to read the rule with `rule_read` only if it does not have it. Such a rule never sends a worker back for not reading it; see [Rules and lessons](rules-and-lessons.md#sent-back-once-for-a-rule-it-did-not-read). Without `loads`, no file is treated as loaded.

Tacet ships no built-in `loads` list. A list is added for an agent only once its own documentation says which project files it loads unasked, and one real session has quoted a marker file committed at such a path when asked about nothing else. You can set `loads` on a profile yourself.

Not confirmed:

| Agent | What remains to be checked |
| --- | --- |
| `kiro` | Its documentation on which project files it loads unasked, and one real session quoting a marker file at such a path |
| `claude-code` | Its documentation on which project files it loads unasked, and one real session quoting a marker file at such a path |
| `codex` | Its documentation on which project files it loads unasked, and one real session quoting a marker file at such a path |

## Session modes

Tacet's `trust` setting only governs an agent that asks Tacet before it acts. Some agents open in a mode of their own that decides for itself and never asks: a new Claude Code session starts in its `auto` mode, and a new Codex session in `agent`. In those modes nothing reaches Tacet, so `ask` would not ask and the blocklist would not be checked. So Tacet selects a mode of the agent's when it opens a session, for the conductor and for workers:

| Agent | Tacet selects | Why |
| --- | --- | --- |
| Claude Code | `default` ("Manual: always ask before making changes") for every trust mode | Every change is asked for, and Tacet answers by its trust mode |
| Codex | `read-only` under `ask`, `workspace-write` under `standard` and `trust` | The same, with Codex's own sandbox as a second limit |
| Kiro and the rest | nothing | Kiro's modes are personas, not permission modes, and it already asks |

The conductor treats `ask` as `standard`, so it can call its own tools. A mode the agent does not offer is noted in the worker's log and the agent's own mode stays; the session still starts. Tacet's own throwaway sessions, which only read an agent's models and workflows, select nothing.

To change or remove it, replace the built-in profile with one of the same name. A replacement is a whole profile, so give its `command` and `args` too (Codex's is `codex-acp` and no args). `sessionMode` is either one mode for every trust mode, or a mode per trust mode (`ask`, `standard`, `trust`), where a trust mode left out leaves the agent's mode alone:

```json
{
  "profiles": [
    { "name": "codex", "agent": "codex", "command": "codex-acp", "sessionMode": { "ask": "read-only", "standard": "agent", "trust": "agent-full-access" } }
  ]
}
```

Leave `sessionMode` out of a replacement to leave the agent's own mode alone. Use only modes the agent lists when it opens a session.

## Handing work to another agent

An agent can stop being usable in the middle of a run: its login expires, it reaches a usage limit, or it crashes. Tacet notes this, in memory, from the error the worker failed with. A login problem lasts until a worker on that agent finishes a turn again, a crash for 5 minutes. A usage limit, which includes being out of credit, lasts 15 minutes the first time and twice as long each time it is still there afterwards, up to 4 hours; a finished turn starts that again. Meanwhile `auto` mode and the model and workflow fallbacks skip that agent, unless every agent is in the same trouble, in which case Tacet tries anyway. An agent you name, a routing rule or your default is still used, so after topping up you can say "use codex" and not wait. `worker_list` and the state snapshot show the problem as `trouble` on the agent.

The conductor is told when a worker fails this way, and which other agents could take over. Its `worker_handoff(worker_id, profile?, note?)` starts a new worker on the same task, with the same brief, tags, phase, tools and workflow command. When the first worker's worktree is still there, the new worker works in it, on the same branch, and is told to look at `git status` and `git log` and finish, not start over. A worktree that held nothing was removed, so the new worker gets a fresh one. Only a worker that has failed or been stopped can be handed over; stop an open one first. The model is carried over only when the new worker is on the same agent. Without a `profile`, Tacet picks another agent, by its record in `auto` mode; name the same one to retry after you log in again.

In `auto` mode the conductor hands the work over at once and tells you where it went. Otherwise it asks you on a card. You can also ask: "move that to Codex".

The two workers share one worktree and branch, so Tacet treats them as one piece of work: they are never reported as overlapping, merging one marks both merged, and the worktree is kept until nobody who uses it is left and it holds nothing.

## Models

Tacet asks each agent what it offers and shows exactly that; it keeps no model list of its own. An agent gives each model an id, which is what selects it, and usually a name. The two can look unrelated: Claude Code selects its newest models by bare aliases, so the id `opus` is the model it names "Opus 5.5", while an older one keeps a full id such as `claude-opus-4-8` ("Opus 4.8"). Tacet shows the agent's name wherever it shows a model, so you can see which model an id really is, and which one the agent's own default is today.

You do not need the exact id. Name a model the way you would say it and Tacet finds it, in this order:

1. A name in `modelAliases`.
2. An exact id: `sonnet`.
3. The agent's own name for it: `Sonnet 5.5`, `opus 4.8`, `claude sonnet 5`. A version picks that version.
4. A word that is a whole part of an id, taking the first in the agent's own order: `deepseek` gives `deepseek-3.2`; `son` matches nothing.
5. A full id saved earlier whose model the agent now lists under a short name, when the version agrees.

If nothing matches, the request fails and Tacet lists what the agent offers, with its names.

Say it in chat: "write the doc with fable, then review it with sonnet". The conductor starts one worker on one model, then a review on the other. Ask "which models are available?" to see what the agent offers. A worker's model is fixed when it starts.

**Your agent's own configuration is the base, and Tacet only goes over it where you said so.** A worker runs on whatever your agent and your workflows are already set up to use, exactly as when you use the agent directly. Tacet selects a model for a worker in three cases only, first that applies wins:

1. You named one for that piece of work in chat.
2. A routing rule you confirmed names one for work of that kind ("implementation work uses fable").
3. It is a reviewer and `review.model` is set.

There is no blanket model for all workers. If you want one, set it in the agent itself, or write a routing rule with scope `all`, which is then visible on the Rules screen. The conductor uses `conductorModel`.

A model Tacet does select is the session's model. Tested on Claude Code: a skill or subagent that pins its own model keeps it whatever the session runs on, and only parts that inherit the session's model follow it. Kiro and any other agent that reports its models over ACP work the same way: Tacet reads the list the agent sends, whether flat or grouped by provider, with the new session or a moment after it, and selects a model by the agent's own id.

While Tacet runs, `PUT /v1/models` with `{ "conductorModel": "sonnet" }` changes the conductor's model (`null` goes back to the agent's default) and writes the change to `.tacet/config.json`. `GET /v1/models` shows the current settings and what each agent offers. A new conductor model applies after its current turn and the conversation is kept.

In the web GUI, the conductor's model is chosen with the select under the message box on the Conversation screen, listing what its agent offers. In the terminal UI, use `/model`.
