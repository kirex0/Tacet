import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { slug } from "./worktree.js";

const run = promisify(execFile);

export interface ChangedFile {
  path: string;
  /** Lines added and removed; both null for a binary file. */
  added: number | null;
  removed: number | null;
}

export interface Changes {
  branch: string;
  files: ChangedFile[];
  /** True when there were more files than are listed. */
  truncated: boolean;
}

/** Most files one summary lists. */
export const MAX_CHANGED_FILES = 50;

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await run("git", ["-C", cwd, ...args], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, env });
  return stdout;
}

const exists = (cwd: string, ref: string) =>
  git(cwd, ["rev-parse", "--verify", "--quiet", ref]).then(
    () => true,
    () => false,
  );

/** Reads `git diff --numstat -z --no-renames` output: one "added<TAB>removed<TAB>path" record per file. */
function parseNumstat(output: string, branch: string): Changes {
  const files = output
    .split("\0")
    .filter(Boolean)
    .map((record): ChangedFile => {
      const [added = "-", removed = "-", ...path] = record.split("\t");
      const binary = added === "-" || removed === "-";
      return { path: path.join("\t"), added: binary ? null : Number(added), removed: binary ? null : Number(removed) };
    });
  return { branch, files: files.slice(0, MAX_CHANGED_FILES), truncated: files.length > MAX_CHANGED_FILES };
}

const NUMSTAT = ["diff", "--numstat", "-z", "--no-renames"];

/**
 * What a worker changed: its worktree as it is now, uncommitted and untracked files included,
 * against the commit its branch was created from.
 * The worktree is staged into a throwaway index, so the worker's own index is left as it is.
 */
export async function workerChanges(projectRoot: string, worker: { cwd: string; branch: string; taskId: string; baseCommit?: string }): Promise<Changes> {
  let base = worker.baseCommit;
  if (!base) {
    // Workers from before the base commit was stored: where the branch left the line it was started from.
    const integration = `refs/heads/tacet/${slug(worker.taskId)}`;
    const from = (await exists(projectRoot, integration)) ? integration : "HEAD";
    base = (await git(projectRoot, ["merge-base", from, `refs/heads/${worker.branch}`])).trim();
  }
  const scratch = await mkdtemp(join(tmpdir(), "tacet-index-"));
  try {
    const index = join(scratch, "index");
    const real = (await git(worker.cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).trim();
    // Starting from the real index keeps its file-stat cache, so only changed files are read again.
    await copyFile(real, index).catch(() => {});
    const env = { ...process.env, GIT_INDEX_FILE: index };
    await git(worker.cwd, ["add", "-A"], env);
    return parseNumstat(await git(worker.cwd, [...NUMSTAT, "--cached", base], env), worker.branch);
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * What a task's merged work changed: its integration branch against the project's HEAD,
 * measured from where the two parted so later commits on HEAD do not show up as removals.
 * Returns undefined when the task has no integration branch yet.
 */
export async function taskChanges(projectRoot: string, taskId: string): Promise<Changes | undefined> {
  const branch = `tacet/${slug(taskId)}`;
  if (!(await exists(projectRoot, `refs/heads/${branch}`))) return undefined;
  return parseNumstat(await git(projectRoot, [...NUMSTAT, `HEAD...refs/heads/${branch}`]), branch);
}
