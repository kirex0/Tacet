import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, resolve as resolvePath } from "node:path";

interface TrackedChild {
  pid: number;
  group: boolean;
}

const trackedChildren = new Set<TrackedChild>();
let exitHookRegistered = false;

function killTrackedSync(entry: TrackedChild): void {
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/T", "/F", "/PID", String(entry.pid)], { windowsHide: true, stdio: "ignore" });
    } catch {
      // best-effort on process exit
    }
    return;
  }
  if (entry.group) {
    try {
      process.kill(-entry.pid, "SIGKILL");
      return;
    } catch {
      // fall back to direct pid if not a group leader
    }
  }
  try {
    process.kill(entry.pid, "SIGKILL");
  } catch {
    // already gone
  }
}

function ensureExitHook(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.on("exit", () => {
    for (const entry of trackedChildren) {
      killTrackedSync(entry);
    }
    trackedChildren.clear();
  });
}

/**
 * Registers a spawned child process so gateway shutdown, signals, or process exit
 * can clean up its process tree. Automatically untracked when the child exits.
 */
export function trackChild<T extends ChildProcess>(child: T, group = process.platform !== "win32"): T {
  ensureExitHook();
  if (child.pid) {
    const entry: TrackedChild = { pid: child.pid, group };
    trackedChildren.add(entry);
    const untrack = () => {
      trackedChildren.delete(entry);
    };
    child.once("exit", untrack);
    child.once("error", untrack);
  }
  return child;
}

/**
 * Kills a process and its descendants.
 * On Windows, runs `taskkill /T /F /PID`.
 * On POSIX, sends `SIGTERM` to the process group (falling back to the direct pid),
 * then `SIGKILL` after a 2s grace period.
 */
export function killProcessTree(pid: number | null | undefined, options?: { group?: boolean }): void {
  if (!pid || pid <= 0) return;

  if (process.platform === "win32") {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    spawn("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
    return;
  }

  const group = options?.group ?? true;
  const send = (targetPid: number, signal: NodeJS.Signals): boolean => {
    try {
      process.kill(targetPid, signal);
      return true;
    } catch {
      return false;
    }
  };

  let sent = false;
  if (group) {
    sent = send(-pid, "SIGTERM") || send(pid, "SIGTERM");
  } else {
    sent = send(pid, "SIGTERM");
  }
  if (!sent) return;

  const timer = setTimeout(() => {
    if (group) {
      if (!send(-pid, "SIGKILL")) send(pid, "SIGKILL");
    } else {
      send(pid, "SIGKILL");
    }
  }, 2000);
  timer.unref();
}

/** Terminates all currently tracked child process trees. */
export function killAllTrackedChildren(): void {
  for (const entry of [...trackedChildren]) {
    killProcessTree(entry.pid, { group: entry.group });
  }
}

function isFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves a command name or path on Windows using PATH and PATHEXT.
 * Avoids matching extensionless npm POSIX shims when a PATHEXT executable/shim exists.
 */
export function resolveWindowsCommand(command: string, env: NodeJS.ProcessEnv, cwd: string): string | undefined {
  const pathExtEnv = env.PATHEXT ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  const exts = pathExtEnv
    .split(";")
    .map((e) => e.trim())
    .filter(Boolean);
  const hasExt = extname(command).length > 0;

  if (command.includes("/") || command.includes("\\") || command.includes(":")) {
    const base = isAbsolute(command) ? command : resolvePath(cwd, command);
    if (hasExt && isFile(base)) return base;
    for (const ext of exts) {
      const candidate = `${base}${ext}`;
      if (isFile(candidate)) return candidate;
    }
    return undefined;
  }

  const pathEnv = env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path ?? "";
  const dirs = pathEnv
    .split(";")
    .map((d) => d.trim().replace(/^"+|"+$/g, ""))
    .filter(Boolean);

  for (const dir of dirs) {
    const base = join(dir, command);
    if (hasExt && isFile(base)) return base;
    for (const ext of exts) {
      const candidate = `${base}${ext}`;
      if (isFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Extracts the target JS script path from an npm-generated `.cmd` shim
 * (modern `"%_prog%" "%dp0%\..."` or legacy `node "%~dp0\..."`).
 */
export function unwrapNpmCmdShim(cmdPath: string): string | undefined {
  try {
    if (statSync(cmdPath).size > 65_536) return undefined;
    const content = readFileSync(cmdPath, "utf8");
    const match =
      content.match(/["']?%_prog%["']?\s+"%dp0%[/\\]([^"]+)"/i) ??
      content.match(/\bnode(?:\.exe)?["']?\s+"%~dp0[/\\]([^"]+)"/i);
    if (!match?.[1]) return undefined;
    // A shim always uses backslashes, which only Windows reads as separators.
    const target = resolvePath(dirname(cmdPath), ...match[1].split(/[\\/]/));
    return isFile(target) ? target : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Quotes and escapes a single argument for `cmd.exe /c` on Windows.
 * Rejects `\r`, `\n`, and `\0` which cannot be safely passed through `cmd.exe`.
 */
export function quoteForCmd(arg: string): string {
  if (/[\r\n\0]/.test(arg)) {
    throw new Error("Command argument contains disallowed control character (\\r, \\n, or \\0)");
  }
  if (arg === "") return '""';
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1""')
    .replace(/(\\*)$/, "$1$1")
    .replace(/%/g, '"^%"');
  return `"${escaped}"`;
}

export interface SpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

/**
 * Spawns a process with accurate Windows command/shim resolution and POSIX process-group isolation.
 * Every spawned child is registered for cleanup on shutdown/exit.
 */
export function spawnProcess(spec: SpawnSpec): ChildProcess {
  const env = { ...process.env, ...spec.env };
  const baseOptions = {
    cwd: spec.cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
    windowsHide: true,
  };

  if (process.platform !== "win32") {
    const command = spec.command === "node" ? process.execPath : spec.command;
    return trackChild(spawn(command, spec.args, { ...baseOptions, detached: true }), true);
  }

  if (spec.command === "node" || spec.command === process.execPath) {
    return trackChild(spawn(process.execPath, spec.args, baseOptions), false);
  }

  const resolved = resolveWindowsCommand(spec.command, env, spec.cwd);
  if (resolved) {
    const ext = extname(resolved).toLowerCase();
    if (ext === ".exe" || ext === ".com") {
      return trackChild(spawn(resolved, spec.args, baseOptions), false);
    }
    if (ext === ".cmd" || ext === ".bat") {
      const targetScript = unwrapNpmCmdShim(resolved);
      if (targetScript) {
        return trackChild(spawn(process.execPath, [targetScript, ...spec.args], baseOptions), false);
      }
    }
  }

  const cmdTarget = resolved ?? spec.command;
  const line = [cmdTarget, ...spec.args].map(quoteForCmd).join(" ");
  return trackChild(spawn(line, { ...baseOptions, shell: true }), false);
}

/** Spawns a shell check command with POSIX process-group isolation and child tracking. */
export function spawnShellCommand(command: string, options: { cwd: string; env?: NodeJS.ProcessEnv }): ChildProcess {
  const group = process.platform !== "win32";
  const child = spawn(command, {
    cwd: options.cwd,
    shell: true,
    detached: group,
    windowsHide: true,
    env: options.env ?? process.env,
  });
  return trackChild(child, group);
}
