# Changelog

Notable changes to Tacet. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change the API or the event contract.

## Unreleased

### Added

- A files and artifacts viewer. Each worker has a list of the files it produced, with a Files screen in the web GUI, Files, Plan and Reports tabs on a worker, a reader that renders Markdown, Mermaid diagrams, images, tables, JSON and code, and `/files` in the terminal.
- An `artifact` tool that lets a worker name a file, or a piece of text, as something it wants you to see.
- Themes for the terminal UI and the web GUI, with `tacet theme` commands.
- Hosted mode, switched on by a server settings file (`--server-config` or `TACET_SERVER_CONFIG`) and described in [Hosted mode](docs/hosted-mode.md): a public listener with its own sign-in by site token, pass or redirect, who-did-what on events, and a company layer of MCP servers and rules.

### Fixed

- An agent that started but failed straight afterwards was never closed, so a failing conductor left one agent process running on every retry.

## 0.0.1

Not published. The first working version: a conductor chat over ACP agents, parallel workers in their own worktrees, standing rules, question cards, trust modes, checks, reviews, schedules, MCP servers, a terminal UI and a web GUI.
