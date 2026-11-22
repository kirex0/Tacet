import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { slug } from "./worktree.js";

const run = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", cwd, ...args], { windowsHide: true });
  return stdout.trim();
}

/** Uses the human's git identity when there is one, and a Tacet identity when there is not. */
async function identity(cwd: string): Promise<string[]> {
  try {
    if (await git(cwd, "config", "user.name")) return [];
  } catch {
    // no identity configured
  }
  return ["-c", "user.name=Tacet", "-c", "user.email=tacet@localhost"];
}

/** Commits everything in a worker's worktree. Returns false when there was nothing to commit. */
export async function commitAll(cwd: string, message: string): Promise<boolean> {
  await git(cwd, "add", "-A");
  try {
    await git(cwd, "diff", "--cached", "--quiet");
    return false;
  } catch {
    // a non-zero exit means there are staged changes
  }
  await git(cwd, ...(await identity(cwd)), "commit", "-m", message);
  return true;
}

export type MergeResult =
  | { merged: true; integrationBranch: string; files: string[] }
  | { merged: false; integrationBranch: string; conflicts: string[] };

/**
 * Merges a worker's branch into the task's integration branch, which lives in its own worktree
 * so the human's checkout is never touched. A conflicting merge is aborted and reported.
 */
export async function mergeIntoIntegration(projectRoot: string, taskId: string, branch: string): Promise<MergeResult> {
  const integrationBranch = `tacet/${slug(taskId)}`;
  const parent = join(projectRoot, ".tacet", "local", "worktrees");
  const cwd = join(parent, `${slug(taskId)}-integration`);
  if (!existsSync(cwd)) {
    await mkdir(parent, { recursive: true });
    await git(projectRoot, "worktree", "add", "-b", integrationBranch, cwd, "HEAD");
  }
  const before = await git(cwd, "rev-parse", "HEAD");
  try {
    await git(cwd, ...(await identity(cwd)), "merge", "--no-ff", "-m", `Merge ${branch} into ${integrationBranch}`, branch);
  } catch {
    const conflicts = (await git(cwd, "diff", "--name-only", "--diff-filter=U")).split("\n").filter(Boolean);
    await git(cwd, "merge", "--abort").catch(() => {});
    return { merged: false, integrationBranch, conflicts };
  }
  const files = (await git(cwd, "diff", "--name-only", before, "HEAD")).split("\n").filter(Boolean);
  return { merged: true, integrationBranch, files };
}
