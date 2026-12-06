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

## When a rule applies

A rule says when it applies with `when`. Each field is a list, and is optional. A rule applies when every field it gives fits, and any one entry of a field is enough. A rule with no `when` applies to every worker and reviewer.

| Field | Fits |
| --- | --- |
| `roles` | Who the rule is for: `worker`, `reviewer` or `conductor`. Without it, a rule is for workers and reviewers. |
| `tags` | Work the conductor tagged with one of these names, such as `frontend` |
| `phases` | Work in one of these phases: `analysis`, `implementation` or `review` |
| `agents` | Work on one of these agents, such as `kiro` |
| `paths` | Work that changes a file matching one of these globs, such as `gui/**`. |
| `commands` | Work started under one of these workflow commands, such as `ai-sdlc` |

A rule can also have a `title`, a short name of up to 80 characters, and a `doc`, the file it comes from or is explained in.

What you can say, and how it is stored:

| You say | Stored as |
| --- | --- |
| "Use Tailwind classes, never inline styles" | `text`, `when: { paths: ["gui/**"] }` |
| "UI follows our style guide" | `title: "UI style"`, `doc: "docs/ui-style.md"`, `when: { paths: ["gui/**", "**/*.css"] }` |
| "Frontend implementation work goes to Codex" | routing, `when: { tags: ["frontend"], phases: ["implementation"] }` |
| "Always have changes reviewed before merging" | `when: { roles: ["conductor"] }` |
| "Flag any new dependency" | `when: { roles: ["reviewer"] }` |
| "Work run under /ai-sdlc writes its plan to docs/plans" | `when: { commands: ["ai-sdlc"] }` |
| "After /ai-sdlc finishes, offer a pull request" | `when: { roles: ["conductor"], commands: ["ai-sdlc"] }` |

The conductor tags each worker, and names its phase, when it starts one. The card you confirm says where the rule applies, in a line such as "Applies to: reviewer; tags frontend, ui; files gui/\*\*".

A routing rule applies to the work it routes whatever its `roles` say, since a worker's agent is chosen before anything else about it is settled. A routing rule with `commands` fits only a command the request names. A command that only the chosen agent's own `entry` supplies cannot route, because the agent is not chosen yet.

The older scope strings still work, in chat, the API and the settings file: `all`, `tag:<name>`, `agent:<name>` and `phase:<name>` mean the same as a `when` with that one field. Give `when` and the scope is ignored.

## Managing rules

Ask the conductor ("what rules are active?", "drop the Angular rule"), or use the Rules screen of the web GUI, which lists rules and lessons and can add, edit and remove them. An edited rule keeps its place in the list. Rules are stored in `.tacet/rules.json`, which is meant to be committed so a team shares them.

A hosted gateway can add company rules from its server settings file. They are shown as the company's on the Rules screen, cannot be removed there, and are never written to `.tacet/rules.json`. See [Company standards](hosted-mode.md#company-standards).

## Lessons

Workers find things out about a project that are written down nowhere: the tests need a build first, the API client is generated and must not be edited by hand. Normally the next worker finds it out all over again.

A worker can record such a fact as a lesson. You get a card for each one, and can keep it, drop it, or keep it in your own words. Kept lessons are given to every later worker, as notes rather than orders. They are stored with your standing rules in `.tacet/rules.json`, so a team can commit and share them, and they are listed and removed on the Rules screen. One worker can propose at most three.

You can also tell the conductor directly: "remember that the integration tests need Docker running".
