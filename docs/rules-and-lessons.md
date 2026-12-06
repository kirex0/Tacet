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

A rule can also have a `title`, a short name of up to 80 characters, and a `doc`: a file in the project, as a relative path, read as the rule's full text.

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

## How a rule reaches a worker

Each instruction rule that fits a worker is in its brief, under "Standing rules from the human". What the brief says depends on the rule:

| Rule | What the brief says |
| --- | --- |
| No `doc` and no `paths` | The rule's text, as it is |
| `paths`, no `doc`, and at most 300 characters | The text with its condition: "For files matching \`gui/**\`: Use Tailwind classes, never inline styles" |
| `paths`, and a `doc` or a longer text | "Before changing files matching \`gui/**\`, read the rule 'UI style' with rule_read." |
| A `doc` and no `paths` | "Read the rule 'UI style' with rule_read before you start." |

A rule with `paths` reaches every worker its other fields fit, whatever it was tagged, because which files a worker will change is not known when it starts. A rule with a `doc` is named, not written out: the worker reads it, with its file, with `rule_read`. The file is read as it was at the commit the worker's branch started from.

Some agents load certain project files by themselves when a session starts, such as steering or memory files. When a rule's `doc` matches one of the agent profile's [`loads`](agents-and-models.md#agent-profiles) globs, and the file is in the worker's folder, the brief says the agent normally loads that file by itself, and to read the rule with `rule_read` only if it does not have it.

### Reviewers

A reviewer is given the instruction rules that fit the work it reviews: rules for the `reviewer` role, or with no `roles`, whose `tags`, `phases`, `agents` and `commands` fit the worker under review and the reviewer's own agent, and whose `paths` match the files that worker changed. They are under "The human's standing rules. A change that breaks one is a finding; name the rule." A rule with no `doc` is written out in full, with its `paths` as a condition. A rule with a `doc` is named, and the reviewer reads it with `rule_read` before it judges the work. The file is read as it stood before the work, so work that rewrites a rule's file is judged against the old one. When the work changes a rule's file, the brief says so and asks the reviewer to say so in its findings. If the worker's changed files cannot be known, the rules that wait on them are given too. A reviewer is never sent back for a rule it did not read.

### Sent back once for a rule it did not read

When a worker reports done, Tacet looks at the files it changed on its branch. If they match the `paths` of a rule its brief pointed it at, and it never read that rule with `rule_read`, Tacet sends it back once, with the rule's text and its file, and asks it to bring its changes into line and report again. This happens after the project's checks, and only when the checks did not send it back on that report. A second report is delivered whatever it changed. A rule written out in the brief, or one whose file the agent loads by itself, never sends a worker back. A worker that has no branch of its own, such as one working in the main checkout, is not sent back, because Tacet cannot tell what it changed. A worker that takes over through a handover can be sent back once of its own.

When a worker changes a rule's file, its report to the conductor says so: "This worker changed \`docs/ui-style.md\`, the file behind the rule 'UI style'. The change applies to later workers once it is merged."

### The conductor

A rule for the conductor is an instruction rule whose `roles` include `conductor`. Its `tags`, `phases`, `agents` and `paths` are not looked at. Routing rules and lessons are never the conductor's. A rule with the roles `worker` and `conductor` is both.

A rule with no `commands` is a standing rule for the conductor:

- Its first turn carries them after its brief, under "Standing rules from the human for you. Follow them:".
- When a rule is added, changed or removed while the conductor has a conversation open, it is told on a "[tacet]" line: "A standing rule for you was added: Reviews", then the rule; "was changed", then the rule; or "was removed". A change that makes a rule the conductor's counts as added, and one that stops it being the conductor's counts as removed. With no conversation open, nothing is sent: the next first turn carries the rules.
- After a rollover, a restart that lost the conversation, or a new conversation, the snapshot it is given starts with them. The snapshot never drops or cuts them to fit its limit; the rest is trimmed around them.

A rule with `commands` is the conductor's rule for those workflows. It reaches the conductor when the workflow is run:

- When your message starts with the command, such as `/ai-sdlc add rate limiting`, the note Tacet adds to it ends with "The human's rules for /ai-sdlc:" and the rules. This happens even before Tacet knows the agent's list of workflows.
- When the conductor starts a worker on the command, whether it named the command or the profile's `entry` supplied it, `worker_start` returns the rules as `rules_for_this_workflow`.
- A snapshot holds the rules for every command an open worker was started on.

Each rule is given in full: its title (or id), its text and, when it has a `doc`, the file from the project folder, cut at 20,000 characters with a note saying so. A file that cannot be read is named as such. A command rule sends no "[tacet]" line when it changes.

## Managing rules

Ask the conductor ("what rules are active?", "drop the Angular rule"), or use the Rules screen of the web GUI, which lists rules and lessons and can add, edit and remove them. An edited rule keeps its place in the list. Rules are stored in `.tacet/rules.json`, which is meant to be committed so a team shares them.

A hosted gateway can add company rules from its server settings file. They are shown as the company's on the Rules screen, cannot be removed there, and are never written to `.tacet/rules.json`. See [Company standards](hosted-mode.md#company-standards).

## Lessons

Workers find things out about a project that are written down nowhere: the tests need a build first, the API client is generated and must not be edited by hand. Normally the next worker finds it out all over again.

A worker can record such a fact as a lesson. You get a card for each one, and can keep it, drop it, or keep it in your own words. Kept lessons are given to every later worker, as notes rather than orders. They are stored with your standing rules in `.tacet/rules.json`, so a team can commit and share them, and they are listed and removed on the Rules screen. One worker can propose at most three.

You can also tell the conductor directly: "remember that the integration tests need Docker running".
