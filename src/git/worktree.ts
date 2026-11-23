import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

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
    await mkdir(parent, { recursive: true });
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

/** True when a worktree holds only what is committed: no changes, no untracked files and no ignored ones. */
export async function holdsOnlyCommitted(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, "status", "--porcelain", "--ignored")) === "";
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
    await git(projectRoot, "worktree", "remove", cwd);
    await git(projectRoot, "branch", "-D", branch);
    return true;
  } catch {
    return false;
  }
}
