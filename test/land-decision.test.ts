/**
 * Landing a task in the human's branch, the parts that need no git: when it is refused, what the card says, and what the
 * conductor is told about where work is.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONDUCTOR_BRIEF } from "../src/conductor/briefs.js";
import { decideLand, landCardBody, landCardTitle, landMergeLabel, landMessage, whereItIs, type LandState } from "../src/git/land.js";

/** A state in which landing is allowed. */
const clean = (over: Partial<LandState> = {}): LandState => ({
  branch: "master",
  hasCommits: true,
  hasIntegration: true,
  alreadyIn: false,
  openWorkers: [],
  dirtyTracked: [],
  ...over,
});
const refusal = (over: Partial<LandState>): string => {
  const decision = decideLand("notes-app", clean(over));
  assert.equal(decision.go, false);
  return decision.go ? "" : decision.reason;
};

test("a clean checkout on a branch with a task that has an integration branch may be landed", () => {
  assert.deepEqual(decideLand("notes-app", clean()), { go: true, branch: "master" });
});

test("a detached HEAD, an operation in progress, no integration branch and an unborn branch each refuse, in words", () => {
  assert.equal(refusal({ branch: undefined }), "Your project folder is not on a branch (HEAD is detached). Check out a branch first.");
  assert.equal(refusal({ hasCommits: false, branch: "master" }), "Your project folder has no commits yet, so there is nothing to merge into.");
  for (const what of ["merge", "rebase", "cherry-pick", "revert", "bisect"] as const) {
    assert.equal(refusal({ inProgress: what }), `Your project folder is in the middle of a ${what}. Finish it or abort it first.`);
  }
  assert.equal(refusal({ hasIntegration: false }), "notes-app has no integration branch yet; merge its workers' branches with task_merge first.");
});

test("a task already in the branch says so, in its own words", () => {
  assert.equal(refusal({ alreadyIn: true }), "notes-app is already in master.");
});

test("a worker in the middle of a turn blocks whatever its worktree holds, and is named before idle ones", () => {
  assert.equal(refusal({ openWorkers: [{ id: "w5", label: "API", working: true }] }), "Worker w5 (API) is still working on notes-app. Wait for it to finish, or stop it first.");
  assert.equal(
    refusal({ openWorkers: [{ id: "w3", label: "Page" }, { id: "w5", working: true }, { id: "w6", working: true }] }),
    "Workers w5, w6 are still working on notes-app. Wait for them to finish, or stop them first.",
  );
});

test("an open worker with unmerged changes is named, with its label when it has one", () => {
  assert.equal(refusal({ openWorkers: [{ id: "w3", label: "Page" }] }), "Worker w3 (Page) is still open on notes-app with changes that are not merged yet. Stop it or merge it first.");
  assert.equal(refusal({ openWorkers: [{ id: "w3" }] }), "Worker w3 is still open on notes-app with changes that are not merged yet. Stop it or merge it first.");
  assert.equal(
    refusal({ openWorkers: [{ id: "w3", label: "Page" }, { id: "w4" }] }),
    "Workers w3 (Page), w4 are still open on notes-app with changes that are not merged yet. Stop them or merge them first.",
  );
});

test("any tracked change refuses and names the files; a long list is cut", () => {
  assert.equal(refusal({ dirtyTracked: ["a.txt"] }), "Your project folder has uncommitted changes to tracked files (a.txt). Commit or stash them first.");
  assert.match(refusal({ dirtyTracked: ["1", "2", "3", "4", "5", "6", "7"] }), /\(1, 2, 3, 4, 5, and 2 more\)/);
});

test("when several things stand in the way, the first in the order of the design is the one said", () => {
  const everything = clean({ branch: undefined, inProgress: "merge", hasIntegration: false, alreadyIn: true, openWorkers: [{ id: "w1" }], dirtyTracked: ["a"] });
  const order: string[] = [];
  const state: LandState = { ...everything };
  const take = (what: () => void) => {
    order.push((decideLand("t", state) as { reason: string }).reason.split(" ").slice(0, 6).join(" "));
    what();
  };
  take(() => (state.inProgress = undefined));
  take(() => (state.branch = "m"));
  take(() => (state.hasIntegration = true));
  take(() => (state.alreadyIn = false));
  take(() => (state.openWorkers = []));
  assert.deepEqual(order, [
    "Your project folder is in the",
    "Your project folder is not on",
    "t has no integration branch yet;",
    "t is already in m.",
    "Worker w1 is still open on",
  ]);
  assert.match((decideLand("t", state) as { reason: string }).reason, /^Your project folder has uncommitted changes/);
});

test("the card says what will change, that the folder changes, and how to undo it", () => {
  assert.equal(
    landCardBody({ files: 4, added: 575, removed: 1, workers: 3 }, undefined),
    "4 files, 575 lines added, 1 removed, from 3 workers.\n\nThis changes the files in your project folder.\n\nTo undo: `git reset --hard ORIG_HEAD` (before you commit anything else).",
  );
  assert.match(landCardBody({ files: 1, added: 1, removed: 0, workers: 1 }, undefined), /^1 file, 1 line added, 0 removed, from 1 worker\./);
  assert.match(landCardBody({ files: 2, added: 3, removed: 0, workers: 0 }, undefined), /^2 files, 3 lines added, 0 removed\./, "no workers: the clause is left out");
});

test("the card reports the checks: passed, failed with their names, or not run", () => {
  const counts = { files: 1, added: 2, removed: 0, workers: 1 };
  assert.match(landCardBody(counts, { status: "passed" }), /\n\nThe project's checks passed on the integration branch\.$/);
  assert.match(landCardBody(counts, { status: "failed", failed: ["test", "lint"] }), /\n\nThe project's checks fail on the integration branch: test, lint\. Merging is still your call\.$/);
  assert.match(landCardBody(counts, { status: "not_checked" }), /\n\nThe project's checks have not been run on the integration branch\.$/);
  assert.doesNotMatch(landCardBody(counts, undefined), /checks/, "a project with no checks says nothing about them");
});

test("the title, the merge button and the merge commit's message", () => {
  assert.equal(landCardTitle("notes-app", "master"), "Merge notes-app into master?");
  assert.equal(landMergeLabel("master", undefined), "Merge into master");
  assert.equal(landMergeLabel("master", { status: "passed" }), "Merge into master");
  assert.equal(landMergeLabel("master", { status: "not_checked" }), "Merge into master");
  assert.equal(landMergeLabel("master", { status: "failed", failed: ["test"] }), "Merge anyway");
  assert.equal(landMessage("tacet/notes-app", "Build the notes app"), "Merge tacet/notes-app: Build the notes app");
  assert.equal(landMessage("tacet/notes-app", "Build\nthe  notes\tapp"), "Merge tacet/notes-app: Build the notes app", "one line");
  assert.equal(landMessage("tacet/notes-app", undefined), "Merge tacet/notes-app");
  assert.equal(landMessage("tacet/notes-app", "   ").length, "Merge tacet/notes-app".length);
});

test("task_merge tells the conductor where the work is, and whether it is in the human's branch", () => {
  assert.equal(whereItIs("tacet/notes-app", false, "master"), "This is on branch tacet/notes-app. It is not in the human's branch (master) yet.");
  assert.equal(whereItIs("tacet/notes-app", true, "master"), "This is on branch tacet/notes-app. It is already in the human's branch (master).");
  assert.equal(whereItIs("tacet/notes-app", false, undefined), "This is on branch tacet/notes-app. It is not in the human's checkout yet.");
});

test("the conductor's brief forbids a bare 'merged' or 'done', names the two ways to the human's branch, and lists task_land", () => {
  assert.match(CONDUCTOR_BRIEF, /Merged means merged into the task's branch, tacet\/<task>/);
  assert.match(CONDUCTOR_BRIEF, /Never tell the human work is "merged" or "done" without saying where it is/);
  assert.match(CONDUCTOR_BRIEF, /not in their branch, say so/);
  assert.match(CONDUCTOR_BRIEF, /task_land\(task\) merges it into their branch, or pr_open publishes it as a pull request/);
  assert.match(CONDUCTOR_BRIEF, /^- task_land\(task\): /m);
  assert.match(CONDUCTOR_BRIEF, /It never pushes/);
});
