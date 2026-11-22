/** A named way to start an agent session: which agent, how to launch it, what it is good at. */
export interface AgentProfile {
  name: string;
  /** Agent family, e.g. "claude-code", "kiro", "mock". */
  agent: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /** Capability tags used for routing, e.g. "frontend", "backend". */
  tags?: string[];
}

/**
 * starting: process and session are being set up
 * running:  a turn is in progress
 * idle:     the last turn ended; the session is open and can take another message
 * failed:   the session ended with an error
 * stopped:  the session was closed on request
 */
export type WorkerState = "starting" | "running" | "idle" | "failed" | "stopped";

export interface WorkerReport {
  status: "done" | "progress" | "blocked";
  summary: string;
  /** False when the worker ended its turn without calling `report` and its last message was used instead. */
  structured: boolean;
  at: string;
}

export interface WorkerInfo {
  id: string;
  taskId: string;
  profile: string;
  agent: string;
  cwd: string;
  /** Branch of the worker's own git worktree, when it has one. */
  branch?: string;
  /** False when the worker shares the main checkout because no worktree could be made. */
  isolated: boolean;
  state: WorkerState;
  sessionId?: string;
  turns: number;
  startedAt: string;
  endedAt?: string;
  stopReason?: string;
  error?: string;
  lastReport?: WorkerReport;
}

/** An agent's progress, reduced to the shapes every front end needs. */
export type WorkerUpdate =
  | { kind: "text"; text: string }
  | { kind: "thought"; text: string }
  | { kind: "tool"; toolCallId: string; title?: string; toolKind?: string; status?: string }
  | { kind: "plan"; entries: Array<{ content: string; status?: string }> }
  | { kind: "other"; name: string };

export interface PermissionOption {
  optionId: string;
  name: string;
  /** allow_once | allow_always | reject_once | reject_always */
  kind: string;
}

export interface PermissionRequest {
  toolCallId: string;
  title?: string;
  toolKind?: string;
  options: PermissionOption[];
}

export type PermissionDecision =
  | { outcome: "selected"; optionId: string; reason: string }
  | { outcome: "cancelled"; reason: string };

export type ConductorState = "off" | "starting" | "idle" | "thinking" | "failed";

export type GatewayEventBody =
  | { type: "worker.started"; worker: WorkerInfo }
  | { type: "worker.update"; workerId: string; update: WorkerUpdate }
  | { type: "worker.permission"; workerId: string; request: PermissionRequest; decision: PermissionDecision }
  | { type: "worker.log"; workerId: string; line: string }
  | { type: "worker.report"; workerId: string; report: WorkerReport }
  | { type: "worker.turn_ended"; worker: WorkerInfo }
  | { type: "worker.ended"; worker: WorkerInfo }
  | { type: "chat.message"; from: "human" | "conductor"; text: string }
  | { type: "chat.delta"; text: string }
  | { type: "conductor.tool"; title: string; status?: string }
  | { type: "conductor.state"; state: ConductorState; error?: string };

/** Every event carries a sequence number so a client can resume from the last one it saw. */
export type GatewayEvent = GatewayEventBody & { seq: number; at: string };
