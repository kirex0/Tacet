import { fileURLToPath } from "node:url";
import type { AgentProfile } from "./core/types.js";

const inPackage = (relative: string) => fileURLToPath(new URL(relative, new URL("..", import.meta.url)));

/**
 * Absolute URL of the tsx loader. Agent and MCP processes start in a worker's own directory,
 * where a bare `--import tsx` would not resolve.
 */
export const tsxLoader = import.meta.resolve("tsx");

/** Where `npm run build:gui` puts the web GUI. */
export const guiDir = inPackage("dist/gui");

/** Command line that runs one of this package's TypeScript entry points from any directory. */
export const nodeScript = (relative: string): { command: string; args: string[] } => ({
  command: process.execPath,
  args: ["--import", tsxLoader, inPackage(relative)],
});

/** Built-in profiles. A project config file will override and extend these in a later milestone. */
export const defaultProfiles: AgentProfile[] = [
  {
    name: "mock",
    agent: "mock",
    ...nodeScript("test/fixtures/mock-agent.ts"),
    tags: ["test"],
  },
  {
    name: "claude-code",
    agent: "claude-code",
    command: process.execPath,
    args: [inPackage("node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js")],
    tags: ["backend", "frontend", "review"],
    installHint: "Log in to Claude Code (run: claude), or set ANTHROPIC_API_KEY",
  },
  {
    name: "kiro",
    agent: "kiro",
    command: "kiro-cli",
    args: ["acp"],
    tags: ["backend", "frontend"],
    installHint: "Install Kiro CLI from https://kiro.dev, then run: kiro-cli login",
  },
  {
    name: "codex",
    agent: "codex",
    command: "codex-acp",
    tags: ["backend", "frontend", "image-gen"],
    installHint: "npm install -g @agentclientprotocol/codex-acp, then sign in to Codex",
  },
  {
    name: "opencode",
    agent: "opencode",
    command: "opencode",
    args: ["acp"],
    tags: ["backend", "frontend"],
    installHint: "Install OpenCode from https://opencode.ai, then run: opencode auth login",
  },
  {
    name: "goose",
    agent: "goose",
    command: "goose",
    args: ["acp"],
    tags: ["backend", "frontend"],
    installHint: "Install Goose 1.8 or later, then run: goose configure",
  },
  {
    name: "gemini",
    agent: "gemini",
    command: "gemini",
    args: ["--acp"],
    tags: ["backend", "frontend"],
    installHint: "npm install -g @google/gemini-cli, then run gemini once to sign in",
  },
];
