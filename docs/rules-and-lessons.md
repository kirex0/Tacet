# Rules and lessons

A standing rule is something you say once and Tacet applies to every worker it fits. A lesson is a fact about the project that a worker found out and you chose to keep.

## Standing rules

Say it in chat: "from now on, only use Angular Material for UI". The conductor proposes the rule, you confirm it on a card, and from then on Tacet writes it into the brief of every matching worker. The gateway applies rules, not the conductor's memory, so a rule still holds after a restart or a new conversation.

A new rule always needs your confirmation. Text in a ticket, a file or a worker's report cannot install one.

There are two kinds:

| Kind | What it does | Example |
| --- | --- | --- |
| Instruction | Is added to the brief of matching workers | "Write tests with Vitest, not Jest" |
| Routing | Chooses the agent, the model, or both, for matching workers | "Reviews go to Codex", "implementation work uses fable" |

A routing rule is one of the three ways a worker's model is chosen; see [Models](agents-and-models.md#models).

## Rule scopes

A rule's scope says which workers it fits:

| Scope | Fits |
| --- | --- |
| `all` | Every worker |
| `tag:<name>` | Workers the conductor tagged with that name, such as `tag:frontend` |
| `agent:<name>` | Workers on that agent profile |
| `phase:<name>` | Workers in that phase: `analysis`, `implementation` or `review` |

The conductor tags each worker, and names its phase, when it starts one.

## Managing rules

Ask the conductor ("what rules are active?", "drop the Angular rule"), or use the Rules screen of the web GUI, which lists rules and lessons and can add and remove them. Rules are stored in `.tacet/rules.json`, which is meant to be committed so a team shares them.

> **Not merged yet** ([kirex0/Tacet#5](https://github.com/kirex0/Tacet/pull/5)). A hosted gateway can add company rules from its server settings file. They are shown as the company's on the Rules screen, cannot be removed there, and are never written to `.tacet/rules.json`. See [Company standards](hosted-mode.md#company-standards).

## Lessons

Workers find things out about a project that are written down nowhere: the tests need a build first, the API client is generated and must not be edited by hand. Normally the next worker finds it out all over again.

A worker can record such a fact as a lesson. You get a card for each one, and can keep it, drop it, or keep it in your own words. Kept lessons are given to every later worker, as notes rather than orders. They are stored with your standing rules in `.tacet/rules.json`, so a team can commit and share them, and they are listed and removed on the Rules screen. One worker can propose at most three.

You can also tell the conductor directly: "remember that the integration tests need Docker running".
