/** Landing checks: did a task's work reach the main checkout's current HEAD? Real repositories, real git. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, test } from "node:test";
import { LandingChecker, runGit, type GitRun, type LandingWorker } from "../src/dashboard/landed.js";
import { commitAll, mergeIntoIntegration } from "../src/git/merge.js";
import { prepareWorkspace, removeIfUntouched, slug } from "../src/git/worktree.js";

const ident = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...ident, ...args], { encoding: "utf8" }).trim();

let tmp: string;
let repo: string;
let base: string;
let n = 0;

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "tacet-landed-"));
  repo = join(tmp, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "first");
  base = git(repo, "rev-parse", "HEAD");
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A closed worker's branch in its own worktree, started at `base`. */
function worker(name: string, extra: Partial<LandingWorker> = {}): LandingWorker {
  const cwd = join(tmp, `wt-${name}-${n++}`);
  git(repo, "worktree", "add", "-q", "-b", `tacet/${name}`, cwd, base);
  return { id: name, branch: `tacet/${name}`, baseCommit: base, cwd, isolated: true, state: "stopped", ...extra };
}
function commit(cwd: string, file: string) {
  writeFileSync(join(cwd, file), file);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", file);
}
const check = async (task: string, workers: LandingWorker[], root = repo) =>
  (await new LandingChecker(root).checkAll(new Map([[task, workers]]))).get(task);
/** Runs real git and records the subcommand of every call. */
function counting(calls: string[]): GitRun {
  return (cwd, args) => (calls.push(args[0] ?? ""), runGit(cwd, args));
}
const count = (calls: string[], name: string) => calls.filter((c) => c === name).length;

test("a worker branch merged into HEAD is landed", async () => {
  const w = worker("merged");
  commit(w.cwd, "merged.txt");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "tacet/merged");
  assert.equal(await check("t-merged", [w]), "landed");
});

test("a worker branch with commits that are not in HEAD is unlanded", async () => {
  const w = worker("ahead");
  commit(w.cwd, "ahead.txt");
  assert.equal(await check("t-ahead", [w]), "unlanded");
});

test("uncommitted changes in a closed worker's kept worktree are unlanded", async () => {
  const w = worker("dirty");
  writeFileSync(join(w.cwd, "wip.txt"), "wip");
  assert.equal(await check("t-dirty", [w]), "unlanded");
});

test("a branch with no commits of its own and a clean worktree is nothing", async () => {
  const w = worker("idle");
  assert.equal(await check("t-idle", [w]), "nothing");
});

test("a removed workspace is nothing", async () => {
  const w = worker("gone");
  git(repo, "worktree", "remove", "--force", w.cwd);
  git(repo, "branch", "-D", "tacet/gone");
  assert.equal(await check("t-gone", [{ ...w, workspaceRemoved: true }]), "nothing");
});

test("an integration branch tacet/<slug> with commits not in HEAD is unlanded", async () => {
  const dir = join(tmp, "integration");
  git(repo, "worktree", "add", "-q", "-b", "tacet/pay-12", dir, base);
  commit(dir, "pay.txt");
  assert.equal(await check("PAY 12", []), "unlanded");
});

test("an integration branch in HEAD is nothing when none of the task's workers was merged into it", async () => {
  const dir = join(tmp, "integration-unmerged");
  git(repo, "worktree", "add", "-q", "-b", "tacet/inv-3", dir, base);
  commit(dir, "inv.txt");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge inv", "tacet/inv-3");
  assert.equal(await check("INV 3", []), "nothing");
});

test("merging it yourself: a worker merged into tacet/<task>, its worktree removed, is unlanded until tacet/<task> is in HEAD, then landed", async () => {
  const root = join(tmp, "flow");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, ".gitignore"), ".tacet/\n");
  writeFileSync(join(root, "app.ts"), "export const app = 1;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");

  const task = "FLOW-7 retry";
  const ws = await prepareWorkspace(root, task, "a1b2c3d4");
  assert.ok(ws.isolated && ws.branch && ws.baseCommit);
  writeFileSync(join(ws.cwd, "retry.ts"), "export const retry = 3;\n");
  assert.equal(await commitAll(ws.cwd, "retry"), true);
  const merged = await mergeIntoIntegration(root, task, ws.branch);
  assert.equal(merged.merged, true);
  assert.equal(await removeIfUntouched(root, ws.cwd, ws.branch), true);

  const w: LandingWorker = { id: "a1b2c3d4", branch: ws.branch, baseCommit: ws.baseCommit, cwd: ws.cwd, isolated: true, workspaceRemoved: true, merged: true, state: "stopped" };
  assert.equal(await check(task, [w], root), "unlanded");
  git(root, "merge", "-q", "--no-ff", "-m", "merge it yourself", `tacet/${slug(task)}`);
  assert.equal(await check(task, [w], root), "landed");
});

test("a folder that is not a git repository is nothing, not an error", async () => {
  const plain = join(tmp, "plain");
  mkdirSync(plain);
  assert.equal(await check("t", [{ id: "w", branch: "tacet/w", baseCommit: base, cwd: plain, isolated: true, state: "stopped" }], plain), "nothing");
});

test("a repository with no commits is nothing", async () => {
  const empty = join(tmp, "empty");
  mkdirSync(empty);
  git(empty, "init", "-q", "-b", "main");
  assert.equal(await check("t", [], empty), "nothing");
});

test("a second round with the same tips runs no merge-base, and no status for a closed worker", async () => {
  const w = worker("cached");
  commit(w.cwd, "cached.txt");
  const calls: string[] = [];
  const checker = new LandingChecker(repo, counting(calls));
  const tasks = new Map([["t-cached", [w]]]);
  assert.equal((await checker.checkAll(tasks)).get("t-cached"), "unlanded");
  assert.equal(count(calls, "status"), 1);
  calls.length = 0;
  assert.equal((await checker.checkAll(tasks)).get("t-cached"), "unlanded");
  assert.equal(count(calls, "merge-base"), 0);
  assert.equal(count(calls, "status"), 0);
  assert.equal(count(calls, "rev-parse"), 1);
  assert.equal(count(calls, "for-each-ref"), 1);
});

test("a closed worker's worktree is looked at again after a minute, or as soon as it ends again", async () => {
  const w = worker("later");
  const calls: string[] = [];
  let now = 1_000_000;
  const checker = new LandingChecker(repo, counting(calls), () => now);
  const round = async (lw: LandingWorker) => (await checker.checkAll(new Map([["t-later", [lw]]]))).get("t-later");
  assert.equal(await round(w), "nothing");
  writeFileSync(join(w.cwd, "late.txt"), "late");
  now += 59_000;
  assert.equal(await round(w), "nothing", "within the minute the earlier look stands");
  now += 2_000;
  assert.equal(await round(w), "unlanded");
  assert.equal(count(calls, "status"), 2);
  assert.equal(await round({ ...w, endedAt: "2026-11-25T12:00:00.000Z" }), "unlanded");
  assert.equal(count(calls, "status"), 3, "a worker that ended again is looked at again");
});

test("an open worker's worktree is never given to git status: its task is active whatever it holds", async () => {
  for (const state of ["starting", "running", "idle"] as const) {
    const w = worker(`open-${state}`, { state });
    writeFileSync(join(w.cwd, "wip.txt"), "wip");
    const calls: string[] = [];
    await new LandingChecker(repo, counting(calls)).checkAll(new Map([[`t-open-${state}`, [w]]]));
    assert.equal(count(calls, "status"), 0, state);
  }
});

test("runGit turns off git's optional locks, so a worker's index is never locked by a look", async () => {
  const { code, stdout } = await runGit(repo, ["-c", 'alias.optional-locks=!echo "[$GIT_OPTIONAL_LOCKS]"', "optional-locks"]);
  assert.equal(code, 0);
  assert.equal(stdout.trim(), "[0]");
});

test("runGit gives a distinct code when git cannot be run", async () => {
  const path = process.env.PATH;
  process.env.PATH = join(tmp, "no-such-dir");
  try {
    const { code } = await runGit(repo, ["rev-parse", "HEAD"]);
    assert.equal(code, -1);
  } finally {
    process.env.PATH = path;
  }
});

/** A fake git: HEAD is whatever `head` holds, one task branch, and merge-base answers from `answer`. */
function fake(state: { head: string; answer: () => number }, calls: string[]): GitRun {
  return async (_cwd, args) => {
    calls.push(args[0] ?? "");
    if (args[0] === "rev-parse") return { code: 0, stdout: `${state.head}\n` };
    if (args[0] === "for-each-ref") return { code: 0, stdout: "tacet/f\tbbbb\n" };
    if (args[0] === "merge-base") return { code: state.answer(), stdout: "" };
    return { code: 0, stdout: "" };
  };
}
const fakeTasks = new Map([["t-f", [{ id: "f", branch: "tacet/f", baseCommit: "aaaa", cwd: "/nowhere", isolated: true, state: "stopped" } as LandingWorker]]]);

test("a merge-base that could not run is not remembered as an answer", async () => {
  const calls: string[] = [];
  let answer = -1;
  const checker = new LandingChecker("/x", fake({ head: "h1", answer: () => answer }, calls));
  assert.equal((await checker.checkAll(fakeTasks)).get("t-f"), "unlanded");
  answer = 0;
  assert.equal((await checker.checkAll(fakeTasks)).get("t-f"), "landed");
  assert.equal(count(calls, "merge-base"), 2);
  assert.equal((await checker.checkAll(fakeTasks)).get("t-f"), "landed");
  assert.equal(count(calls, "merge-base"), 2, "git's own answer is remembered");
});

test("the remembered answers are dropped when HEAD moves", async () => {
  const calls: string[] = [];
  const state = { head: "h1", answer: () => 0 };
  const checker = new LandingChecker("/x", fake(state, calls));
  await checker.checkAll(fakeTasks);
  state.head = "h2";
  await checker.checkAll(fakeTasks);
  state.head = "h1";
  await checker.checkAll(fakeTasks);
  assert.equal(count(calls, "merge-base"), 3, "h1's answer went when HEAD moved to h2");
});

test("an empty folder left where a worktree was is not dirty, even though the project around it has untracked files", async () => {
  const root = join(tmp, "leftover");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  const sha = git(root, "rev-parse", "HEAD");
  // Untracked, as an unignored .tacet/ is: this is what git would report for the folder if it answered for the project.
  const folder = join(root, ".tacet", "local", "worktrees", "power-19abe301");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(root, ".tacet", "config.json"), "{}");
  assert.match(git(folder, "status", "--porcelain"), /\.tacet/, "git answers for the project around the folder");
  git(root, "branch", "tacet/power-19abe301", sha);
  const w: LandingWorker = { id: "19abe301", branch: "tacet/power-19abe301", baseCommit: sha, cwd: folder, isolated: true, merged: true, state: "stopped" };
  assert.equal(await check("power", [w], root), "nothing");
});

test("a real worktree's own changes still count when its folder is written another way", async () => {
  const w = worker("samepath");
  writeFileSync(join(w.cwd, "wip.txt"), "wip");
  // Windows paths are case-insensitive; elsewhere only the dotted form is the same folder.
  const other = process.platform === "win32" ? w.cwd.toUpperCase() : join(w.cwd, "..", basename(w.cwd));
  assert.equal(await check("t-samepath", [{ ...w, cwd: other }]), "unlanded");
});
