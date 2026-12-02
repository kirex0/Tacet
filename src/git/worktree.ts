import { execFile } from "node:child_process";
import { realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { mkdirLocalAsync } from "./local-dir.js";
import { isCopiedWorktreePath, readWorktreeCopiesForCwd, removeWorktreeCopies } from "./bootstrap.js";

const run = promisify(execFile);

export interface Workspace {
  cwd: string;
  branch?: string;
  /** The commit the branch was created from. */
  baseCommit?: string;
  /** True when the worker has its own worktree and branch. */
  isolated: boolean;
  /** Why isolation was not possible, when it was not. */
  note?: string;
}

async function git(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", root, ...args], { windowsHide: true });
  return stdout.trim();
}

export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "task";

/**
 * Gives a worker its own git worktree and branch so parallel workers cannot overwrite each other.
 * Falls back to the main checkout, and says why, when the project is not a git repo or has no commit yet.
 */
export async function prepareWorkspace(projectRoot: string, taskId: string, workerId: string): Promise<Workspace> {
  try {
    await git(projectRoot, "rev-parse", "--is-inside-work-tree");
  } catch {
    return { cwd: projectRoot, isolated: false, note: "not a git repository" };
  }
  try {
    await git(projectRoot, "rev-parse", "--verify", "HEAD");
  } catch {
    return { cwd: projectRoot, isolated: false, note: "the repository has no commits yet" };
  }

  const name = `${slug(taskId)}-${workerId}`;
  const branch = `tacet/${name}`;
  const parent = join(projectRoot, ".tacet", "local", "worktrees");
  const cwd = join(parent, name);
  try {
    await mkdirLocalAsync(parent);
    // Later workers on a task build on what earlier ones merged, not on the original code.
    const integration = `tacet/${slug(taskId)}`;
    const base = await git(projectRoot, "rev-parse", "--verify", "--quiet", `refs/heads/${integration}`).then(
      () => integration,
      () => "HEAD",
    );
    await git(projectRoot, "worktree", "add", "-b", branch, cwd, base);
    const baseCommit = await git(cwd, "rev-parse", "HEAD").catch(() => undefined);
    return { cwd, branch, baseCommit, isolated: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return { cwd: projectRoot, isolated: false, note: `git worktree add failed: ${reason}` };
  }
}

/** True when a worktree holds only what is committed (plus any bootstrap-copied ignored files recorded in worktree-copies.json). */
export async function holdsOnlyCommitted(cwd: string): Promise<boolean> {
  try {
    const { stdout } = await run("git", ["-C", cwd, "status", "--porcelain=v1", "-z", "--ignored"], { windowsHide: true });
    if (stdout === "") return true;
    const copied = await readWorktreeCopiesForCwd(cwd);
    if (copied.length === 0) return false;
    const records = stdout.split("\0");
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (!record || record.length < 4) continue;
      const status = record.slice(0, 2);
      if (status[0] === "R" || status[0] === "C") i++;
      if (status !== "!!") return false;
      const path = record.slice(3);
      if (!isCopiedWorktreePath(copied, path)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes a stopped worker's worktree and branch when it left nothing behind:
 * no uncommitted changes and no commits of its own. Anything with work in it is kept.
 */
export async function removeIfUntouched(projectRoot: string, cwd: string, branch: string): Promise<boolean> {
  try {
    if (await git(cwd, "status", "--porcelain")) return false;
    // Unmerged commits anywhere mean the branch still holds work; `branch -d` refuses those, so check first.
    const integration = `tacet/${branch.replace(/^tacet\//, "").replace(/-[a-f0-9]{8}$/, "")}`;
    const base = await git(projectRoot, "rev-parse", "--verify", "--quiet", `refs/heads/${integration}`).then(
      () => integration,
      () => "HEAD",
    );
    if ((await git(projectRoot, "rev-list", "--count", `${base}..${branch}`)) !== "0") return false;
    // Remove recorded copy metadata while `cwd` still exists so `realpath(cwd)` matches symlinked roots (e.g. macOS /var -> /private/var).
    await removeWorktreeCopies(projectRoot, cwd).catch(() => {});
    try {
      await git(projectRoot, "worktree", "remove", cwd);
    } catch (error) {
      // On Windows git unregisters the worktree first, then fails to delete a folder some process still sits in (a reviewer, an
      // editor) and exits non-zero. The worktree is gone all the same: finish the clean-up and let a leftover folder be.
      if (await isWorktreeOf(projectRoot, cwd)) throw error;
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
    await git(projectRoot, "branch", "-D", branch);
    return true;
  } catch {
    return false;
  }
}

const samePath = async (path: string) => {
  const real = await realpath(path).catch(() => resolve(path));
  return process.platform === "win32" ? real.split("\\").join("/").toLowerCase() : real;
};

/** Whether git lists `cwd` as one of the project's worktrees. Paths are compared as the file system resolves them. */
export async function isWorktreeOf(projectRoot: string, cwd: string): Promise<boolean> {
  try {
    const want = await samePath(cwd);
    for (const line of (await git(projectRoot, "worktree", "list", "--porcelain")).split(/\r?\n/)) {
      if (line.startsWith("worktree ") && (await samePath(line.slice(9).trim())) === want) return true;
    }
  } catch {
    // Unreadable: treat as still there, so nothing is declared removed on a guess.
    return true;
  }
  return false;
}

/** True when `cwd` is the top of its own worktree, not a folder inside some other checkout. Git answers for the enclosing repo otherwise. */
export async function isOwnWorktree(cwd: string, run: (cwd: string, args: string[]) => Promise<{ code: number; stdout: string }>): Promise<boolean> {
  const top = await run(cwd, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0 || !top.stdout.trim()) return false;
  return (await samePath(top.stdout.trim())) === (await samePath(cwd));
}
