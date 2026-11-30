import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { landMessage, type InProgress, type LandState, type OpenWorker } from "./land.js";
import { slug } from "./worktree.js";

const run = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", cwd, ...args], { windowsHide: true });
  return stdout.trim();
}

/** Runs git and reports what happened instead of throwing. A prompt would hang the gateway, so none is allowed. */
async function attempt(cwd: string, args: string[], extra: string[] = []): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await run("git", [...extra, "-C", cwd, ...args], {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code?: unknown; stdout?: string; stderr?: string; message?: string };
    return { code: typeof e.code === "number" ? e.code : -1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? e.message ?? "") };
  }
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

// ---- landing a task in the human's branch ----------------------------------------------------------------------
// This is the one place Tacet changes the human's checkout. What may be merged is decided in land.ts.

const NUL = String.fromCharCode(0);
const TAB = String.fromCharCode(9);

/** The files git keeps while an operation is under way, by operation. */
const IN_PROGRESS: Array<[InProgress, string]> = [
  ["merge", "MERGE_HEAD"],
  ["rebase", "rebase-merge"],
  ["rebase", "rebase-apply"],
  ["cherry-pick", "CHERRY_PICK_HEAD"],
  ["revert", "REVERT_HEAD"],
  ["bisect", "BISECT_LOG"],
];

/** Paths from `status --porcelain=v1 -z`. */
function statusPaths(porcelain: string): string[] {
  const records = porcelain.split(NUL).filter(Boolean);
  const paths: string[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]!;
    paths.push(record.slice(3));
    // A rename or copy is followed by the path it came from.
    if (record[0] === "R" || record[0] === "C" || record[1] === "R" || record[1] === "C") i += 1;
  }
  return paths;
}

/**
 * Reads the main checkout for the decision in land.ts. `openWorkers` is the gateway's knowledge, not git's.
 * Whatever git cannot answer reads as the cautious answer: it makes a refusal, never a merge.
 */
export async function landState(projectRoot: string, taskId: string, openWorkers: OpenWorker[]): Promise<LandState> {
  const integration = `tacet/${slug(taskId)}`;
  const hasCommits = (await attempt(projectRoot, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).code === 0;
  const symbolic = await attempt(projectRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = symbolic.code === 0 ? symbolic.stdout.trim() || undefined : undefined;

  let inProgress: InProgress | undefined;
  for (const [what, name] of IN_PROGRESS) {
    const where = await attempt(projectRoot, ["rev-parse", "--path-format=absolute", "--git-path", name]);
    if (where.code === 0 && existsSync(where.stdout.trim())) {
      inProgress = what;
      break;
    }
  }

  const tip = await attempt(projectRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${integration}^{commit}`]);
  const hasIntegration = tip.code === 0;
  const alreadyIn = hasIntegration && hasCommits && (await attempt(projectRoot, ["merge-base", "--is-ancestor", tip.stdout.trim(), "HEAD"])).code === 0;
  // Tracked files only: untracked ones do not refuse, unless the merge itself would overwrite one.
  const status = hasCommits ? await attempt(projectRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=no"]) : undefined;
  const dirtyTracked = !status ? [] : status.code === 0 ? statusPaths(status.stdout) : ["its state could not be read"];
  return { ...(branch ? { branch } : {}), hasCommits, ...(inProgress ? { inProgress } : {}), hasIntegration, alreadyIn, openWorkers, dirtyTracked };
}

/** The commit the task's integration branch is at; empty when it has none. */
export async function integrationTip(projectRoot: string, taskId: string): Promise<string> {
  return (await attempt(projectRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/tacet/${slug(taskId)}^{commit}`])).stdout.trim();
}

/** Where the task's work is relative to the human's checkout, for what task_merge says. */
export async function whereWorkIs(projectRoot: string, taskId: string): Promise<{ alreadyIn: boolean; branch?: string }> {
  const state = await landState(projectRoot, taskId, []);
  return { alreadyIn: state.alreadyIn, ...(state.branch ? { branch: state.branch } : {}) };
}

export interface LandChanges {
  files: number;
  added: number;
  removed: number;
}

/** What merging the task would bring: its integration branch against where it parted from HEAD. Undefined when git cannot say. */
export async function landChanges(projectRoot: string, taskId: string): Promise<LandChanges | undefined> {
  const out = await attempt(projectRoot, ["diff", "--numstat", "-z", "--no-renames", `HEAD...refs/heads/tacet/${slug(taskId)}`]);
  if (out.code !== 0) return undefined;
  const total: LandChanges = { files: 0, added: 0, removed: 0 };
  for (const record of out.stdout.split(NUL).filter(Boolean)) {
    const [added = "-", removed = "-"] = record.split(TAB);
    total.files += 1;
    total.added += Number(added) || 0;
    total.removed += Number(removed) || 0;
  }
  return total;
}

export type LandResult =
  | { landed: true; branch: string; sha: string }
  /** `restored` is false only if the folder could not be put back as it was, which the caller must say. */
  | { landed: false; branch: string; cause: "conflict" | "untracked" | "failed"; files: string[]; reason: string; restored: boolean };

/** What must be the same before and after a merge that failed: HEAD, and every changed or untracked path. */
async function snapshot(projectRoot: string): Promise<string> {
  const head = await attempt(projectRoot, ["rev-parse", "HEAD"]);
  const status = await attempt(projectRoot, ["status", "--porcelain=v1", "-z", "-uall"]);
  return `${head.stdout.trim()}${NUL}${status.stdout}`;
}

/** The files git names after "untracked working tree files would be overwritten by merge". */
function overwritten(text: string): string[] {
  const at = text.indexOf("would be overwritten");
  if (at < 0) return [];
  return text
    .slice(at)
    .split("\n")
    .slice(1)
    .filter((line) => /^\s/.test(line) && !/^\s*(Please|Aborting)/.test(line) && line.trim() !== "")
    .map((line) => line.trim());
}

/**
 * Merges the task's integration branch into the checked-out branch of the main checkout, always as a merge commit, so one task
 * is one commit to revert. The caller has decided that it may (decideLand); this runs git and nothing else. Any failure is
 * aborted and the folder is compared with how it was. It never pushes, and touches neither the integration branch nor its
 * worktree. Hooks in the human's repository run, as they would by hand.
 */
export async function landMerge(projectRoot: string, taskId: string, branch: string, title: string | undefined): Promise<LandResult> {
  const integration = `tacet/${slug(taskId)}`;
  const before = await snapshot(projectRoot);
  const merged = await attempt(projectRoot, ["merge", "--no-ff", "-m", landMessage(integration, title), integration], await identity(projectRoot));
  if (merged.code === 0) {
    const sha = (await attempt(projectRoot, ["rev-parse", "HEAD"])).stdout.trim();
    return { landed: true, branch, sha };
  }
  const unmerged = (await attempt(projectRoot, ["diff", "--name-only", "--diff-filter=U"])).stdout.split("\n").map((f) => f.trim()).filter(Boolean);
  const text = `${merged.stderr}\n${merged.stdout}`;
  const blocking = overwritten(text);
  const files = unmerged.length > 0 ? unmerged : blocking;
  // When git refused before starting there is nothing in progress, and abort has nothing to do.
  await attempt(projectRoot, ["merge", "--abort"]);
  const restored = (await snapshot(projectRoot)) === before;
  const reason = text.trim().split("\n").filter(Boolean).slice(-8).join("\n").slice(-800);
  return { landed: false, branch, cause: unmerged.length > 0 ? "conflict" : blocking.length > 0 ? "untracked" : "failed", files, reason, restored };
}
