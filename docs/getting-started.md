# Getting started

From nothing to a first worker: install Tacet, point it at a project, and give the conductor something to do.

## Requirements

- Node.js 22.13 or later
- git
- At least one supported coding agent, installed and logged in (see [Agents](agents-and-models.md#agents))
- Optional: the GitHub CLI, `gh`, signed in, if you want Tacet to open and follow [pull requests](workers.md#pull-requests)

Tacet has been run end to end with Kiro CLI and Claude Code on Windows, and Codex and Antigravity have done shorter runs there. macOS, Linux and the other agents are untested.

## Install

Tacet is not on npm yet, so it is installed from a clone. Build the package and install it:

```bash
git clone https://github.com/kirex0/Tacet.git
cd Tacet
npm install
npm pack
npm install -g ./tacet-0.0.1.tgz
```

That puts the `tacet` command on your PATH. The installed copy is self-contained: you can delete the clone afterwards.

To work on Tacet itself, link the clone instead of installing it. A linked clone runs the TypeScript source directly, so changes take effect without a build:

```bash
npm run build:gui
npm link
```

To upgrade an installed copy, pull the clone, run `npm pack` again and install the new `.tgz`. To remove it, run `npm uninstall -g tacet`; a project's own state is in its `.tacet/` folder, and your themes and approvals are in `~/.tacet/`.

## First run

In the project you want to work on:

```bash
tacet doctor     # checks each agent starts and can open a session; sends no prompts
tacet init       # writes .tacet/config.json; asks which agent to use if several are ready
tacet            # opens the terminal UI
```

The project should be a git repository with at least one commit. Without one, workers share your working folder instead of getting their own worktrees, and Tacet says so.

## Your first task

In the terminal UI, type a message and press Enter. Ask for work the way you would ask a colleague:

```
Start on PROJ-142 and look into BUG-77
```

The conductor starts a worker for each piece of work, each in its own git worktree and branch, and tells you it has. Then:

- **Workers appear in the Workers pane** with a state word: `starting`, `running`, `waiting`, `idle`, `done`, `failed` or `stopped`.
- **A question arrives as a card** above the prompt. Press the number of an option on an empty line, or type `/a <answer>` to answer in your own words.
- **A report arrives in the chat** when a worker finishes, after Tacet has run your project's [checks](workers.md#checks-verifying-done) on its branch.
- **`/ui` opens the web GUI** in your browser, signed in. It shows the same state, with a [dashboard](dashboard.md), a files viewer, and screens for rules, schedules and settings.
- **Ctrl+C quits.** Workers are suspended, not lost: the next `tacet` picks them up.

Type `/` to list every command. To leave Tacet running after you close the terminal, use `tacet start` and `tacet open` instead; see [Commands](cli.md).

## Where to go next

| To | Read |
| --- | --- |
| Choose agents and models | [Agents and models](agents-and-models.md) |
| Decide how much Tacet may do without asking | [Trust modes](configuration.md#trust-modes) |
| Make an instruction stick for every worker | [Rules and lessons](rules-and-lessons.md) |
| Understand checks, reviews and pull requests | [Workers](workers.md) |
| Give workers Figma, a database or another tool | [MCP servers](mcp-servers.md) |
| Fix something that is not working | [Troubleshooting](troubleshooting.md) |
