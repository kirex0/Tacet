import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import type { Landing, WorkerInfo } from "../core/types.js";
import { isOwnWorktree, slug } from "../git/worktree.js";

/** `code` is git's exit code, or -1 when git could not be run or did not finish in time. */
export type GitRun = (cwd: string, args: string[]) => Promise<{ code: number; stdout: string }>;

const GIT_TIMEOUT_MS = 10_000;

/**
 * execFile("git", ["-C", cwd, ...args]). Never throws: a failing command gives git's code, and a missing git, a timeout
 * or too much output gives -1. Optional locks are off: `git status` would otherwise refresh a worker's own index,
 * taking its index.lock while the agent or the gateway commits there, and a worker's index is not ours to write.
 */
export const runGit: GitRun = (cwd, args) =>
  new Promise((resolve) => {
    try {
      const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
      execFile("git", ["-C", cwd, ...args], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, env, timeout: GIT_TIMEOUT_MS }, (error, stdout) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        resolve({ code, stdout: String(stdout ?? "") });
      });
    } catch {
      resolve({ code: -1, stdout: "" });
    }
  });

export type LandingWorker = Pick<WorkerInfo, "id" | "branch" | "baseCommit" | "cwd" | "isolated" | "workspaceRemoved" | "state" | "merged" | "endedAt">;

const OPEN = new Set<WorkerInfo["state"]>(["starting", "running", "idle"]);
/** A closed worker's worktree changes only by hand, so it is looked at again at most this often. */
const CLOSED_RECHECK_MS = 60_000;

/** Answers "did this task's work reach the main checkout's current HEAD?" for many tasks per round. */
export class LandingChecker {
  /** "<tip>..<head>" to whether tip is an ancestor of head, as git answered. Dropped when HEAD moves. */
  private readonly ancestry = new Map<string, boolean>();
  private head?: string;
  /** What the last round saw of the main checkout: which integration branches exist, and the branch it is on. */
  private seen: { integration: ReadonlySet<string>; branch?: string } = { integration: new Set() };
  /** Per closed worker: whether its worktree held uncommitted changes, when that was looked at, and the end it was looked at for. */
  private readonly dirty = new Map<string, { dirty: boolean; at: number; endedAt?: string }>();

  constructor(
    private readonly projectRoot: string,
    private readonly run: GitRun = runGit,
    private readonly now: () => number = Date.now,
  ) {}

  /** Where a task could be landed, as of the last round. */
  get landTargets(): { integration: ReadonlySet<string>; branch?: string } {
    return this.seen;
  }

  /** One round for many tasks. Never throws. */
  async checkAll(tasks: ReadonlyMap<string, LandingWorker[]>): Promise<Map<string, Landing>> {
    const result = new Map<string, Landing>();
    try {
      const head = await this.run(this.projectRoot, ["rev-parse", "HEAD"]);
      const headSha = head.stdout.trim();
      if (head.code !== 0 || !headSha) {
        for (const id of tasks.keys()) result.set(id, "nothing");
        return result;
      }
      if (headSha !== this.head) {
        this.ancestry.clear();
        this.head = headSha;
      }
      const tips = await this.branchTips();
      const branch = await this.run(this.projectRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
      this.seen = { integration: new Set(tips.keys()), ...(branch.code === 0 && branch.stdout.trim() ? { branch: branch.stdout.trim() } : {}) };
      for (const [id, workers] of tasks) result.set(id, await this.one(id, workers, tips, headSha));
    } catch {
      for (const id of tasks.keys()) if (!result.has(id)) result.set(id, "nothing");
    }
    return result;
  }

  private async branchTips(): Promise<Map<string, string>> {
    const tips = new Map<string, string>();
    const out = await this.run(this.projectRoot, ["for-each-ref", "--format=%(refname:short)%09%(objectname)", "refs/heads/tacet/"]);
    if (out.code !== 0) return tips;
    for (const line of out.stdout.split("\n")) {
      const [name, sha] = line.trim().split("\t");
      if (name && sha) tips.set(name, sha);
    }
    return tips;
  }

  private async one(task: string, workers: LandingWorker[], tips: Map<string, string>, head: string): Promise<Landing> {
    let dirty = false;
    const refs: string[] = [];
    for (const w of workers) {
      if (await this.isDirty(w)) dirty = true;
      const tip = w.branch ? tips.get(w.branch) : undefined;
      if (tip && tip !== w.baseCommit) refs.push(tip);
    }
    // A worker merged into the integration branch may have had its worktree and branch removed since: the branch holds its work.
    const integration = tips.get(`tacet/${slug(task)}`);
    const hasWork = dirty || refs.length > 0 || (integration !== undefined && workers.some((w) => w.merged));
    if (integration) refs.push(integration);
    if (dirty) return "unlanded";
    for (const tip of refs) if (!(await this.isAncestor(tip, head))) return "unlanded";
    return hasWork ? "landed" : "nothing";
  }

  /**
   * Whether a closed worker's kept worktree holds uncommitted changes. An open worker's is never looked at: its task is
   * active whatever it holds, and its index is busy.
   */
  private async isDirty(w: LandingWorker): Promise<boolean> {
    if (OPEN.has(w.state)) {
      this.dirty.delete(w.id);
      return false;
    }
    if (!w.isolated || w.workspaceRemoved || !existsSync(w.cwd)) return false;
    const known = this.dirty.get(w.id);
    const now = this.now();
    if (known && known.endedAt === w.endedAt && now - known.at < CLOSED_RECHECK_MS) return known.dirty;
    // A folder left behind after its worktree was removed makes git answer for the project around it, whose untracked files are not this worker's.
    let dirty = false;
    if (await isOwnWorktree(w.cwd, this.run)) {
      const status = await this.run(w.cwd, ["status", "--porcelain"]);
      if (status.code !== 0) return false;
      dirty = status.stdout.trim() !== "";
    }
    this.dirty.set(w.id, { dirty, at: now, endedAt: w.endedAt });
    return dirty;
  }

  private async isAncestor(tip: string, head: string): Promise<boolean> {
    const key = `${tip}..${head}`;
    const known = this.ancestry.get(key);
    if (known !== undefined) return known;
    const { code } = await this.run(this.projectRoot, ["merge-base", "--is-ancestor", tip, head]);
    // Only git's own answer is kept; a call that could not run says nothing about the commits.
    if (code === 0 || code === 1) this.ancestry.set(key, code === 0);
    return code === 0;
  }
}
