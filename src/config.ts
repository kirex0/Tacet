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
  },
  {
    name: "kiro",
    agent: "kiro",
    command: "kiro-cli",
    args: ["acp"],
    tags: ["backend", "frontend"],
  },
];
