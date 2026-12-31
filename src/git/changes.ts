import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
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
function parseNumstat(output: string, branch: string, cap = MAX_CHANGED_FILES): Changes {
  const files = output
    .split("\0")
    .filter(Boolean)
    .map((record): ChangedFile => {
      const [added = "-", removed = "-", ...path] = record.split("\t");
      const binary = added === "-" || removed === "-";
      return { path: path.join("\t"), added: binary ? null : Number(added), removed: binary ? null : Number(removed) };
    });
  return { branch, files: files.slice(0, cap), truncated: files.length > cap };
}

const NUMSTAT = ["diff", "--numstat", "-z", "--no-renames"];

type Worker = { cwd: string; branch: string; taskId: string; baseCommit?: string };

/** The commit a worker's branch was created from. */
async function storedBase(projectRoot: string, worker: Worker): Promise<string> {
  if (worker.baseCommit) return worker.baseCommit;
  // Workers from before the base commit was stored: where the branch left the line it was started from.
  const integration = `refs/heads/tacet/${slug(worker.taskId)}`;
  const from = (await exists(projectRoot, integration)) ? integration : "HEAD";
  return (await git(projectRoot, ["merge-base", from, `refs/heads/${worker.branch}`])).trim();
}

/** Most first-parent commits of the integration branch looked at when moving a worker's base forward. */
const BASE_WALK_LIMIT = 300;

const isAncestor = (cwd: string, ancestor: string, of: string) =>
  git(cwd, ["merge-base", "--is-ancestor", ancestor, of]).then(
    () => true,
    () => false,
  );

/**
 * The commit a worker's own changes are measured from: the one place that decides it.
 * Normally the commit its branch was created from. But a worker may bring the task's integration branch into its own
 * branch (to build on merged work); what came in is other workers' work, not its own, so the base moves up to the
 * newest integration commit the worker has. The walk is first-parent so that, once the worker's own branch is merged,
 * the merge commit (which is not in the worker's history) is passed over and the worker keeps its own changes.
 * Any git failure leaves the stored base.
 */
export async function workerBase(projectRoot: string, worker: Worker): Promise<string> {
  const stored = await storedBase(projectRoot, worker);
  try {
    const integration = `refs/heads/tacet/${slug(worker.taskId)}`;
    const tip = (await git(projectRoot, ["rev-parse", "--verify", "--quiet", `${integration}^{commit}`]).catch(() => "")).trim();
    // Nothing to move to without an integration branch, or when it has not gone past the base.
    if (!tip || tip === stored || (await isAncestor(projectRoot, tip, stored))) return stored;
    const own = `refs/heads/${worker.branch}`;
    // The usual case, in one call: the worker never brought the integration branch in, so the two still meet at the base.
    if ((await git(projectRoot, ["merge-base", own, tip])).trim() === stored) return stored;
    const chain = (await git(projectRoot, ["rev-list", "--first-parent", "-n", String(BASE_WALK_LIMIT), `${stored}..${tip}`])).split(String.fromCharCode(10)).filter(Boolean);
    for (const commit of chain) {
      if (!(await isAncestor(projectRoot, commit, own))) continue;
      return (await isAncestor(projectRoot, stored, commit)) ? commit : stored;
    }
  } catch {
    // Fall through to the stored base.
  }
  return stored;
}

/** A file as it was at the commit a worker's own changes are measured from; undefined when it did not exist or git failed. */
export async function fileAtBase(projectRoot: string, worker: Worker, path: string): Promise<string | undefined> {
  try {
    const base = await workerBase(projectRoot, worker);
    return await git(projectRoot, ["show", `${base}:${path}`]);
  } catch {
    return undefined;
  }
}

/**
 * A file as it was at the worker's base, only when it is a regular file there: a folder, a symlink or a submodule gives undefined.
 * The base is worked out once. `path` is exactly what is asked for; `ls-tree` must name that very entry.
 */
export async function regularFileAtBase(projectRoot: string, worker: Worker, path: string): Promise<string | undefined> {
  try {
    const base = await workerBase(projectRoot, worker);
    const entries = (await git(projectRoot, ["ls-tree", "-z", base, "--", path])).split("\0").filter(Boolean);
    if (entries.length !== 1) return undefined;
    const [meta, name] = entries[0]!.split("\t");
    const [mode, type] = meta!.split(" ");
    if (name !== path || type !== "blob" || (mode !== "100644" && mode !== "100755")) return undefined;
    return await git(projectRoot, ["show", `${base}:${path}`]);
  } catch {
    return undefined;
  }
}

/**
 * Runs `use` with the worker's worktree staged into a throwaway index, so the worker's own index is left as it is.
 * `stage` limits what is staged; by default it is everything.
 */
async function withStaged<T>(worker: Worker, stage: string[], use: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const scratch = await mkdtemp(join(tmpdir(), "tacet-index-"));
  try {
    const index = join(scratch, "index");
    const real = (await git(worker.cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).trim();
    // Starting from the real index keeps its file-stat cache, so only changed files are read again.
    // The copy keeps the time of the original. Git trusts a file's size and time only when the file is older than the index,
    // and tells by the index file's own time: a copy stamped "now" would make a same-size edit from that same second look unchanged.
    await copyFile(real, index)
      .then(async () => {
        const { atime, mtime } = await stat(real);
        await utimes(index, atime, mtime);
      })
      .catch(() => {});
    const env = { ...process.env, GIT_INDEX_FILE: index };
    await git(worker.cwd, ["add", "-A", ...stage], env);
    return await use(env);
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * What a worker changed: its worktree as it is now, uncommitted and untracked files included,
 * against the commit its branch was created from.
 * The worktree is staged into a throwaway index, so the worker's own index is left as it is.
 */
export async function workerChanges(projectRoot: string, worker: Worker): Promise<Changes> {
  const base = await workerBase(projectRoot, worker);
  return withStaged(worker, [], async (env) => parseNumstat(await git(worker.cwd, [...NUMSTAT, "--cached", base], env), worker.branch));
}

export interface FileChange extends ChangedFile {
  status: "added" | "modified" | "deleted";
}

/**
 * Like `workerChanges`, but with what happened to each file and without the 50-file cut,
 * for the file list. Stops at `limit` files and says so.
 */
export async function workerFileChanges(projectRoot: string, worker: Worker, limit: number): Promise<{ files: FileChange[]; truncated: boolean }> {
  const base = await workerBase(projectRoot, worker);
  return withStaged(worker, [], async (env) => {
    // Both only read the throwaway index, so they run side by side.
    const [numstat, names] = await Promise.all([git(worker.cwd, [...NUMSTAT, "--cached", base], env), git(worker.cwd, ["diff", "--name-status", "-z", "--no-renames", "--cached", base], env)]);
    const numbers = new Map(parseNumstat(numstat, worker.branch, Infinity).files.map((f) => [f.path, f]));
    // `--name-status -z` is "S<NUL>path<NUL>" per file; with no renames it is always one path.
    const fields = names.split("\0").filter(Boolean);
    const files: FileChange[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const code = fields[i]!;
      const path = fields[i + 1]!;
      const counts = numbers.get(path);
      files.push({ path, added: counts?.added ?? null, removed: counts?.removed ?? null, status: code === "A" ? "added" : code === "D" ? "deleted" : "modified" });
    }
    return { files: files.slice(0, limit), truncated: files.length > limit };
  });
}

/** The unified diff of one path against the worker's base commit, staged the same way; empty when the path is unchanged or ignored. */
export async function workerFileDiff(projectRoot: string, worker: Worker, path: string): Promise<string> {
  const base = await workerBase(projectRoot, worker);
  // Literal, so a path with glob characters in it names that file and nothing else.
  const pathspec = [":(literal)" + path];
  // `git add` refuses an ignored path; an ignored file has no diff, which is the answer.
  return withStaged(worker, ["--", ...pathspec], (env) => git(worker.cwd, ["diff", "--cached", "--no-color", "--no-ext-diff", "--no-renames", base, "--", ...pathspec], env)).catch(() => "");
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
