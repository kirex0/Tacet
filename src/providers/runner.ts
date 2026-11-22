import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";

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
  onStderrLine(listener: (line: string) => void): void;
  kill(): void;
}

/** Starts an agent process in a workspace. Local runs a child process; cloud runs a container. */
export interface RunnerProvider {
  start(spec: ProcessSpec): Promise<AgentProcess>;
}

function quoteForCmd(arg: string): string {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

/** Local default: a child process on this machine. */
export class LocalProcessRunner implements RunnerProvider {
  async start(spec: ProcessSpec): Promise<AgentProcess> {
    // On Windows most agent CLIs are .cmd shims, which only resolve through a shell.
    // Node itself is a real executable, so it is started directly.
    const isNode = spec.command === process.execPath || spec.command === "node";
    const command = spec.command === "node" ? process.execPath : spec.command;
    const useShell = process.platform === "win32" && !isNode;

    const options = {
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env },
      stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
      windowsHide: true,
    };
    // With a shell, Node joins args unescaped, so the command line is quoted and passed as one string.
    const child = useShell
      ? spawn([command, ...spec.args].map(quoteForCmd).join(" "), { ...options, shell: true })
      : spawn(command, spec.args, options);

    const stderrListeners: Array<(line: string) => void> = [];
    createInterface({ input: child.stderr }).on("line", (line) => {
      for (const listener of stderrListeners) listener(line);
    });

    const exited = new Promise<{ code: number | null; error?: Error }>((resolve) => {
      child.once("error", (error) => resolve({ code: null, error }));
      child.once("exit", (code) => resolve({ code }));
    });

    // A write to a process that has already died must not crash the gateway.
    child.stdin.on("error", () => {});

    return {
      stdin: Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      stdout: Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
      exited,
      onStderrLine: (listener) => void stderrListeners.push(listener),
      kill: () => void child.kill(),
    };
  }
}
