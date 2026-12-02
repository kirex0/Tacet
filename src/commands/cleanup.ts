import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { WorkerInfo } from "../core/types.js";
import { removeWorktreeCopies } from "../git/bootstrap.js";
import { isWorktreeOf, slug } from "../git/worktree.js";
import { SqliteStorage } from "../providers/sqlite.js";
import { databasePath } from "../settings.js";

const run = promisify(execFile);

export interface CleanupOptions {
  projectRoot: string;
  dryRun?: boolean;
  force?: boolean;
  /** Optional pre-loaded workers (for tests); otherwise read from `.tacet/local/tacet.db` if present. */
  workers?: WorkerInfo[];
  out?: (line: string) => void;
}

export type CleanupDisposition = "removed" | "would-remove" | "kept" | "skipped-open";

export interface CleanupEntry {
  name: string;
  cwd: string;
  kind: "worker" | "integration" | "unknown";
  branch?: string;
  disposition: CleanupDisposition;
  reason: string;
}

export interface CleanupResult {
  entries: CleanupEntry[];
  removed: number;
  kept: number;
  pruned: boolean;
}

const samePath = async (p: string): Promise<string> => {
  const real = await realpath(p).catch(() => resolve(p));
  return process.platform === "win32" ? real.split("\\").join("/").toLowerCase() : real;
};

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", cwd, ...args], { windowsHide: true });
  return stdout.trim();
}

async function isAncestor(projectRoot: string, ancestorRef: string, descendantRef: string): Promise<boolean> {
  try {
    await run("git", ["-C", projectRoot, "merge-base", "--is-ancestor", ancestorRef, descendantRef], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function refExists(projectRoot: string, ref: string): Promise<boolean> {
  try {
    await run("git", ["-C", projectRoot, "rev-parse", "--verify", "--quiet", ref], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function listRegisteredWorktrees(projectRoot: string): Promise<Map<string, { branch?: string }>> {
  const map = new Map<string, { branch?: string }>();
  try {
    const out = await git(projectRoot, "worktree", "list", "--porcelain");
    let currentPath: string | undefined;
    let currentBranch: string | undefined;
    const flush = async () => {
      if (currentPath) {
        map.set(await samePath(currentPath), { branch: currentBranch });
      }
      currentPath = undefined;
      currentBranch = undefined;
    };
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) {
        await flush();
        continue;
      }
      if (line.startsWith("worktree ")) {
        currentPath = line.slice(9).trim();
      } else if (line.startsWith("branch ")) {
        const ref = line.slice(7).trim();
        currentBranch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      }
    }
    await flush();
  } catch {
    // Not a git repo or unreadable
  }
  return map;
}

async function loadWorkers(projectRoot: string): Promise<WorkerInfo[]> {
  const db = databasePath(projectRoot);
  if (!existsSync(db)) return [];
  const storage = new SqliteStorage(db);
  try {
    return (await storage.list<{ info: WorkerInfo }>("workers")).map((w) => w.info);
  } finally {
    await storage.close();
  }
}

async function removeWorktreeAndBranch(projectRoot: string, cwd: string, branch: string | undefined, force: boolean): Promise<void> {
  // Remove recorded copy metadata while `cwd` still exists so `realpath(cwd)` matches symlinked roots.
  await removeWorktreeCopies(projectRoot, cwd).catch(() => {});
  const args = force ? ["worktree", "remove", "--force", cwd] : ["worktree", "remove", cwd];
  try {
    await git(projectRoot, ...args);
  } catch (error) {
    // On Windows git unregisters the worktree first, then may fail deleting a locked folder.
    if (await isWorktreeOf(projectRoot, cwd)) throw error;
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
  if (branch && (await refExists(projectRoot, `refs/heads/${branch}`))) {
    await git(projectRoot, "branch", "-D", branch).catch(() => {});
  }
}

/**
 * Scans `.tacet/local/worktrees/`, classifies each entry, and removes safe (or `--force`d)
 * closed worktrees and merged integration worktrees, then runs `git worktree prune`.
 */
export async function cleanupWorktrees(options: CleanupOptions): Promise<CleanupResult> {
  const { projectRoot, dryRun = false, force = false, out = () => {} } = options;
  const worktreesDir = join(projectRoot, ".tacet", "local", "worktrees");
  const mainKey = await samePath(projectRoot);
  const workers = options.workers ?? (await loadWorkers(projectRoot));
  const openWorkers = workers.filter((w) => w.state !== "stopped" && w.state !== "failed");

  const openByCwd = new Set<string>();
  const openByBranch = new Set<string>();
  const openTaskSlugs = new Set<string>();
  for (const w of openWorkers) {
    openByCwd.add(await samePath(w.cwd));
    if (w.branch) openByBranch.add(w.branch);
    openTaskSlugs.add(slug(w.taskId));
  }

  const workerByCwd = new Map<string, WorkerInfo>();
  const workerByBranch = new Map<string, WorkerInfo>();
  for (const w of workers) {
    workerByCwd.set(await samePath(w.cwd), w);
    if (w.branch) workerByBranch.set(w.branch, w);
  }

  const registered = await listRegisteredWorktrees(projectRoot);
  const entries: CleanupEntry[] = [];

  if (existsSync(worktreesDir)) {
    const dirEntries = await readdir(worktreesDir, { withFileTypes: true });
    for (const dirEntry of dirEntries) {
      if (!dirEntry.isDirectory()) continue;
      const name = dirEntry.name;
      const cwd = join(worktreesDir, name);
      const cwdKey = await samePath(cwd);
      if (cwdKey === mainKey) continue;

      const reg = registered.get(cwdKey);
      const branch = reg?.branch;
      const matchedWorker = workerByCwd.get(cwdKey) ?? (branch ? workerByBranch.get(branch) : undefined);

      const isIntegration = !matchedWorker && name.endsWith("-integration");
      const kind: CleanupEntry["kind"] = isIntegration ? "integration" : matchedWorker || branch?.startsWith("tacet/") ? "worker" : "unknown";

      if (kind === "integration") {
        const taskSlug = name.slice(0, -"-integration".length);
        if (openTaskSlugs.has(taskSlug)) {
          const entry: CleanupEntry = { name, cwd, kind, branch, disposition: "skipped-open", reason: "task has open worker(s)" };
          entries.push(entry);
          out(`kept    ${name} (${entry.reason})`);
          continue;
        }
      } else if (openByCwd.has(cwdKey) || (branch && openByBranch.has(branch))) {
        const entry: CleanupEntry = { name, cwd, kind, branch, disposition: "skipped-open", reason: "worker is still open" };
        entries.push(entry);
        out(`kept    ${name} (${entry.reason})`);
        continue;
      }

      let isClean = false;
      try {
        isClean = (await git(cwd, "status", "--porcelain")) === "";
      } catch {
        isClean = false;
      }

      let isMerged = false;
      const branchRef = branch ? `refs/heads/${branch}` : undefined;
      if (branchRef && (await refExists(projectRoot, branchRef))) {
        if (await isAncestor(projectRoot, branchRef, "HEAD")) {
          isMerged = true;
        } else if (kind === "worker") {
          const taskSlug = matchedWorker ? slug(matchedWorker.taskId) : branch!.replace(/^tacet\//, "").replace(/-[a-f0-9]{8}$/, "");
          const integrationRef = `refs/heads/tacet/${taskSlug}`;
          if ((await refExists(projectRoot, integrationRef)) && (await isAncestor(projectRoot, branchRef, integrationRef))) {
            isMerged = true;
          }
        }
      }

      if (isClean && isMerged) {
        const reason = kind === "integration" ? "clean and merged into HEAD" : "clean and merged";
        if (dryRun) {
          entries.push({ name, cwd, kind, branch, disposition: "would-remove", reason });
          out(`remove  ${name} (${reason}) [dry-run]`);
        } else {
          await removeWorktreeAndBranch(projectRoot, cwd, branch, false);
          entries.push({ name, cwd, kind, branch, disposition: "removed", reason });
          out(`removed ${name} (${reason})`);
        }
      } else if (force) {
        const reason = !isClean ? "dirty (--force)" : "unmerged (--force)";
        if (dryRun) {
          entries.push({ name, cwd, kind, branch, disposition: "would-remove", reason });
          out(`remove  ${name} (${reason}) [dry-run]`);
        } else {
          await removeWorktreeAndBranch(projectRoot, cwd, branch, true);
          entries.push({ name, cwd, kind, branch, disposition: "removed", reason });
          out(`removed ${name} (${reason})`);
        }
      } else {
        const reason = !isClean ? "dirty working tree" : "unmerged commits";
        entries.push({ name, cwd, kind, branch, disposition: "kept", reason });
        out(`kept    ${name} (${reason})`);
      }
    }
  }

  let pruned = false;
  if (!dryRun) {
    try {
      await git(projectRoot, "worktree", "prune");
      pruned = true;
    } catch {
      pruned = false;
    }
  }

  const removed = entries.filter((e) => e.disposition === "removed" || e.disposition === "would-remove").length;
  const kept = entries.filter((e) => e.disposition === "kept" || e.disposition === "skipped-open").length;
  return { entries, removed, kept, pruned };
}

/** CLI entry point for `tacet cleanup [--dry-run] [--force]`. */
export async function cleanupCommand(
  args: string[],
  options: { projectRoot: string; out?: (line: string) => void },
): Promise<number> {
  const dryRun = args.includes("--dry-run");
  const force = args.includes("--force");
  const out = options.out ?? ((line: string) => console.log(line));
  const result = await cleanupWorktrees({ projectRoot: options.projectRoot, dryRun, force, out });
  if (result.entries.length === 0) {
    out("No worktrees to clean up.");
  } else {
    out(
      dryRun
        ? `Dry run: ${result.removed} would be removed, ${result.kept} kept.`
        : `Cleaned up ${result.removed} worktree(s), ${result.kept} kept.`,
    );
  }
  return 0;
}
