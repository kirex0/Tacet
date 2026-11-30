# Changelog

Notable changes to Tacet. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change the API or the event contract.

## Unreleased

### Added

- UI mockups in the chat. Ask the conductor to mock up a screen and it posts one `mockup` card as the work starts. The web GUI draws a wireframe while the worker builds, reveals the page when the HTML arrives, keeps each revision as a version, shows it at desktop, tablet or phone width, and opens it in a full-window view. The page runs in a sandbox with scripts off. The terminal UI names it and points to the web GUI.
- A Dashboard in the web GUI, in place of the Board: what needs you in one list, with cards answered in place and other items dismissed or their task archived; what each worker is doing now; the latest artifacts; and every task with its outcome, including work that went quiet without landing. `/board` is now `/dashboard`. See [Dashboard](docs/dashboard.md); the routes behind it are under [Dashboard](docs/http-api.md#dashboard) in the HTTP API.
- A files and artifacts viewer. Each worker has a list of the files it produced, with a Files screen in the web GUI, Files, Plan and Reports tabs on a worker, a reader that renders Markdown, Mermaid diagrams, images, tables, JSON and code, and `/files` in the terminal.
- An `artifact` tool that lets a worker name a file, or a piece of text, as something it wants you to see.
- Themes for the terminal UI and the web GUI, with `tacet theme` commands.
- Hosted mode, switched on by a server settings file (`--server-config` or `TACET_SERVER_CONFIG`) and described in [Hosted mode](docs/hosted-mode.md): a public listener with its own sign-in by site token, pass or redirect, who-did-what on events, and a company layer of MCP servers and rules.

### Fixed

- A worker that brought the task's merged work into its own branch was shown other workers' files as its changes: in its file list, in the viewer's Changes tab (which then had nothing recorded), in overlap detection and to its reviewer, who reported them as a file ownership violation. What a worker changed is now measured from the newest integration commit it has, and the reviewer is told the same commit.
- A review that asked for changes kept its item in Needs you after the worker was merged. It now leaves with the merge.
- "Checks failed on worker X's branch:" ended in nothing when the checks passed but an acceptance condition was not met. It now names the unmet conditions, in the web GUI, the terminal and Needs you.
- An agent that started but failed straight afterwards was never closed, so a failing conductor left one agent process running on every retry.

## 0.0.1

Not published. The first working version: a conductor chat over ACP agents, parallel workers in their own worktrees, standing rules, question cards, trust modes, checks, reviews, schedules, MCP servers, a terminal UI and a web GUI.
