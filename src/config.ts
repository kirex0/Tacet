import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentProfile } from "./core/types.js";

// This file is src/config.ts in a checkout and dist/config.js in an installed package: one level below the root either way.
const inPackage = (relative: string) => fileURLToPath(new URL(relative, new URL("..", import.meta.url)));

/** True when running the compiled package, false when running the TypeScript source through tsx. */
export const compiled = !import.meta.url.endsWith(".ts");

export const version: string = (JSON.parse(readFileSync(inPackage("package.json"), "utf8")) as { version: string }).version;

/**
 * Absolute URL of the tsx loader. Agent and MCP processes start in a worker's own directory,
 * where a bare `--import tsx` would not resolve. Only present in a checkout.
 */
const tsxLoader = compiled ? undefined : import.meta.resolve("tsx");

/** Where `npm run build:gui` puts the web GUI. */
export const guiDir = inPackage("dist/gui");

/**
 * Command line that runs one of this package's entry points from any directory.
 * Named by its source path; the installed package runs the compiled file that came from it.
 */
export const nodeScript = (relative: string): { command: string; args: string[] } =>
  compiled
    ? { command: process.execPath, args: [inPackage(relative.replace(/^src\//, "dist/").replace(/\.tsx?$/, ".js"))] }
    : { command: process.execPath, args: ["--import", tsxLoader!, inPackage(relative)] };

/** The Claude Code adapter's entry point, wherever npm put the package. */
function claudeAdapter(): string {
  try {
    const manifest = createRequire(import.meta.url).resolve("@agentclientprotocol/claude-agent-acp/package.json");
    return join(dirname(manifest), "dist", "index.js");
  } catch {
    return inPackage("node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");
  }
}

/** A scripted agent for tests and demos. It is part of a checkout, not of the installed package. */
const mockProfile: AgentProfile[] = compiled ? [] : [{ name: "mock", agent: "mock", ...nodeScript("test/fixtures/mock-agent.ts"), tags: ["test"] }];

/** Built-in profiles. A project's config file can replace these and add its own. */
export const defaultProfiles: AgentProfile[] = [
  ...mockProfile,
  {
    name: "claude-code",
    agent: "claude-code",
    description: "Anthropic's Claude Code; runs Claude models",
    command: process.execPath,
    args: [claudeAdapter()],
    tags: ["backend", "frontend", "review"],
    installHint: "Log in to Claude Code (run: claude), or set ANTHROPIC_API_KEY",
    // Its own "auto" mode decides permissions itself and never asks, so Tacet could not govern it.
    sessionMode: "default",
  },
  {
    name: "kiro",
    agent: "kiro",
    description: "Kiro CLI",
    command: "kiro-cli",
    args: ["acp"],
    tags: ["backend", "frontend"],
    installHint: "Install Kiro CLI from https://kiro.dev, then run: kiro-cli login",
  },
  {
    name: "codex",
    agent: "codex",
    description: "OpenAI's Codex; runs OpenAI models",
    command: "codex-acp",
    tags: ["backend", "frontend", "image-gen"],
    installHint: "npm install -g @agentclientprotocol/codex-acp, then sign in to Codex",
    // Its default "agent" mode reviews approvals itself; these let its approval requests through to Tacet.
    sessionMode: { ask: "read-only", standard: "workspace-write", trust: "workspace-write" },
  },
  {
    name: "opencode",
    agent: "opencode",
    description: "OpenCode",
    command: "opencode",
    args: ["acp"],
    tags: ["backend", "frontend"],
    installHint: "Install OpenCode from https://opencode.ai, then run: opencode auth login",
  },
  {
    name: "goose",
    agent: "goose",
    description: "Goose",
    command: "goose",
    args: ["acp"],
    tags: ["backend", "frontend"],
    installHint: "Install Goose 1.8 or later, then run: goose configure",
  },
  {
    name: "gemini",
    agent: "gemini",
    description: "Google's Gemini CLI; runs Gemini models",
    command: "gemini",
    args: ["--acp"],
    tags: ["backend", "frontend"],
    installHint: "npm install -g @google/gemini-cli, then run gemini once to sign in",
  },
  {
    name: "antigravity",
    agent: "antigravity",
    description: "Google's Antigravity CLI (agy); runs Gemini models",
    command: "agy",
    args: ["acp"],
    tags: ["backend", "frontend", "review"],
    installHint: "Install Antigravity CLI from https://antigravity.google/docs/ide/extensions/acp/, then run agy once to sign in",
  },
];
