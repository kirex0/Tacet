import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { copyFile, cp, lstat, mkdir, readFile, realpath, rename, rm, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { promisify } from "node:util";
import { mkdirLocalAsync } from "./local-dir.js";

const run = promisify(execFile);
const isWindows = process.platform === "win32";
const DEFAULT_SETUP_TIMEOUT_SECONDS = 300;
const OUTPUT_TAIL_MAX = 8192;

export interface WorktreeConfig {
  copy?: string[];
  setup?: string;
  setupTimeoutSeconds?: number;
}

export interface CopyWorktreeResult {
  copied: string[];
  skipped: string[];
  refused: string[];
}

export interface RunSetupOptions {
  cwd: string;
  command: string;
  timeoutSeconds?: number;
  onLog?: (line: string) => void;
}

export interface SetupResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}

export interface SetupApprovalRequest {
  title: string;
  body: string;
  command: string;
  hash: string;
}

export interface BootstrapWorktreeOptions {
  projectRoot: string;
  cwd: string;
  branch?: string;
  config?: WorktreeConfig;
  approvals?: SetupApprovals;
  requestApproval?: (req: SetupApprovalRequest) => Promise<boolean>;
  onLog?: (line: string) => void;
}

export type BootstrapWorktreeResult =
  | { ok: true; copied: string[]; skipped: string[]; refused: string[] }
  | { ok: false; stage: "copy" | "approval" | "setup"; error: string; copied: string[]; skipped: string[]; refused: string[]; setupResult?: SetupResult };

const normalizeSlash = (p: string) => p.replace(/\\/g, "/");
const lowerIfWin = (p: string) => (isWindows ? p.toLowerCase() : p);

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Validates a single `worktree.copy` relative path and returns its normalized forward-slash form. */
export function validateCopyPath(projectRoot: string, entry: string): string {
  if (typeof entry !== "string" || !entry.trim() || entry.includes("\0")) {
    throw new Error(`worktree.copy entry must be a non-empty relative path: ${JSON.stringify(entry)}`);
  }
  if (
    isAbsolute(entry) ||
    posix.isAbsolute(entry) ||
    win32.isAbsolute(entry) ||
    entry.startsWith("/") ||
    entry.startsWith("\\") ||
    /^[a-zA-Z]:/.test(entry)
  ) {
    throw new Error(`worktree.copy entry must be relative to the project root, not absolute: "${entry}"`);
  }
  const segments = entry.split(/[\\/]/);
  if (segments.includes("..")) {
    throw new Error(`worktree.copy entry must not contain ".." segments: "${entry}"`);
  }
  const resolved = resolve(projectRoot, entry);
  if (!isInside(resolve(projectRoot), resolved)) {
    throw new Error(`worktree.copy entry resolves outside the project root: "${entry}"`);
  }
  const normalized = normalizeSlash(relative(resolve(projectRoot), resolved));
  if (!normalized || normalized === ".") {
    throw new Error(`worktree.copy entry must name a file or folder inside the project root: "${entry}"`);
  }
  return normalized;
}

/** Validates `worktree` config from `.tacet/config.json`. */
export function validateWorktreeConfig(projectRoot: string, raw: unknown): WorktreeConfig {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("worktree config must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  const out: WorktreeConfig = {};
  if (obj.copy !== undefined) {
    if (!Array.isArray(obj.copy) || obj.copy.some((item) => typeof item !== "string")) {
      throw new Error("worktree.copy must be an array of relative paths");
    }
    out.copy = obj.copy.map((entry) => validateCopyPath(projectRoot, entry));
  }
  if (obj.setup !== undefined) {
    if (typeof obj.setup !== "string" || !obj.setup.trim()) {
      throw new Error("worktree.setup must be a non-empty command string");
    }
    out.setup = obj.setup;
  }
  if (obj.setupTimeoutSeconds !== undefined) {
    if (typeof obj.setupTimeoutSeconds !== "number" || !Number.isFinite(obj.setupTimeoutSeconds) || obj.setupTimeoutSeconds <= 0) {
      throw new Error("worktree.setupTimeoutSeconds must be a positive number");
    }
    out.setupTimeoutSeconds = obj.setupTimeoutSeconds;
  }
  return out;
}

// ---- .tacet/local/worktree-copies.json tracking --------------------------------

export const worktreeCopiesFile = (projectRoot: string) => join(projectRoot, ".tacet", "local", "worktree-copies.json");

async function worktreeKey(cwd: string): Promise<string> {
  const real = await realpath(cwd).catch(() => resolve(cwd));
  return lowerIfWin(normalizeSlash(real));
}

function worktreeKeySync(cwd: string): string {
  let real: string;
  try {
    real = realpathSync.native(cwd);
  } catch {
    real = resolve(cwd);
  }
  return lowerIfWin(normalizeSlash(real));
}

const writeQueues = new Map<string, Promise<void>>();

function enqueueCopiesWrite(file: string, fn: () => Promise<void>): Promise<void> {
  const prev = writeQueues.get(file) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  writeQueues.set(file, next);
  return next.finally(() => {
    if (writeQueues.get(file) === next) writeQueues.delete(file);
  });
}

async function readCopiesMap(file: string): Promise<Record<string, string[]>> {
  try {
    const raw = await readFile(file, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) out[k] = v.filter((item): item is string => typeof item === "string");
    }
    return out;
  } catch {
    return {};
  }
}

async function writeCopiesMap(file: string, map: Record<string, string[]>): Promise<void> {
  await mkdirLocalAsync(dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(map, null, 2));
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Records copied relative paths for `worktreeCwd` in `.tacet/local/worktree-copies.json`. */
export async function recordWorktreeCopies(projectRoot: string, worktreeCwd: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const file = worktreeCopiesFile(projectRoot);
  const key = await worktreeKey(worktreeCwd);
  await enqueueCopiesWrite(file, async () => {
    const map = await readCopiesMap(file);
    const existing = new Set(map[key] ?? []);
    for (const p of paths) existing.add(normalizeSlash(p));
    map[key] = [...existing].sort();
    await writeCopiesMap(file, map);
  });
}

/** Removes the `worktree-copies.json` entry for `worktreeCwd`. */
export async function removeWorktreeCopies(projectRoot: string, worktreeCwd: string): Promise<void> {
  const file = worktreeCopiesFile(projectRoot);
  if (!existsSync(file)) return;
  const keys = new Set([await worktreeKey(worktreeCwd), lowerIfWin(normalizeSlash(resolve(worktreeCwd)))]);
  await enqueueCopiesWrite(file, async () => {
    const map = await readCopiesMap(file);
    let changed = false;
    for (const key of keys) {
      if (key in map) {
        delete map[key];
        changed = true;
      }
    }
    if (changed) await writeCopiesMap(file, map);
  });
}

/** Reads the recorded copied relative paths for `worktreeCwd`, given `projectRoot`. */
export async function readWorktreeCopies(projectRoot: string, worktreeCwd: string): Promise<string[]> {
  const file = worktreeCopiesFile(projectRoot);
  if (!existsSync(file)) return [];
  const map = await readCopiesMap(file);
  const key = await worktreeKey(worktreeCwd);
  if (map[key]) return map[key];
  const fallbackKey = lowerIfWin(normalizeSlash(resolve(worktreeCwd)));
  return map[fallbackKey] ?? [];
}

/** Resolves `projectRoot` from a git worktree via `--git-common-dir` and returns its recorded copied paths. */
export async function readWorktreeCopiesForCwd(worktreeCwd: string): Promise<string[]> {
  try {
    const { stdout } = await run("git", ["-C", worktreeCwd, "rev-parse", "--git-common-dir"], {
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    const common = stdout.trim();
    if (!common) return [];
    const projectRoot = dirname(resolve(worktreeCwd, common));
    return await readWorktreeCopies(projectRoot, worktreeCwd);
  } catch {
    return [];
  }
}

/** True when `relPath` matches a recorded copied file or lies inside a recorded copied folder. */
export function isCopiedWorktreePath(copied: Iterable<string>, relPath: string): boolean {
  const target = lowerIfWin(normalizeSlash(relPath).replace(/\/+$/, ""));
  for (const raw of copied) {
    const entry = lowerIfWin(normalizeSlash(raw).replace(/\/+$/, ""));
    if (target === entry || target.startsWith(`${entry}/`)) return true;
  }
  return false;
}

// ---- worktree.copy --------------------------------------------------------------

async function isGitIgnored(worktreeCwd: string, relPath: string): Promise<boolean> {
  try {
    await run("git", ["-C", worktreeCwd, "check-ignore", "-q", "--", relPath], {
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies `worktree.copy` entries from `projectRoot` into `worktreeCwd`.
 * Missing sources are skipped; unignored paths are refused via `git check-ignore -q`;
 * source `mtime` is preserved and copied paths are recorded in `.tacet/local/worktree-copies.json`.
 */
export async function copyWorktreeFiles(
  projectRoot: string,
  worktreeCwd: string,
  paths: string[],
  log?: (line: string) => void,
): Promise<CopyWorktreeResult> {
  const copied: string[] = [];
  const skipped: string[] = [];
  const refused: string[] = [];

  for (const raw of paths) {
    const rel = validateCopyPath(projectRoot, raw);
    const src = join(projectRoot, rel);
    const dest = join(worktreeCwd, rel);

    let st;
    try {
      st = await lstat(src);
    } catch {
      log?.(`tacet: worktree.copy skipped missing source "${rel}"`);
      skipped.push(rel);
      continue;
    }

    if (!(await isGitIgnored(worktreeCwd, rel))) {
      log?.(`tacet: worktree.copy refused "${rel}" because it is not ignored by git`);
      refused.push(rel);
      continue;
    }

    if (st.isFile()) {
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(src, dest);
      await utimes(dest, st.atime, st.mtime);
      copied.push(rel);
    } else if (st.isDirectory()) {
      await mkdir(dirname(dest), { recursive: true });
      await cp(src, dest, { recursive: true, preserveTimestamps: true });
      copied.push(rel);
    } else {
      log?.(`tacet: worktree.copy skipped non-regular entry "${rel}"`);
      skipped.push(rel);
    }
  }

  if (copied.length > 0) {
    await recordWorktreeCopies(projectRoot, worktreeCwd, copied);
  }

  return { copied, skipped, refused };
}

// ---- worktree.setup approval store & execution ----------------------------------

export const defaultSetupApprovalsFile = () => join(homedir(), ".tacet", "approved-setup.json");

export function setupApprovalHash(projectRoot: string, command: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ projectRoot: resolve(projectRoot), command }))
    .digest("hex");
}

/** What the human has allowed for `worktree.setup`, stored outside the project: `{ [projectRoot]: sha256 }`. */
export class SetupApprovals {
  constructor(private readonly file: string = defaultSetupApprovalsFile()) {}

  private read(): Record<string, string> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }

  isApproved(projectRoot: string, command: string): boolean {
    const hash = setupApprovalHash(projectRoot, command);
    return this.read()[resolve(projectRoot)] === hash;
  }

  approve(projectRoot: string, command: string): void {
    const all = this.read();
    all[resolve(projectRoot)] = setupApprovalHash(projectRoot, command);
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(all, null, 2));
    renameSync(temporary, this.file);
  }
}

export function describeSetupForApproval(command: string): { title: string; body: string } {
  return {
    title: "Allow project worktree.setup command?",
    body: [
      "Declared in this project's .tacet/config.json.",
      `Runs in each new worktree: ${command}`,
      "It runs only if you allow it, and asks again if the command changes.",
    ].join("\n"),
  };
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (isWindows) {
    spawn("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }
  const force = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
  }, 2000);
  force.unref();
}

/** Runs `worktree.setup` inside `cwd` with timeout enforcement and output tail logging. */
export async function runWorktreeSetup(options: RunSetupOptions): Promise<SetupResult> {
  const timeoutMs = (options.timeoutSeconds ?? DEFAULT_SETUP_TIMEOUT_SECONDS) * 1000;
  return new Promise<SetupResult>((resolvePromise) => {
    const child = spawn(options.command, {
      cwd: options.cwd,
      shell: true,
      windowsHide: true,
      detached: !isWindows,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let tail = "";
    let timedOut = false;
    let settled = false;

    const append = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      tail = (tail + text).slice(-OUTPUT_TAIL_MAX);
      if (options.onLog) {
        for (const line of text.split(/\r?\n/)) {
          if (line) options.onLog(line);
        }
      }
    };

    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    timer.unref();

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ ok: !timedOut && exitCode === 0, exitCode, timedOut, output: tail.trim() });
    };

    child.on("error", (err) => {
      tail = (tail + `\n${err.message}`).slice(-OUTPUT_TAIL_MAX);
      finish(1);
    });
    child.on("close", (code) => finish(code));
  });
}

/** Removes a freshly created worktree when setup is refused, fails, or times out. */
export async function cleanupFailedWorktree(projectRoot: string, cwd: string, branch?: string): Promise<void> {
  try {
    await run("git", ["-C", projectRoot, "worktree", "remove", "--force", cwd], { windowsHide: true });
  } catch {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
    await run("git", ["-C", projectRoot, "worktree", "prune"], { windowsHide: true }).catch(() => {});
  }
  if (branch) {
    await run("git", ["-C", projectRoot, "branch", "-D", branch], { windowsHide: true }).catch(() => {});
  }
  await removeWorktreeCopies(projectRoot, cwd).catch(() => {});
}

/**
 * High-level bootstrap helper for Gateway to call right after `prepareWorkspace` or `mergeIntoIntegration`.
 * Runs `worktree.copy` first, then checks approval and runs `worktree.setup`, cleaning up the worktree on failure.
 */
export async function bootstrapWorktree(options: BootstrapWorktreeOptions): Promise<BootstrapWorktreeResult> {
  const config = validateWorktreeConfig(options.projectRoot, options.config);
  let copyResult: CopyWorktreeResult = { copied: [], skipped: [], refused: [] };

  if (config.copy && config.copy.length > 0) {
    try {
      copyResult = await copyWorktreeFiles(options.projectRoot, options.cwd, config.copy, options.onLog);
    } catch (error) {
      await cleanupFailedWorktree(options.projectRoot, options.cwd, options.branch);
      return {
        ok: false,
        stage: "copy",
        error: error instanceof Error ? error.message : String(error),
        ...copyResult,
      };
    }
  }

  if (config.setup) {
    const approvals = options.approvals ?? new SetupApprovals();
    if (!approvals.isApproved(options.projectRoot, config.setup)) {
      const desc = describeSetupForApproval(config.setup);
      const hash = setupApprovalHash(options.projectRoot, config.setup);
      const approved = options.requestApproval
        ? await options.requestApproval({ ...desc, command: config.setup, hash }).catch(() => false)
        : false;
      if (!approved) {
        await cleanupFailedWorktree(options.projectRoot, options.cwd, options.branch);
        return {
          ok: false,
          stage: "approval",
          error: "worktree.setup command was not approved",
          ...copyResult,
        };
      }
      approvals.approve(options.projectRoot, config.setup);
    }

    const setupResult = await runWorktreeSetup({
      cwd: options.cwd,
      command: config.setup,
      timeoutSeconds: config.setupTimeoutSeconds,
      onLog: options.onLog,
    });
    if (!setupResult.ok) {
      await cleanupFailedWorktree(options.projectRoot, options.cwd, options.branch);
      const reason = setupResult.timedOut
        ? `worktree.setup timed out after ${config.setupTimeoutSeconds ?? DEFAULT_SETUP_TIMEOUT_SECONDS}s`
        : `worktree.setup exited with code ${setupResult.exitCode ?? "unknown"}`;
      return {
        ok: false,
        stage: "setup",
        error: reason,
        setupResult,
        ...copyResult,
      };
    }
  }

  return { ok: true, ...copyResult };
}

export { worktreeKeySync };
