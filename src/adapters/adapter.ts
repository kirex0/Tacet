import type {
  AgentProfile,
  PermissionDecision,
  PermissionRequest,
  WorkerUpdate,
} from "../core/types.js";
import type { RunnerProvider } from "../providers/runner.js";

export interface AdapterHooks {
  onUpdate(update: WorkerUpdate): void;
  onPermission(request: PermissionRequest): Promise<PermissionDecision>;
  onLog(line: string): void;
}

/** A stdio MCP server the agent should start and connect to for this session. */
export interface McpServerSpec {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface StartSessionOptions {
  profile: AgentProfile;
  cwd: string;
  runner: RunnerProvider;
  hooks: AdapterHooks;
  mcpServers?: McpServerSpec[];
  /** Model to select for this session. Starting fails if the agent cannot run it. */
  model?: string;
  /** Reattach to this earlier session instead of creating one. Fails if the agent cannot resume. */
  resumeSessionId?: string;
}

export interface AgentCapabilities {
  /** The agent can reattach to a session after a gateway restart. */
  resume: boolean;
  /** The agent asked the client to log in before it will take work. */
  needsLogin: boolean;
}

/** One live session with one agent process. */
export interface AgentSession {
  readonly sessionId: string;
  readonly capabilities: AgentCapabilities;
  /** Models the agent offers for this session; empty when it offers no choice. */
  readonly availableModels: string[];
  /** Runs one turn and resolves with the agent's stop reason. */
  prompt(text: string): Promise<{ stopReason: string }>;
  /** Asks the agent to stop the current turn. */
  cancel(): Promise<void>;
  /** Ends the session and its process. */
  close(): Promise<void>;
  /** Resolves when the agent process exits, for whatever reason. */
  readonly exited: Promise<{ code: number | null; error?: Error }>;
}

/** The one interface the gateway uses to drive any agent. ACP is the reference implementation. */
export interface AgentAdapter {
  start(options: StartSessionOptions): Promise<AgentSession>;
}
