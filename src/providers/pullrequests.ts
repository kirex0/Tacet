import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface PullRequestCheck {
  name: string;
  state: "pending" | "passed" | "failed";
  url?: string;
}

export interface PullRequestComment {
  id: string;
  author: string;
  body: string;
  /** Set for a comment on a line of the diff. */
  path?: string;
  line?: number;
  /** For a review: APPROVED, CHANGES_REQUESTED or COMMENTED. */
  verdict?: string;
}

export interface PullRequestStatus {
  state: "open" | "merged" | "closed";
  headSha: string;
  checks: PullRequestCheck[];
  comments: PullRequestComment[];
}

/**
 * Where pull requests live. The gateway only pushes a branch, opens a pull request for it and reads its state;
 * anything that can do those three things can stand in for GitHub.
 */
export interface PullRequestProvider {
  readonly name: string;
  /** Publishes a local branch to the remote. */
  push(projectRoot: string, branch: string, remote: string): Promise<void>;
  open(projectRoot: string, request: { branch: string; base?: string; title: string; body: string; draft: boolean }): Promise<{ number: number; url: string }>;
  status(projectRoot: string, number: number): Promise<PullRequestStatus>;
  /** The end of the log of a failed check, when the provider can get it. */
  failureLog?(projectRoot: string, check: PullRequestCheck): Promise<string | undefined>;
}

/** GitHub, through the `gh` command the human has already signed in to. Tacet holds no token of its own. */
export class GhPullRequests implements PullRequestProvider {
  readonly name = "github";

  private async gh(cwd: string, args: string[]): Promise<string> {
    try {
      const { stdout } = await run("gh", args, { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
      return stdout;
    } catch (error) {
      const e = error as NodeJS.ErrnoException & { stderr?: string };
      if (e.code === "ENOENT") throw new Error("the GitHub CLI (gh) is not installed. Install it from https://cli.github.com and run `gh auth login`.");
      throw new Error((e.stderr || e.message).trim().split("\n").slice(-3).join(" "));
    }
  }

  async push(projectRoot: string, branch: string, remote: string): Promise<void> {
    try {
      await run("git", ["-C", projectRoot, "push", "--set-upstream", remote, branch], { windowsHide: true });
    } catch (error) {
      const e = error as { stderr?: string; message: string };
      throw new Error(`could not push ${branch} to ${remote}: ${(e.stderr || e.message).trim().split("\n").slice(-2).join(" ")}`);
    }
  }

  async open(projectRoot: string, request: { branch: string; base?: string; title: string; body: string; draft: boolean }): Promise<{ number: number; url: string }> {
    const args = ["pr", "create", "--head", request.branch, "--title", request.title, "--body", request.body];
    if (request.base) args.push("--base", request.base);
    if (request.draft) args.push("--draft");
    const out = await this.gh(projectRoot, args);
    // `gh pr create` prints the new pull request's address as its last line.
    const url = /https?:\/\/\S+\/pull\/(\d+)/.exec(out);
    if (!url) throw new Error(`gh did not report the pull request it created: ${out.trim().slice(-200)}`);
    return { number: Number(url[1]), url: url[0] };
  }

  async status(projectRoot: string, number: number): Promise<PullRequestStatus> {
    const view = JSON.parse(await this.gh(projectRoot, ["pr", "view", String(number), "--json", "state,headRefOid,statusCheckRollup,reviews,comments"])) as {
      state: string;
      headRefOid: string;
      statusCheckRollup?: Array<Record<string, string | undefined>>;
      reviews?: Array<{ id: string; author?: { login?: string }; body?: string; state?: string }>;
      comments?: Array<{ id: string; author?: { login?: string }; body?: string }>;
    };
    const checks = (view.statusCheckRollup ?? []).map((c): PullRequestCheck => {
      // A check run reports status and conclusion; a commit status reports one state.
      const outcome = (c.conclusion || c.state || "").toUpperCase();
      const finished = c.__typename === "StatusContext" ? outcome !== "PENDING" && outcome !== "EXPECTED" : (c.status ?? "").toUpperCase() === "COMPLETED";
      const passed = ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(outcome);
      return { name: c.name ?? c.context ?? "check", state: !finished ? "pending" : passed ? "passed" : "failed", url: c.detailsUrl ?? c.targetUrl };
    });
    const comments: PullRequestComment[] = [
      ...(view.reviews ?? [])
        // An approval with nothing written is a state, not something to act on.
        .filter((r) => (r.body ?? "").trim() || r.state === "CHANGES_REQUESTED")
        .map((r) => ({ id: `review:${r.id}`, author: r.author?.login ?? "someone", body: (r.body ?? "").trim(), verdict: r.state })),
      ...(view.comments ?? []).map((c) => ({ id: `comment:${c.id}`, author: c.author?.login ?? "someone", body: (c.body ?? "").trim() })),
    ];
    // Comments on lines of the diff are not part of `gh pr view`.
    try {
      const inline = JSON.parse(await this.gh(projectRoot, ["api", `repos/{owner}/{repo}/pulls/${number}/comments`, "--paginate"])) as Array<{
        id: number;
        user?: { login?: string };
        body?: string;
        path?: string;
        line?: number | null;
      }>;
      for (const c of inline) comments.push({ id: `line:${c.id}`, author: c.user?.login ?? "someone", body: (c.body ?? "").trim(), path: c.path, line: c.line ?? undefined });
    } catch {
      // The rest of the status is still worth having.
    }
    const state = view.state.toUpperCase();
    return { state: state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : "open", headSha: view.headRefOid, checks, comments };
  }

  async failureLog(projectRoot: string, check: PullRequestCheck): Promise<string | undefined> {
    const runId = /\/actions\/runs\/(\d+)/.exec(check.url ?? "")?.[1];
    if (!runId) return undefined;
    try {
      const log = await this.gh(projectRoot, ["run", "view", runId, "--log-failed"]);
      return log.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trim().slice(-2500) || undefined;
    } catch {
      return undefined;
    }
  }
}
