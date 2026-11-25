/** Landing checks: did a task's work reach the main checkout's current HEAD? Real repositories, real git. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { LandingChecker, runGit, type GitRun, type LandingWorker } from "../src/dashboard/landed.js";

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

/** A worker branch in its own worktree, started at `base`. */
function worker(name: string): LandingWorker {
  const cwd = join(tmp, `wt-${name}-${n++}`);
  git(repo, "worktree", "add", "-q", "-b", `tacet/${name}`, cwd, base);
  return { id: name, branch: `tacet/${name}`, baseCommit: base, cwd, isolated: true };
}
function commit(cwd: string, file: string) {
  writeFileSync(join(cwd, file), file);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", file);
}
const check = async (task: string, workers: LandingWorker[], root = repo) =>
  (await new LandingChecker(root).checkAll(new Map([[task, workers]]))).get(task);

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

test("uncommitted changes in a live worktree are unlanded", async () => {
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

test("a folder that is not a git repository is nothing, not an error", async () => {
  const plain = join(tmp, "plain");
  mkdirSync(plain);
  assert.equal(await check("t", [{ id: "w", branch: "tacet/w", baseCommit: base, cwd: plain, isolated: true }], plain), "nothing");
});

test("a repository with no commits is nothing", async () => {
  const empty = join(tmp, "empty");
  mkdirSync(empty);
  git(empty, "init", "-q", "-b", "main");
  assert.equal(await check("t", [], empty), "nothing");
});

test("a second round with the same tips runs no merge-base", async () => {
  const w = worker("cached");
  commit(w.cwd, "cached.txt");
  const calls: string[] = [];
  const counting: GitRun = (cwd, args) => (calls.push(args[0] ?? ""), runGit(cwd, args));
  const checker = new LandingChecker(repo, counting);
  const tasks = new Map([["t-cached", [w]]]);
  assert.equal((await checker.checkAll(tasks)).get("t-cached"), "unlanded");
  calls.length = 0;
  assert.equal((await checker.checkAll(tasks)).get("t-cached"), "unlanded");
  const count = (name: string) => calls.filter((c) => c === name).length;
  assert.equal(count("merge-base"), 0);
  assert.equal(count("rev-parse"), 1);
  assert.equal(count("for-each-ref"), 1);
});
