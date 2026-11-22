import type {
  AgentProfile,
  PermissionDecision,
  PermissionRequest,
  WorkerUpdate,
} from "../core/types.js";
import type { RunnerProvider } from "../providers/runner.js";

/** One thing an agent wants the human to answer: a choice, several choices, or free text. */
export interface AgentQuestionField {
  key: string;
  title?: string;
  description?: string;
  /** Empty for a free-text question. */
  options: Array<{ value: string; label: string; description?: string }>;
  multiple: boolean;
  /** Where a typed answer goes when the field also offers options. */
  customKey?: string;
}

/** A question an agent's own workflow puts to the human mid-turn, such as Claude Code's question prompt. */
export interface AgentQuestion {
  message: string;
  fields: AgentQuestionField[];
}

export type AgentAnswer = { action: "accept"; content: Record<string, string | string[]> } | { action: "cancel" };

export interface AdapterHooks {
  onUpdate(update: WorkerUpdate): void;
  onPermission(request: PermissionRequest): Promise<PermissionDecision>;
  /** Called when the agent asks the human a question of its own. The turn waits for the answer. */
  onQuestion(question: AgentQuestion): Promise<AgentAnswer>;
  onLog(line: string): void;
}

/** A slash command or workflow the agent offers. */
export interface AgentCommand {
  name: string;
  description?: string;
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
  /** Slash commands the agent offers. Agents announce these after the session opens, so the list fills in over time. */
  readonly commands?: AgentCommand[];
  /** Switches the session to one of `availableModels`. Absent when the agent cannot change model mid-session. */
  setModel?(model: string): Promise<void>;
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
