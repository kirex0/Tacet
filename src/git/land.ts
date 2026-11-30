/**
 * Landing a task in the human's branch: what may be merged, and what the card says. Pure: no git, no file system,
 * so every refusal can be tested from a described state. Reading the state and doing the merge are in merge.ts.
 */

export type InProgress = "merge" | "rebase" | "cherry-pick" | "revert" | "bisect";

/** An open worker on the task whose changes are not in the integration branch yet. */
export interface OpenWorker {
  id: string;
  label?: string;
  /** In the middle of a turn. It is in the way whatever its worktree holds yet: it may be about to write. */
  working?: boolean;
}

/** What the main checkout and the task look like at one moment. */
export interface LandState {
  /** The main checkout's current branch; undefined when HEAD is detached. */
  branch?: string;
  /** False in a repository with no commits, where there is nothing to merge into. */
  hasCommits: boolean;
  inProgress?: InProgress;
  hasIntegration: boolean;
  /** The integration branch's tip is already an ancestor of HEAD. */
  alreadyIn: boolean;
  openWorkers: OpenWorker[];
  /** Tracked files with uncommitted changes. Untracked files are not listed: they do not refuse. */
  dirtyTracked: string[];
}

export type LandDecision = { go: true; branch: string } | { go: false; reason: string };

const MAX_NAMED = 5;

const list = (items: string[]): string => (items.length > MAX_NAMED ? `${items.slice(0, MAX_NAMED).join(", ")}, and ${items.length - MAX_NAMED} more` : items.join(", "));
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const workerName = (w: OpenWorker): string => (w.label ? `${w.id} (${w.label})` : w.id);

/** The first reason the task may not be landed, in plain words; "go" when nothing stands in the way. */
export function decideLand(task: string, state: LandState): LandDecision {
  const no = (reason: string): LandDecision => ({ go: false, reason });
  if (!state.hasCommits) return no("Your project folder has no commits yet, so there is nothing to merge into.");
  // First, because a rebase or a bisect detaches HEAD: "in the middle of a rebase" is what helps the person.
  if (state.inProgress) return no(`Your project folder is in the middle of a ${state.inProgress}. Finish it or abort it first.`);
  if (state.branch === undefined) return no("Your project folder is not on a branch (HEAD is detached). Check out a branch first.");
  if (!state.hasIntegration) return no(`${task} has no integration branch yet; merge its workers' branches with task_merge first.`);
  if (state.alreadyIn) return no(`${task} is already in ${state.branch}.`);
  const working = state.openWorkers.filter((w) => w.working).map(workerName);
  if (working.length > 0) {
    return no(
      working.length === 1
        ? `Worker ${working[0]} is still working on ${task}. Wait for it to finish, or stop it first.`
        : `Workers ${list(working)} are still working on ${task}. Wait for them to finish, or stop them first.`,
    );
  }
  if (state.openWorkers.length > 0) {
    const names = state.openWorkers.map(workerName);
    return no(
      names.length === 1
        ? `Worker ${names[0]} is still open on ${task} with changes that are not merged yet. Stop it or merge it first.`
        : `Workers ${list(names)} are still open on ${task} with changes that are not merged yet. Stop them or merge them first.`,
    );
  }
  if (state.dirtyTracked.length > 0) {
    return no(`Your project folder has uncommitted changes to tracked files (${list(state.dirtyTracked)}). Commit or stash them first.`);
  }
  return { go: true, branch: state.branch };
}

/** What the project's checks said about the integration branch. */
export type LandChecks = { status: "passed" } | { status: "failed"; failed: string[] } | { status: "not_checked" };

export interface LandCounts {
  files: number;
  added: number;
  removed: number;
  /** Workers whose work was merged into the integration branch. 0 leaves them out of the sentence. */
  workers: number;
}

/** The card's body. `checks` is undefined when the project has no checks. */
export function landCardBody(counts: LandCounts, checks: LandChecks | undefined): string {
  const lines = `${plural(counts.added, "line")} added, ${counts.removed} removed`;
  const from = counts.workers > 0 ? `, from ${plural(counts.workers, "worker")}` : "";
  const parts = [`${plural(counts.files, "file")}, ${lines}${from}.`, "This changes the files in your project folder.", "To undo: `git reset --hard ORIG_HEAD` (before you commit anything else)."];
  if (checks?.status === "passed") parts.push("The project's checks passed on the integration branch.");
  else if (checks?.status === "failed") parts.push(`The project's checks fail on the integration branch: ${list(checks.failed)}. Merging is still your call.`);
  else if (checks) parts.push("The project's checks have not been run on the integration branch.");
  return parts.join("\n\n");
}

export const landCardTitle = (task: string, branch: string): string => `Merge ${task} into ${branch}?`;

/** The merge option's label: it says so when the checks fail. */
export const landMergeLabel = (branch: string, checks: LandChecks | undefined): string => (checks?.status === "failed" ? "Merge anyway" : `Merge into ${branch}`);

/** The merge commit's message: one line, with the task's goal when the conductor recorded one. */
export function landMessage(integration: string, title?: string): string {
  const oneLine = (title ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  return oneLine ? `Merge ${integration}: ${oneLine}` : `Merge ${integration}`;
}

/** What the conductor result of task_merge says about where the work is. `branch` is undefined when HEAD is detached. */
export function whereItIs(integration: string, alreadyIn: boolean, branch: string | undefined): string {
  const place = branch ? `the human's branch (${branch})` : "the human's checkout";
  return alreadyIn ? `This is on branch ${integration}. It is already in ${place}.` : `This is on branch ${integration}. It is not in ${place} yet.`;
}
