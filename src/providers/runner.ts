import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";
import { killProcessTree, spawnProcess } from "../core/process.js";

export interface ProcessSpec {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

export interface AgentProcess {
  stdin: WritableStream<Uint8Array>;
  stdout: ReadableStream<Uint8Array>;
  /** Resolves when the process exits. Never rejects. */
  exited: Promise<{ code: number | null; error?: Error }>;
  /** Resolves after all stderr lines have been delivered, when the runner supports it. */
  stderrClosed?: Promise<void>;
  onStderrLine(listener: (line: string) => void): void;
  kill(): void;
}

/** Starts an agent process in a workspace. Local runs a child process; cloud runs a container. */
export interface RunnerProvider {
  start(spec: ProcessSpec): Promise<AgentProcess>;
}

/** Local default: a child process on this machine. */
export class LocalProcessRunner implements RunnerProvider {
  async start(spec: ProcessSpec): Promise<AgentProcess> {
    const child = spawnProcess(spec);

    const stderrListeners: Array<(line: string) => void> = [];
    const stderr = child.stderr && createInterface({ input: child.stderr });
    const stderrClosed = stderr ? new Promise<void>((resolve) => stderr.once("close", resolve)) : undefined;
    stderr?.on("line", (line) => {
      for (const listener of stderrListeners) listener(line);
    });

    const exited = new Promise<{ code: number | null; error?: Error }>((resolve) => {
      child.once("error", (error) => resolve({ code: null, error }));
      child.once("exit", (code) => resolve({ code }));
    });

    // A write to a process that has already died must not crash the gateway.
    child.stdin?.on("error", () => {});

    return {
      stdin: Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
      stdout: Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>,
      exited,
      stderrClosed,
      onStderrLine: (listener) => void stderrListeners.push(listener),
      kill: () => killProcessTree(child.pid),
    };
  }
}
