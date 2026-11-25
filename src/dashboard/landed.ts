import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import type { Landing, WorkerInfo } from "../core/types.js";
import { slug } from "../git/worktree.js";

export type GitRun = (cwd: string, args: string[]) => Promise<{ code: number; stdout: string }>;

/** execFile("git", ["-C", cwd, ...args]). Never throws: a missing git or a failing command gives a non-zero code. */
export const runGit: GitRun = (cwd, args) =>
  new Promise((resolve) => {
    try {
      execFile("git", ["-C", cwd, ...args], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout: String(stdout ?? "") });
      });
    } catch {
      resolve({ code: 1, stdout: "" });
    }
  });

export type LandingWorker = Pick<WorkerInfo, "id" | "branch" | "baseCommit" | "cwd" | "isolated" | "workspaceRemoved">;

/** Answers "did this task's work reach the main checkout's current HEAD?" for many tasks per round. */
export class LandingChecker {
  /** "<tip>..<head>" to whether tip is an ancestor of head. Commits never change, so this is safe across rounds. */
  private readonly ancestry = new Map<string, boolean>();

  constructor(
    private readonly projectRoot: string,
    private readonly run: GitRun = runGit,
  ) {}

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
      const tips = await this.branchTips();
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
      if (w.isolated && !w.workspaceRemoved && existsSync(w.cwd)) {
        const status = await this.run(w.cwd, ["status", "--porcelain"]);
        if (status.code === 0 && status.stdout.trim()) dirty = true;
      }
      const tip = w.branch ? tips.get(w.branch) : undefined;
      if (tip && tip !== w.baseCommit) refs.push(tip);
    }
    const hasWork = dirty || refs.length > 0;
    const integration = tips.get(`tacet/${slug(task)}`);
    if (integration) refs.push(integration);
    if (dirty) return "unlanded";
    for (const tip of refs) if (!(await this.isAncestor(tip, head))) return "unlanded";
    return hasWork ? "landed" : "nothing";
  }

  private async isAncestor(tip: string, head: string): Promise<boolean> {
    const key = `${tip}..${head}`;
    const known = this.ancestry.get(key);
    if (known !== undefined) return known;
    const { code } = await this.run(this.projectRoot, ["merge-base", "--is-ancestor", tip, head]);
    this.ancestry.set(key, code === 0);
    return code === 0;
  }
}
