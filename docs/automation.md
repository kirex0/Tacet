# Workflows, schedules and notifications

Three ways to have Tacet do more without you at the keyboard: start workers on the workflows you already have, run prompts on a timer, and be told when a card is waiting.

## Running your own workflows

Tell the conductor which workflow to use, for example "run /review on the payments change". It starts a worker on that command, with your request as its arguments. Ask "which workflows are available?" to see what your agent offers.

You can also start a message with one of your workflows, for example `/review the payments change`. Tacet hands the message to the conductor with a note that you typed that command yourself, so it starts a worker on it. This only applies to commands your agent actually offers; any other message starting with `/` is sent as plain text. `GET /v1/commands` returns `{ "workflows": [{ "name", "description" }], "agent": "claude-code" }` for the default worker agent (names without the slash; an agent that cannot be asked gives an empty list). The first call can take a few seconds; after that the answer is cached for five minutes.

- A question the workflow asks through the agent's own prompt (Claude Code's question prompt, for example) becomes a card. The worker waits for your answer.
- A workflow that stops without finishing is shown as waiting. Its last message is on a card: type a reply to continue, or mark it as finished.
- These questions never go to the conductor. A workflow's questions are yours to answer.

To start every worker of a profile on a workflow, give the profile an `entry`:

```json
{ "name": "sdlc", "agent": "claude-code", "command": "node", "args": ["..."], "entry": "/ai-sdlc" }
```

## Notifications

When a card has waited a minute with no answer, you are probably not at your desk. Tacet can post a message to a webhook so you find out: a Slack or Discord incoming webhook, an [ntfy](https://ntfy.sh) topic for a phone notification, or any address that takes JSON.

```json
{ "notify": { "url": "https://ntfy.sh/your-topic", "afterSeconds": 60 } }
```

A webhook address is usually a secret, and the config file may be committed. You can leave `url` out and set the `TACET_NOTIFY_URL` environment variable instead.

The message carries the project name and the card's title. Set `"includeBody": true` to include the card's text too; it is off by default because a card can quote code or a command. Nothing is sent if you answer within the delay.

Notifications only tell you. To answer, you go back to Tacet: the gateway listens on this machine only, so cards cannot be answered from a phone yet.

## Schedules

Ask the conductor to do something regularly and it sets up a schedule: "every weekday at 9, check the open pull requests and tell me what needs me", "every two hours, run the dependency audit and fix what is safe to fix". You confirm each schedule on a card.

A schedule is a prompt sent to the conductor on a timer, either every so often (`30m`, `2h`, `1d`; five minutes at least) or at a time of day, optionally on certain days. When it comes due the conductor does the work as if you had just asked. Anything that publishes, spends or deletes still comes to you on a card.

Every time a schedule fires, Tacet keeps a record of the run: what the conductor was sent, what it said, which workers it started and what they reported, and whether the run is still going, waiting on one of your cards, done or failed. Workers started for a scheduled prompt, and the conductor's replies to their reports, are counted as part of the same run. The last 30 runs of each schedule are kept, and removing a schedule removes its runs. You can ask the conductor what a schedule did ("what did the morning check find?") and it answers from the record.

You can run a schedule now, whether or not it is due, pause it, and resume it. A paused schedule does not fire on its timer; resuming it does not make up the runs it missed. The same controls, and the run history, are available over the HTTP API:

| Route | What it does |
| --- | --- |
| `GET /v1/schedules` | Every schedule, with when it runs, when it is next due, whether it is paused and how its last run went |
| `GET /v1/schedules/<name>/runs` | A schedule's runs, newest first |
| `POST /v1/schedules/<name>/run` | Run it now |
| `POST /v1/schedules/<name>/pause`, `.../resume` | Pause or resume it |
| `DELETE /v1/schedules/<name>` | Remove it and its runs |

Names are URL-encoded. There is no route to create a schedule: the conductor proposes one in chat and you confirm it on a card.

The web GUI's Schedules screen shows each schedule with its next run and last result, buttons to run, pause and remove it, and its run history; a worker in a run opens like any other. The navigation count is the runs that finished since you last opened the screen. In the terminal UI, use `/schedules`.

A scheduled run works in your project folder, on the branch you have checked out, so it sees only what is in that branch. Work a task has finished but that is still on `tacet/<task>` is not there: a "run the tests" schedule runs your branch's tests, not the task's. Land the task first (see [Landing a task in your branch](workers.md#landing-a-task-in-your-branch)). The card that asks you to confirm a schedule says this too.

Schedules run only while Tacet is running, so they go with `tacet start`. A time of day that passes while Tacet is stopped runs once when it next starts that day. Schedules are stored in `.tacet/schedules.json`; their run records are kept with Tacet's other state.
