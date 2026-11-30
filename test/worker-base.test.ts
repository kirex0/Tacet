/** What a worker changed is measured from one base, which moves up when the worker brings the task's merged work into its branch. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { workerBase, workerChanges, workerFileChanges, workerFileDiff } from "../src/git/changes.js";
import { mergeIntoIntegration } from "../src/git/merge.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
const write = (cwd: string, path: string, text: string) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
};
const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", message);
};

let root: string;
let repo: string;
let initial: string;
before(() => {
  root = mkdtempSync(join(tmpdir(), "tacet-base-"));
  repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  write(repo, "package.json", '{"name":"notes"}\n');
  write(repo, ".gitignore", ".tacet/\n");
  commit(repo, "Initial commit");
  initial = git(repo, "rev-parse", "HEAD");
});
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

let n = 0;
/** A worker the way Tacet makes one: its own branch and worktree, cut from HEAD, with that commit as its stored base. */
function newWorker(taskId: string) {
  const id = `w${++n}`;
  const branch = `tacet/${taskId}-${id}`;
  const cwd = join(root, id);
  git(repo, "worktree", "add", "-b", branch, cwd, "main");
  return { id, cwd, branch, taskId, baseCommit: git(repo, "rev-parse", "main") };
}
const paths = async (w: ReturnType<typeof newWorker>) => (await workerChanges(repo, w)).files.map((f) => f.path).sort();

test("the page worker is shown only its own file once it has the API worker's merged work, before and after it is merged", async () => {
  const task = "notes-app";
  const api = newWorker(task);
  const page = newWorker(task);
  const own = ["package.json", "server.js", "test/api.test.js"];

  write(api.cwd, "server.js", "// api\n");
  write(api.cwd, "test/api.test.js", "// test\n");
  write(api.cwd, "package.json", '{"name":"notes","scripts":{"test":"node --test"}}\n');
  commit(api.cwd, "API");
  assert.equal((await mergeIntoIntegration(repo, task, api.branch)).merged, true);

  // The page worker has not looked at the integration branch: its base is where it started.
  write(page.cwd, "public/index.html", "<h1>notes</h1>\n");
  assert.equal(await workerBase(repo, page), initial);
  assert.deepEqual(await paths(page), ["public/index.html"]);

  // It brings the integration branch in, then commits its page.
  git(page.cwd, "merge", `tacet/${task}`);
  const integrationTip = git(repo, "rev-parse", `refs/heads/tacet/${task}`);
  assert.equal(await workerBase(repo, page), integrationTip);
  assert.deepEqual(await paths(page), ["public/index.html"], "uncommitted");
  commit(page.cwd, "Page");
  assert.deepEqual(await paths(page), ["public/index.html"], "committed");
  const listed = await workerFileChanges(repo, page, 100);
  assert.deepEqual(listed.files.map((f) => [f.path, f.status]), [["public/index.html", "added"]]);
  assert.match(await workerFileDiff(repo, page, "public/index.html"), /\+<h1>notes<\/h1>/);
  assert.equal(await workerFileDiff(repo, page, "server.js"), "", "the API worker's file is not this worker's change");

  // Its own work is merged: the merge commit is not in its history, so it keeps its change.
  assert.equal((await mergeIntoIntegration(repo, task, page.branch)).merged, true);
  assert.equal(await workerBase(repo, page), integrationTip);
  assert.deepEqual(await paths(page), ["public/index.html"], "merged");
  assert.match(await workerFileDiff(repo, page, "public/index.html"), /\+<h1>notes<\/h1>/);

  // The API worker never moved: its base is where it started, before and after both merges.
  assert.equal(await workerBase(repo, api), initial);
  assert.deepEqual(await paths(api), own);
});

test("with no integration branch, or one the worker never brought in, the base is the stored one", async () => {
  const lone = newWorker("no-integration");
  write(lone.cwd, "a.txt", "a\n");
  assert.equal(await workerBase(repo, lone), initial);
  assert.deepEqual(await paths(lone), ["a.txt"]);

  const task = "other-app";
  const first = newWorker(task);
  const second = newWorker(task);
  write(first.cwd, "one.txt", "1\n");
  commit(first.cwd, "one");
  await mergeIntoIntegration(repo, task, first.branch);
  write(second.cwd, "two.txt", "2\n");
  commit(second.cwd, "two");
  assert.equal(await workerBase(repo, second), initial);
  assert.deepEqual(await paths(second), ["two.txt"]);
  await mergeIntoIntegration(repo, task, second.branch);
  assert.equal(await workerBase(repo, second), initial);
  assert.deepEqual(await paths(second), ["two.txt"]);
});

test("a git failure leaves the stored base", async () => {
  const w = newWorker("broken");
  git(repo, "branch", "tacet/broken", "main");
  assert.equal(await workerBase(repo, { ...w, branch: "tacet/no-such-branch" }), w.baseCommit);
  assert.equal(await workerBase(join(root, "not-a-repo"), w), w.baseCommit);
});
