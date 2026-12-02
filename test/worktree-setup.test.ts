import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { cleanupCommand, cleanupWorktrees } from "../src/commands/cleanup.js";
import type { WorkerInfo } from "../src/core/types.js";
import { sweep } from "../src/files/sweep.js";
import { FileTracker, type TrackedWorker } from "../src/files/tracker.js";
import {
  bootstrapWorktree,
  copyWorktreeFiles,
  readWorktreeCopies,
  SetupApprovals,
  validateCopyPath,
  validateWorktreeConfig,
  worktreeCopiesFile,
} from "../src/git/bootstrap.js";
import { commitAll, mergeIntoIntegration } from "../src/git/merge.js";
import { holdsOnlyCommitted, prepareWorkspace, removeIfUntouched } from "../src/git/worktree.js";
import { MemoryStorage } from "../src/providers/storage.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    encoding: "utf8",
  }).trim();

const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", message);
};

let root: string;
let repoCounter = 0;

function makeRepo(): string {
  const repo = join(root, `repo-${++repoCounter}`);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n.env\n.env.local\ngenerated/\n");
  writeFileSync(join(repo, "app.ts"), "export const x = 1;\n");
  writeFileSync(join(repo, "tracked-secret.txt"), "do not copy\n");
  commit(repo, "init");
  return repo;
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "tacet-wt-setup-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

test("validateCopyPath and validateWorktreeConfig reject absolute and .. paths", () => {
  const repo = makeRepo();
  assert.equal(validateCopyPath(repo, ".env"), ".env");
  assert.equal(validateCopyPath(repo, "./sub/.env.local"), "sub/.env.local");
  assert.throws(() => validateCopyPath(repo, "../outside"), /\.\./);
  assert.throws(() => validateCopyPath(repo, "/etc/passwd"), /relative/);
  assert.throws(() => validateCopyPath(repo, "C:\\secret"), /relative/);
  assert.throws(() => validateWorktreeConfig(repo, { copy: ["../bad"] }), /\.\./);
  assert.throws(() => validateWorktreeConfig(repo, { setupTimeoutSeconds: 0 }), /positive/);
  assert.deepEqual(validateWorktreeConfig(repo, { copy: [".env"], setup: "echo ok", setupTimeoutSeconds: 60 }), {
    copy: [".env"],
    setup: "echo ok",
    setupTimeoutSeconds: 60,
  });
});

test("copyWorktreeFiles copies gitignored .env with mtime preserved, skips missing, refuses unignored, and commitAll never commits it", async () => {
  const repo = makeRepo();
  const envPath = join(repo, ".env");
  writeFileSync(envPath, "API_KEY=secret123\n");
  const past = new Date(Date.now() - 60_000);
  utimesSync(envPath, past, past);
  const srcMtimeMs = statSync(envPath).mtimeMs;

  const ws = await prepareWorkspace(repo, "task-copy", "aaaaaaaa");
  assert.equal(ws.isolated, true);

  const logs: string[] = [];
  const res = await copyWorktreeFiles(repo, ws.cwd, [".env", "missing.env", "tracked-secret.txt"], (l) => logs.push(l));

  assert.deepEqual(res.copied, [".env"]);
  assert.deepEqual(res.skipped, ["missing.env"]);
  assert.deepEqual(res.refused, ["tracked-secret.txt"]);
  assert.equal(readFileSync(join(ws.cwd, ".env"), "utf8"), "API_KEY=secret123\n");
  assert.ok(Math.abs(statSync(join(ws.cwd, ".env")).mtimeMs - srcMtimeMs) < 50);
  assert.ok(logs.some((l) => l.includes("missing.env")));
  assert.ok(logs.some((l) => l.includes("tracked-secret.txt")));

  const recorded = await readWorktreeCopies(repo, ws.cwd);
  assert.deepEqual(recorded, [".env"]);

  // Even if worker commits other changes, .env is never committed
  writeFileSync(join(ws.cwd, "feature.ts"), "export const f = 2;\n");
  assert.equal(await commitAll(ws.cwd, "add feature"), true);
  const committedFiles = git(ws.cwd, "ls-tree", "-r", "--name-only", "HEAD").split(/\r?\n/);
  assert.ok(committedFiles.includes("feature.ts"));
  assert.ok(!committedFiles.includes(".env"));
});

test("sweep and FileTracker exclude copied .env even if mtime >= startedAt, while keeping normal ignored outputs", async () => {
  const repo = makeRepo();
  writeFileSync(join(repo, ".env"), "SECRET=abc\n");
  const ws = await prepareWorkspace(repo, "task-sweep", "bbbbbbbb");
  assert.equal(ws.isolated, true);

  // Stamp startedAt BEFORE copy to prove worktree-copies.json alone excludes .env
  const startedAt = new Date(Date.now() - 10_000);
  await copyWorktreeFiles(repo, ws.cwd, [".env"]);
  const now = new Date();
  utimesSync(join(ws.cwd, ".env"), now, now);

  mkdirSync(join(ws.cwd, "generated"), { recursive: true });
  writeFileSync(join(ws.cwd, "generated", "out.json"), '{"ok":true}\n');

  const swept = await sweep(ws.cwd, startedAt);
  const sweptPaths = swept.map((s) => s.path);
  assert.ok(!sweptPaths.includes(".env"), "sweep must exclude copied .env");
  assert.ok(sweptPaths.includes("generated/out.json"), "sweep must still report worker-created ignored files");

  const storeDir = join(root, `store-${++repoCounter}`);
  const tracker = new FileTracker({ projectRoot: repo, storage: new MemoryStorage(), storeDir });
  const worker: TrackedWorker = {
    id: "bbbbbbbb",
    taskId: "task-sweep",
    cwd: ws.cwd,
    branch: ws.branch,
    baseCommit: ws.baseCommit,
    isolated: true,
    startedAt: startedAt.toISOString(),
  };
  await tracker.refresh(worker);
  const listed = tracker.list(worker.id).files.map((f) => f.path);
  assert.ok(!listed.includes(".env"), "FileTracker must exclude copied .env");
  assert.ok(listed.includes("generated/out.json"), "FileTracker must include worker-created ignored data file");
});

test("holdsOnlyCommitted keeps fast path with copied .env and removeIfUntouched cleans worktree-copies.json", async () => {
  const repo = makeRepo();
  writeFileSync(join(repo, ".env"), "TOKEN=xyz\n");
  const ws = await prepareWorkspace(repo, "task-fast", "cccccccc");
  assert.equal(ws.isolated, true);

  await copyWorktreeFiles(repo, ws.cwd, [".env"]);
  assert.equal(await holdsOnlyCommitted(ws.cwd), true, "copied .env should not defeat holdsOnlyCommitted fast path");

  // Creating a non-copied ignored file or untracked file should return false
  writeFileSync(join(ws.cwd, ".env.local"), "EXTRA=1\n");
  assert.equal(await holdsOnlyCommitted(ws.cwd), false);
  rmSync(join(ws.cwd, ".env.local"));
  assert.equal(await holdsOnlyCommitted(ws.cwd), true);

  const removed = await removeIfUntouched(repo, ws.cwd, ws.branch!);
  assert.equal(removed, true);
  assert.deepEqual(await readWorktreeCopies(repo, ws.cwd), []);
});

test("SetupApprovals and bootstrapWorktree gate setup, cache approval, and clean up worktree on refusal or failure", async () => {
  const repo = makeRepo();
  writeFileSync(join(repo, ".env"), "MODE=test\n");
  const approvalsFile = join(root, `approvals-${++repoCounter}.json`);
  const approvals = new SetupApprovals(approvalsFile);

  // 1. Approval refused -> worktree removed
  const ws1 = await prepareWorkspace(repo, "task-setup", "dddd1111");
  const refused = await bootstrapWorktree({
    projectRoot: repo,
    cwd: ws1.cwd,
    branch: ws1.branch,
    config: { copy: [".env"], setup: "node -e \"require('fs').writeFileSync('setup.ran', '1')\"" },
    approvals,
    requestApproval: async () => false,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.stage, "approval");
  assert.equal(existsSync(ws1.cwd), false, "worktree must be removed when setup approval is denied");

  // 2. Approval granted -> runs setup and caches approval
  const cmd = `node -e "require('fs').writeFileSync('.env.local', 'BUILT=1')"`;
  const ws2 = await prepareWorkspace(repo, "task-setup", "dddd2222");
  let promptCount = 0;
  const okRes = await bootstrapWorktree({
    projectRoot: repo,
    cwd: ws2.cwd,
    branch: ws2.branch,
    config: { copy: [".env"], setup: cmd },
    approvals,
    requestApproval: async () => {
      promptCount++;
      return true;
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(promptCount, 1);
  assert.equal(readFileSync(join(ws2.cwd, ".env.local"), "utf8"), "BUILT=1");
  assert.equal(approvals.isApproved(repo, cmd), true);
  assert.equal(approvals.isApproved(repo, `${cmd} && echo changed`), false);

  // Second worktree with same command does not re-prompt
  const ws3 = await prepareWorkspace(repo, "task-setup", "dddd3333");
  const okRes2 = await bootstrapWorktree({
    projectRoot: repo,
    cwd: ws3.cwd,
    branch: ws3.branch,
    config: { setup: cmd },
    approvals,
    requestApproval: async () => {
      promptCount++;
      return false;
    },
  });
  assert.equal(okRes2.ok, true);
  assert.equal(promptCount, 1);

  // 3. Failing setup -> worktree and copies entry removed
  const ws4 = await prepareWorkspace(repo, "task-setup", "dddd4444");
  const failRes = await bootstrapWorktree({
    projectRoot: repo,
    cwd: ws4.cwd,
    branch: ws4.branch,
    config: { copy: [".env"], setup: "node -e \"process.exit(2)\"" },
    approvals,
    requestApproval: async () => true,
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.stage, "setup");
  assert.equal(existsSync(ws4.cwd), false, "worktree must be removed when setup fails");
  assert.deepEqual(await readWorktreeCopies(repo, ws4.cwd), []);
});

test("tacet cleanup classifies safe worker/integration worktrees, keeps dirty/unmerged/open, and respects --dry-run and --force", async () => {
  const repo = makeRepo();
  writeFileSync(join(repo, ".env"), "K=V\n");

  // 1. Safe closed worker whose work was merged into integration branch
  const wsMerged = await prepareWorkspace(repo, "task-clean", "1111aaaa");
  await copyWorktreeFiles(repo, wsMerged.cwd, [".env"]);
  writeFileSync(join(wsMerged.cwd, "merged.txt"), "merged\n");
  await commitAll(wsMerged.cwd, "merged work");
  const mergeRes = await mergeIntoIntegration(repo, "task-clean", wsMerged.branch!);
  assert.equal(mergeRes.merged, true);

  // Merge integration branch into main so integration worktree is also merged into HEAD
  git(repo, "merge", "--no-ff", mergeRes.integrationBranch, "-m", "land task-clean");

  // 2. Dirty closed worker
  const wsDirty = await prepareWorkspace(repo, "task-dirty", "2222bbbb");
  writeFileSync(join(wsDirty.cwd, "uncommitted.txt"), "dirty\n");

  // 3. Unmerged closed worker
  const wsUnmerged = await prepareWorkspace(repo, "task-unmerged", "3333cccc");
  writeFileSync(join(wsUnmerged.cwd, "unmerged.txt"), "unmerged\n");
  await commitAll(wsUnmerged.cwd, "unmerged commit");

  // 4. Open worker (must NEVER be removed even with --force)
  const wsOpen = await prepareWorkspace(repo, "task-open", "4444dddd");

  const workers: WorkerInfo[] = [
    { id: "1111aaaa", taskId: "task-clean", profile: "mock", agent: "mock", cwd: wsMerged.cwd, branch: wsMerged.branch, isolated: true, state: "stopped", turns: 1, startedAt: new Date().toISOString(), tags: [] },
    { id: "2222bbbb", taskId: "task-dirty", profile: "mock", agent: "mock", cwd: wsDirty.cwd, branch: wsDirty.branch, isolated: true, state: "failed", turns: 1, startedAt: new Date().toISOString(), tags: [] },
    { id: "3333cccc", taskId: "task-unmerged", profile: "mock", agent: "mock", cwd: wsUnmerged.cwd, branch: wsUnmerged.branch, isolated: true, state: "stopped", turns: 1, startedAt: new Date().toISOString(), tags: [] },
    { id: "4444dddd", taskId: "task-open", profile: "mock", agent: "mock", cwd: wsOpen.cwd, branch: wsOpen.branch, isolated: true, state: "idle", turns: 1, startedAt: new Date().toISOString(), tags: [] },
  ];

  // Dry run
  const dry = await cleanupWorktrees({ projectRoot: repo, dryRun: true, workers });
  assert.equal(dry.pruned, false);
  assert.equal(dry.removed, 2, "safe worker + safe integration would be removed");
  assert.equal(dry.kept, 3, "dirty + unmerged + open would be kept");
  assert.equal(existsSync(wsMerged.cwd), true);

  // Real cleanup without --force
  const clean1 = await cleanupWorktrees({ projectRoot: repo, workers });
  assert.equal(clean1.pruned, true);
  assert.equal(clean1.removed, 2);
  assert.equal(clean1.kept, 3);
  assert.equal(existsSync(wsMerged.cwd), false);
  assert.equal(existsSync(join(repo, ".tacet", "local", "worktrees", "task-clean-integration")), false);
  assert.equal(existsSync(wsDirty.cwd), true);
  assert.equal(existsSync(wsUnmerged.cwd), true);
  assert.equal(existsSync(wsOpen.cwd), true);
  assert.deepEqual(await readWorktreeCopies(repo, wsMerged.cwd), []);
  assert.ok(existsSync(worktreeCopiesFile(repo)));

  // Real cleanup with --force: removes dirty & unmerged, still keeps open worker!
  const clean2 = await cleanupWorktrees({ projectRoot: repo, force: true, workers });
  assert.equal(clean2.removed, 2);
  assert.equal(clean2.kept, 1);
  assert.equal(existsSync(wsDirty.cwd), false);
  assert.equal(existsSync(wsUnmerged.cwd), false);
  assert.equal(existsSync(wsOpen.cwd), true, "open worker must never be touched even with --force");

  // cleanupCommand returns 0 on empty/clean repo
  const lines: string[] = [];
  const code = await cleanupCommand(["--dry-run"], { projectRoot: makeRepo(), out: (l) => lines.push(l) });
  assert.equal(code, 0);
  assert.ok(lines.some((l) => l.includes("No worktrees")));
});
