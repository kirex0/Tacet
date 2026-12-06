/**
 * The file list: kinds, the sweep, the tracker (tool calls, git, sweep, declared artifacts, kept copies),
 * and how the gateway wires it in without ever standing in a worker's way.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { normalizeUpdate } from "../src/adapters/acp.js";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { CONDUCTOR_BRIEF, workerBrief, workflowBrief } from "../src/conductor/briefs.js";
import type { AgentProfile, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { contentTypeOf, fileKind } from "../src/files/kinds.js";
import { FileTracker, readLocated, type TrackedWorker } from "../src/files/tracker.js";
import { sweep } from "../src/files/sweep.js";
import { MemoryStorage } from "../src/providers/storage.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", message);
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const slugOf = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

let root: string;
let repo: string;
let counter = 0;
const scratch = (name: string) => {
  const dir = join(root, `${name}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

before(() => {
  root = mkdtempSync(join(tmpdir(), "tacet-files-"));
  repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.ts"), "export const app = 1;\n");
  writeFileSync(join(repo, ".gitignore"), "generated/\nignored-big/\n.tacet/\n");
  commit(repo, "init");
});
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

/** A worker that shares the main checkout, started a few seconds ago so files written now count as new. */
const sharing = (id: string, cwd = repo): TrackedWorker => ({ id, taskId: "T-1", cwd, isolated: false, startedAt: new Date(Date.now() - 5000).toISOString() });

function tracker(storage = new MemoryStorage(), log?: (id: string, line: string) => void) {
  const storeDir = scratch("store");
  return { storage, storeDir, files: new FileTracker({ projectRoot: repo, storage, storeDir, log }) };
}

/** A worktree on its own branch, the way `prepareWorkspace` makes one. */
function worktree(name: string): TrackedWorker & { branch: string; baseCommit: string } {
  const cwd = join(scratch("wt"), name);
  const branch = `tacet/${slugOf("T-1")}-${name}`;
  git(repo, "worktree", "add", "-b", branch, cwd, "HEAD");
  return { id: name, taskId: "T-1", cwd, branch, baseCommit: git(cwd, "rev-parse", "HEAD"), isolated: true, startedAt: new Date(Date.now() - 5000).toISOString() };
}

// ---- kinds ------------------------------------------------------------------------

test("fileKind: by extension first, then a sniff for the rest", () => {
  assert.deepEqual(fileKind("docs/a.md"), { kind: "document", binary: false });
  assert.deepEqual(fileKind("a.svg"), { kind: "diagram", binary: false });
  assert.deepEqual(fileKind("a.png"), { kind: "image", binary: true });
  assert.deepEqual(fileKind("src/a.ts"), { kind: "code", binary: false });
  assert.deepEqual(fileKind("a.pdf"), { kind: "document", binary: true });
  assert.deepEqual(fileKind("a.json"), { kind: "data", binary: false });
  assert.deepEqual(fileKind("a.mp4"), { kind: "media", binary: true });
  assert.deepEqual(fileKind("a.html"), { kind: "document", binary: false });
  assert.deepEqual(fileKind("A.MMD"), { kind: "diagram", binary: false }, "the extension is not case sensitive");
  assert.deepEqual(fileKind("thing.unknownext", new Uint8Array([1, 2, 0, 3])), { kind: "other", binary: true });
  assert.deepEqual(fileKind("thing.unknownext", new Uint8Array([104, 105])), { kind: "code", binary: false });
  assert.deepEqual(fileKind("Makefile", new Uint8Array([104, 105])), { kind: "code", binary: false });
});

test("contentTypeOf: text is always plain text, so nothing a worker wrote can run in the page", () => {
  assert.deepEqual(contentTypeOf("a.html", false), { type: "text/plain; charset=utf-8", inline: true });
  assert.deepEqual(contentTypeOf("a.js", false), { type: "text/plain; charset=utf-8", inline: true });
  assert.deepEqual(contentTypeOf("a.md", false), { type: "text/plain; charset=utf-8", inline: true });
  assert.deepEqual(contentTypeOf("a.svg", false), { type: "image/svg+xml", inline: true });
  assert.deepEqual(contentTypeOf("a.png", true), { type: "image/png", inline: true });
  assert.deepEqual(contentTypeOf("a.pdf", true), { type: "application/pdf", inline: true });
  assert.deepEqual(contentTypeOf("a.mp3", true), { type: "audio/mpeg", inline: true });
  assert.deepEqual(contentTypeOf("a.mp4", true), { type: "video/mp4", inline: true });
  assert.deepEqual(contentTypeOf("a.docx", true), { type: "application/octet-stream", inline: false });
  assert.deepEqual(contentTypeOf("a.bin", true), { type: "application/octet-stream", inline: false });
});

// ---- the adapter ------------------------------------------------------------------

test("normalizeUpdate keeps the paths a tool call says it touches, and whether it carried a diff", () => {
  const edit = normalizeUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    status: "completed",
    locations: [{ path: "/p/src/a.ts", line: 3 }],
    content: [{ type: "diff", path: "/p/src/a.ts", oldText: "a", newText: "b" }],
  } as never);
  assert.equal(edit.kind, "tool");
  assert.deepEqual(edit.kind === "tool" && edit.paths, ["/p/src/a.ts"]);
  assert.equal(edit.kind === "tool" && edit.wrote, true);

  const read = normalizeUpdate({ sessionUpdate: "tool_call", toolCallId: "t2", title: "Read", kind: "read", locations: [{ path: "/p/b.ts" }] } as never);
  assert.deepEqual(read.kind === "tool" && read.paths, ["/p/b.ts"]);
  assert.equal(read.kind === "tool" && read.wrote, undefined, "a read is not a write");

  const plain = normalizeUpdate({ sessionUpdate: "tool_call", toolCallId: "t3", title: "Run" } as never);
  assert.equal(plain.kind === "tool" && plain.paths, undefined, "an agent that sends no locations still works");
});

// ---- the sweep --------------------------------------------------------------------

test("sweep finds untracked and ignored files written since the worker started, and nothing older", async () => {
  const dir = scratch("sweep");
  git(dir, "init", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "generated/\nnode_modules/\n");
  writeFileSync(join(dir, "tracked.txt"), "x\n");
  commit(dir, "init");
  mkdirSync(join(dir, "generated", "deep"), { recursive: true });
  mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(dir, "generated", "deep", "plan.md"), "# plan\n");
  writeFileSync(join(dir, "generated", "old.md"), "old\n");
  utimesSync(join(dir, "generated", "old.md"), new Date(2000, 1, 1), new Date(2000, 1, 1));
  writeFileSync(join(dir, "node_modules", "pkg", "index.js"), "x\n");
  writeFileSync(join(dir, "fresh.txt"), "new\n");
  const found = (await sweep(dir, new Date(Date.now() - 60_000))).map((s) => s.path).sort();
  assert.deepEqual(found, ["fresh.txt", "generated/deep/plan.md"]);
});

test("sweep: a directory with more than 200 new files is one row, not 201", async () => {
  const dir = scratch("sweep-big");
  git(dir, "init", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "ignored-big/\n");
  writeFileSync(join(dir, "a.txt"), "a\n");
  commit(dir, "init");
  for (const folder of ["untracked-big", "ignored-big"]) {
    mkdirSync(join(dir, folder));
    for (let i = 0; i < 201; i++) writeFileSync(join(dir, folder, `f${i}.txt`), "x");
  }
  const found = await sweep(dir, new Date(Date.now() - 60_000));
  assert.deepEqual(found.map((s) => s.path).sort(), ["ignored-big", "untracked-big"]);
  assert.ok(found.every((s) => s.folder === true));
});

test("sweep from a subfolder of a repository names files relative to that folder", async () => {
  const dir = scratch("sweep-sub");
  git(dir, "init", "-b", "main");
  mkdirSync(join(dir, "pkg"));
  writeFileSync(join(dir, "pkg", "a.txt"), "a\n");
  commit(dir, "init");
  writeFileSync(join(dir, "pkg", "new.txt"), "n\n");
  writeFileSync(join(dir, "outside.txt"), "o\n");
  assert.deepEqual((await sweep(join(dir, "pkg"), new Date(Date.now() - 60_000))).map((s) => s.path), ["new.txt"]);
});

// ---- the tracker ------------------------------------------------------------------

test("a file a tool call wrote is listed as created, from the tool", () => {
  const { files } = tracker();
  const worker = sharing("w-tool");
  writeFileSync(join(repo, "tool-made.md"), "# made\n");
  try {
    assert.equal(files.noteTool(worker, [join(repo, "tool-made.md")]), true);
    const [row] = files.list("w-tool").files;
    assert.ok(row);
    assert.equal(row.path, "tool-made.md");
    assert.equal(row.change, "created");
    assert.equal(row.kind, "document");
    assert.equal(row.outside, false);
    assert.deepEqual(row.sources, ["tool"]);
    assert.equal(files.noteTool(worker, [join(repo, "tool-made.md")]), false, "the same file again is not news");
    assert.equal(files.list("w-tool").files.length, 1);
  } finally {
    rmSync(join(repo, "tool-made.md"), { force: true });
  }
});

test("a path outside the working directory is recorded as outside, with its absolute path", () => {
  const { files } = tracker();
  const elsewhere = join(scratch("elsewhere"), "notes.txt");
  writeFileSync(elsewhere, "hello\n");
  assert.equal(files.noteTool(sharing("w-out"), [elsewhere]), true);
  const [row] = files.list("w-out").files;
  assert.equal(row?.outside, true);
  assert.equal(row?.path, elsewhere.replace(/\\/g, "/"));
});

test("a Windows path with a slash before the drive letter is the same file, not a phantom row", { skip: process.platform !== "win32" }, () => {
  const { files } = tracker();
  const worker = sharing("w-slash-drive");
  writeFileSync(join(repo, "slash-drive.md"), "# made\n");
  try {
    const abs = join(repo, "slash-drive.md");
    assert.equal(files.noteTool(worker, ["/" + abs.replace(/\\/g, "/")]), true);
    const rows = files.list("w-slash-drive").files;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.path, "slash-drive.md");
    assert.equal(rows[0]?.outside, false);
    assert.notEqual(rows[0]?.change, "deleted");
  } finally {
    rmSync(join(repo, "slash-drive.md"), { force: true });
  }
});

test("an ignored file written with no tool call is found by refresh, from the scan", async () => {
  const { files } = tracker();
  const worker = sharing("w-scan");
  mkdirSync(join(repo, "generated"), { recursive: true });
  writeFileSync(join(repo, "generated", "diagram.png"), Buffer.from([137, 80, 78, 71, 0, 1, 2]));
  try {
    assert.equal(await files.refresh(worker), true);
    const row = files.list("w-scan").files.find((f) => f.path === "generated/diagram.png");
    assert.ok(row, "the generated image is listed");
    assert.equal(row.kind, "image");
    assert.equal(row.binary, true);
    assert.equal(row.change, "created");
    assert.ok(row.sources.includes("scan"));
    assert.equal(row.size, 7);
    assert.equal(await files.refresh(worker), false, "nothing changed, so nothing to announce");
  } finally {
    rmSync(join(repo, "generated"), { recursive: true, force: true });
  }
});

test("a folder with more than 200 new files is one row of kind other", async () => {
  const { files } = tracker();
  const dir = scratch("folder");
  git(dir, "init", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a\n");
  commit(dir, "init");
  mkdirSync(join(dir, "dump"));
  for (let i = 0; i < 201; i++) writeFileSync(join(dir, "dump", `f${i}.txt`), "x");
  const worker = sharing("w-folder", dir);
  await files.refresh(worker);
  const rows = files.list("w-folder").files;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.path, "dump");
  assert.equal(rows[0]?.kind, "other");
  assert.equal(rows[0]?.folder, true);
});

test("one file named two ways is one row on Windows", { skip: process.platform !== "win32" }, () => {
  const { files } = tracker();
  const dir = scratch("case");
  const file = join(dir, "a.md");
  writeFileSync(file, "x\n");
  const spelled = file.replace(/^([a-z]):/i, (_m, d: string) => `${d.toUpperCase()}:`);
  const other = file.replace(/^([a-z]):/i, (_m, d: string) => `${d.toLowerCase()}:`).replace(/\\/g, "/");
  files.noteTool(sharing("w-case"), [spelled]);
  files.noteTool(sharing("w-case"), [other]);
  assert.equal(files.list("w-case").files.length, 1);
});

test("a file that cannot be read is skipped, not thrown over", async () => {
  const { files } = tracker();
  const worker = sharing("w-unreadable");
  // A name no file system accepts, and one that is a folder: neither may stop the rest.
  files.noteTool(worker, ["bad\0name.txt", join(repo, "no-such-file.md")]);
  mkdirSync(join(repo, "generated"), { recursive: true });
  const locked = join(repo, "generated", "locked.md");
  writeFileSync(locked, "secret\n");
  writeFileSync(join(repo, "generated", "fine.md"), "fine\n");
  const canLock = process.platform !== "win32" && process.getuid?.() !== 0;
  if (canLock) chmodSync(locked, 0o000);
  try {
    await files.refresh(worker);
    assert.ok(files.list("w-unreadable").files.some((f) => f.path === "generated/fine.md"));
    assert.ok(!files.list("w-unreadable").files.some((f) => f.path.includes("\0")));
  } finally {
    if (canLock) chmodSync(locked, 0o600);
    rmSync(join(repo, "generated"), { recursive: true, force: true });
  }
});

test("declare: by path, and by content with a name", async () => {
  const { files, storage, storeDir } = tracker();
  const worker = sharing("w-declare");
  mkdirSync(join(repo, "generated"), { recursive: true });
  writeFileSync(join(repo, "generated", "design.md"), "# Design\n");
  try {
    const byPath = await files.declare(worker, { title: "Design", path: "generated/design.md", description: "the plan" });
    assert.equal(byPath.path, "generated/design.md");
    assert.deepEqual(byPath.artifact, { title: "Design", description: "the plan" });
    assert.ok(byPath.sources.includes("declared"));
    assert.equal(byPath.kind, "document");

    const byContent = await files.declare(worker, { title: "Flow", content: "graph TD; A-->B;\n", name: "flow.mmd" });
    assert.equal(byContent.path, "flow.mmd");
    assert.equal(byContent.kind, "diagram");
    assert.equal(byContent.size, 17);
    assert.equal(byContent.available, true);

    const located = await files.locate(worker, byContent.id);
    assert.ok(located && located.from.type === "path");
    assert.equal(readFileSync(located.from.path, "utf8"), "graph TD; A-->B;\n");
    assert.ok(located.from.path.startsWith(storeDir), "content with no file is served from the kept copy");

    // Stored before the caller is told, so a restart still has it.
    const restored = new FileTracker({ projectRoot: repo, storage, storeDir });
    await restored.load();
    assert.deepEqual(restored.list("w-declare").files.map((f) => f.path).sort(), ["flow.mmd", "generated/design.md"]);
  } finally {
    rmSync(join(repo, "generated"), { recursive: true, force: true });
  }
});

test("declare refuses a missing path, a folder, and content with no name or too much of it", async () => {
  const { files } = tracker();
  const worker = sharing("w-refuse");
  await assert.rejects(files.declare(worker, { title: "x", path: "nope/missing.md" }), /"path".*does not exist/);
  await assert.rejects(files.declare(worker, { title: "x", path: "." }), /"path".*folder/);
  await assert.rejects(files.declare(worker, { title: "x", content: "hi" }), /"name" is required/);
  await assert.rejects(files.declare(worker, { title: "x", content: "hi", name: "a/b.md" }), /"name".*file name/);
  await assert.rejects(files.declare(worker, { title: "x", content: "x".repeat(1024 * 1024 + 1), name: "big.txt" }), /"content".*1 MB/);
  await assert.rejects(files.declare(worker, { title: "x" }), /"path" or "content"/);
  assert.equal(files.list("w-refuse").files.length, 0);
});

test("declare refuses a path that reaches outside the working directory through a link", async (t) => {
  const { files } = tracker();
  const dir = scratch("linked");
  const outside = scratch("outside-target");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  try {
    symlinkSync(outside, join(dir, "link"), process.platform === "win32" ? "junction" : "dir");
  } catch {
    t.skip("this platform cannot create the link");
    return;
  }
  await assert.rejects(files.declare(sharing("w-link", dir), { title: "x", path: "link/secret.txt" }), /"path".*outside/);
});

test("a kept copy is served after the worktree is deleted", async () => {
  const { files, storeDir } = tracker();
  const worker = worktree("copy1");
  mkdirSync(join(worker.cwd, "generated"), { recursive: true });
  writeFileSync(join(worker.cwd, "generated", "plan.md"), "# The plan\n");
  await files.refresh(worker);
  const row = files.list(worker.id).files.find((f) => f.path === "generated/plan.md");
  assert.ok(row, "the ignored plan is listed");
  assert.equal(row.available, true);

  const before = await files.locate(worker, row.id);
  assert.ok(before && before.from.type === "path");
  assert.ok(!before.from.path.startsWith(storeDir), "while the file is there it is read where it is");

  git(repo, "worktree", "remove", "--force", worker.cwd);
  assert.ok(!existsSync(worker.cwd));
  const after = await files.locate(worker, row.id);
  assert.ok(after && after.from.type === "path");
  assert.ok(after.from.path.startsWith(storeDir));
  assert.equal(readFileSync(after.from.path, "utf8"), "# The plan\n");
  const read = await readLocated(after, repo, 1000);
  assert.equal(read.size, 11);
  assert.equal(read.truncated, false);
});

test("a committed file is found on the worker's branch after the directory is gone", async () => {
  const { files } = tracker();
  const worker = worktree("branch1");
  mkdirSync(join(worker.cwd, "docs"), { recursive: true });
  writeFileSync(join(worker.cwd, "docs", "spec.md"), "# Spec\n");
  commit(worker.cwd, "add spec");
  files.noteTool(worker, [join(worker.cwd, "docs", "spec.md")]);
  await files.refresh(worker);
  const row = files.list(worker.id).files.find((f) => f.path === "docs/spec.md");
  assert.ok(row);
  git(repo, "worktree", "remove", "--force", worker.cwd);
  const located = await files.locate(worker, row.id);
  assert.ok(located && located.from.type === "git");
  assert.equal(located.from.ref, `refs/heads/${worker.branch}`);
  assert.equal(located.from.path, "docs/spec.md");
  const read = await readLocated(located, repo, 1000);
  assert.equal(Buffer.from(read.bytes).toString("utf8"), "# Spec\n");
});

test("a file over 5 MB gets no copy and stays listed", async () => {
  const { files, storeDir } = tracker();
  const worker = worktree("huge1");
  mkdirSync(join(worker.cwd, "generated"), { recursive: true });
  writeFileSync(join(worker.cwd, "generated", "huge.json"), Buffer.alloc(5 * 1024 * 1024 + 1, 97));
  writeFileSync(join(worker.cwd, "generated", "small.json"), "{}");
  await files.refresh(worker);
  const huge = files.list(worker.id).files.find((f) => f.path === "generated/huge.json");
  const small = files.list(worker.id).files.find((f) => f.path === "generated/small.json");
  assert.ok(huge && small);
  assert.equal(huge.size, 5 * 1024 * 1024 + 1);
  assert.ok(existsSync(join(storeDir, worker.id, small.id)));
  assert.ok(!existsSync(join(storeDir, worker.id, huge.id)));
  git(repo, "worktree", "remove", "--force", worker.cwd);
  assert.equal(await files.locate(worker, huge.id), undefined);
  assert.equal(files.list(worker.id).files.find((f) => f.id === huge.id)?.available, true, "the row is only re-read at the next refresh");
});

test("git changes of an isolated worker are listed with their line counts, deletions included", async () => {
  const { files } = tracker();
  const worker = worktree("git1");
  writeFileSync(join(worker.cwd, "app.ts"), "export const app = 2;\nexport const more = 1;\n");
  writeFileSync(join(worker.cwd, "fresh.ts"), "a\nb\nc\n");
  rmSync(join(worker.cwd, ".gitignore"));
  await files.refresh(worker);
  const rows = Object.fromEntries(files.list(worker.id).files.map((f) => [f.path, f]));
  assert.equal(rows["app.ts"]?.change, "modified");
  assert.deepEqual([rows["app.ts"]?.added, rows["app.ts"]?.removed], [2, 1]);
  assert.equal(rows["fresh.ts"]?.change, "created");
  assert.equal(rows["fresh.ts"]?.added, 3);
  assert.equal(rows[".gitignore"]?.change, "deleted");
  assert.ok(rows["app.ts"]?.sources.includes("git"));
  assert.equal(rows[".gitignore"]?.available, true, "what it deleted is still on its branch, so it can be read");

  const diff = await files.diff(worker, rows["app.ts"]!.id);
  assert.ok(diff && /^\+export const more = 1;$/m.test(diff.diff));
  assert.equal(diff.truncated, false);
  assert.equal(await files.diff(sharing("w-none"), rows["app.ts"]!.id), undefined, "a worker that shares the checkout has no diff");
  git(repo, "worktree", "remove", "--force", worker.cwd);
});

test("a list survives a restart, and a worker with none has an empty list", async () => {
  const { files, storage, storeDir } = tracker();
  files.noteTool(sharing("w-keep"), [join(repo, "app.ts")]);
  await files.flush("w-keep");
  const restored = new FileTracker({ projectRoot: repo, storage, storeDir });
  await restored.load();
  assert.deepEqual(restored.list("w-keep"), files.list("w-keep"));
  assert.deepEqual(restored.list("never-seen"), { files: [], truncated: false });
});

test("the list stops at 300 files and says so", () => {
  const { files } = tracker();
  const worker = sharing("w-cap");
  files.noteTool(worker, Array.from({ length: 305 }, (_, i) => join(repo, `nope-${i}.txt`)));
  const list = files.list("w-cap");
  assert.equal(list.files.length, 300);
  assert.equal(list.truncated, true);
  assert.equal(files.noteTool(worker, [join(repo, "x".repeat(1001))]), false, "a path over 1,000 characters is dropped");
});

test("refresh on a directory that is gone changes nothing and does not throw", async () => {
  const { files } = tracker();
  const worker = sharing("w-gone", join(root, "does-not-exist"));
  assert.equal(await files.refresh(worker), false);
});

test("the kept-copy folder is made under the store, and refresh leaves the worker's directory alone", async () => {
  const { files } = tracker();
  const worker = worktree("observe1");
  mkdirSync(join(worker.cwd, "generated"), { recursive: true });
  writeFileSync(join(worker.cwd, "generated", "n.md"), "n\n");
  const status = git(worker.cwd, "status", "--porcelain", "--ignored");
  const indexFile = git(worker.cwd, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const index = statSync(indexFile).mtimeMs;
  await pause(20);
  await files.refresh(worker);
  // Measured before the next `git status` of our own, which would refresh the index itself.
  assert.equal(statSync(indexFile).mtimeMs, index, "its index was not written");
  assert.equal(git(worker.cwd, "status", "--porcelain", "--ignored"), status);
  git(repo, "worktree", "remove", "--force", worker.cwd);
});

// ---- the gateway ------------------------------------------------------------------

/** Worker turns run until released; the conductor's end at once. */
class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  private finish?: (reason: string) => void;
  constructor(readonly options: StartSessionOptions) {}
  async prompt(text: string) {
    this.prompts.push(text);
    if (this.options.profile.name === "boss") return { stopReason: "end_turn" };
    return { stopReason: await new Promise<string>((resolve) => (this.finish = resolve)) };
  }
  release(text = "Done.") {
    this.options.hooks.onUpdate({ kind: "text", text });
    this.finish?.("end_turn");
  }
  async cancel() {
    this.finish?.("cancelled");
  }
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  async start(options: StartSessionOptions) {
    const session = new Session(options);
    this.sessions.push(session);
    return session;
  }
  of(cwd: string) {
    return this.sessions.find((s) => s.options.cwd === cwd)!;
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
let grepo: string;
let world: World;
let gateway: Gateway;
let events: GatewayEvent[];
let storage: MemoryStorage;

before(() => {
  grepo = join(root, "grepo");
  mkdirSync(grepo);
  git(grepo, "init", "-b", "main");
  writeFileSync(join(grepo, "app.ts"), "export const app = 1;\n");
  writeFileSync(join(grepo, ".gitignore"), "docs/\n.tacet/\n");
  commit(grepo, "init");
});
after(async () => {
  await gateway?.shutdown();
});

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  world = new World();
  events = [];
  storage = overrides.storage instanceof MemoryStorage ? overrides.storage : new MemoryStorage();
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage,
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: grepo,
    conductorProfile: "boss",
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(grepo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`),
    watch: { repeatLimit: 0, silentMinutes: 0, maxTurnMinutes: 0, intervalMs: 20, overlapEveryMs: 0 },
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 300 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const quiet = async () => {
  for (let calm = 0; calm < 4; ) {
    await pause(40);
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
const filesEvents = (id: string) => events.filter((e) => e.type === "worker.files" && e.workerId === id);
const caller = (workerId: string) => ({ role: "worker" as const, workerId });

async function begin(task: string, extra: { command?: string; brief?: string } = {}) {
  const worker = await gateway.startWorker({ taskId: task, brief: extra.brief ?? "do the thing", command: extra.command });
  await until(() => world.sessions.some((s) => s.options.cwd === worker.cwd && s.prompts.length === 1), "the first turn to begin");
  return { id: worker.id, cwd: worker.cwd, session: world.of(worker.cwd) };
}

test("a tool call that completed and wrote a file puts it on the list and says so; a read does not", async () => {
  await fresh();
  const w = await begin("F-1");
  const edited = join(w.cwd, "app.ts");
  writeFileSync(edited, "export const app = 2;\n");
  const hooks = w.session.options.hooks;
  hooks.onUpdate({ kind: "tool", toolCallId: "t1", title: "Edit app.ts", toolKind: "edit", status: "in_progress", paths: [edited] });
  await pause(60);
  assert.deepEqual(gateway.listWorkerFiles(w.id).files, [], "a call still in progress has not written yet");
  hooks.onUpdate({ kind: "tool", toolCallId: "t1", status: "completed" });
  await until(() => filesEvents(w.id).length === 1, "the files signal");
  assert.deepEqual(gateway.listWorkerFiles(w.id).files.map((f) => [f.path, f.change, f.sources]), [["app.ts", "modified", ["tool"]]]);
  const signal = filesEvents(w.id)[0]!;
  assert.deepEqual(signal.type === "worker.files" && [signal.total, signal.artifacts], [1, 0]);

  hooks.onUpdate({ kind: "tool", toolCallId: "t2", title: "Read other", toolKind: "read", status: "completed", paths: [join(w.cwd, "other.ts")] });
  hooks.onUpdate({ kind: "tool", toolCallId: "t3", title: "Run", toolKind: "other", status: "completed", paths: [join(w.cwd, "via-diff.ts")], wrote: true });
  await until(() => filesEvents(w.id).length === 2, "the second signal");
  assert.deepEqual(gateway.listWorkerFiles(w.id).files.map((f) => f.path), ["app.ts", "via-diff.ts"]);
});

test("the list is read again when a turn ends, and announced only when it changed", async () => {
  await fresh();
  const w = await begin("F-2");
  mkdirSync(join(w.cwd, "docs"), { recursive: true });
  writeFileSync(join(w.cwd, "docs", "plan.md"), "# Plan\n");
  w.session.release();
  await until(() => filesEvents(w.id).length === 1, "the files signal at the end of the turn");
  assert.deepEqual(gateway.listWorkerFiles(w.id).files.map((f) => [f.path, f.kind, f.sources.includes("scan")]), [["docs/plan.md", "document", true]]);

  await gateway.sendToWorker(w.id, "go on", "human");
  await until(() => w.session.prompts.length === 2, "the second turn");
  w.session.release();
  await quiet();
  await pause(300);
  assert.equal(filesEvents(w.id).length, 1, "nothing new, so nothing announced");
});

test("a files pass that fails or is slow neither delays nor changes the worker's report", async () => {
  await fresh();
  const w = await begin("F-3");
  const tracker = (gateway as unknown as { files: { refresh: (worker: unknown) => Promise<boolean> } }).files;
  let finished = false;
  tracker.refresh = async () => {
    await pause(500);
    finished = true;
    throw new Error("the sweep fell over");
  };
  await gateway.handleTool(caller(w.id), "report", { summary: "All finished.", status: "done" });
  w.session.release();
  await until(() => events.some((e) => e.type === "worker.report" && e.workerId === w.id && e.report.status === "done"), "the report");
  assert.equal(finished, false, "the report was delivered while the pass was still running");
  const report = events.find((e) => e.type === "worker.report" && e.workerId === w.id);
  assert.ok(report && report.type === "worker.report" && report.report.summary === "All finished." && report.report.structured);
  await until(() => finished, "the failing pass to end");
  await until(() => events.some((e) => e.type === "worker.log" && e.workerId === w.id && /files/.test(e.line)), "its one log line");
  const lines = events.filter((e) => e.type === "worker.log" && e.workerId === w.id && /files/.test(e.line));
  assert.equal(lines.length, 1);
  assert.equal(gateway.readWorker(w.id).worker.state, "idle", "the worker is as it would have been");
});

test("a worker whose only output is an ignored document still has its worktree removed, and the document still opens", async () => {
  await fresh();
  const w = await begin("F-4");
  mkdirSync(join(w.cwd, "docs"), { recursive: true });
  writeFileSync(join(w.cwd, "docs", "plan.md"), "# Only output\n");
  assert.equal(git(w.cwd, "status", "--porcelain"), "", "git sees nothing, as before");
  w.session.release();
  await until(() => gateway.readWorker(w.id).worker.state === "idle", "the worker to be idle");
  await gateway.stopWorker(w.id);
  assert.equal(gateway.readWorker(w.id).worker.workspaceRemoved, true, "removed as it always was");
  assert.ok(!existsSync(w.cwd));

  const row = gateway.listWorkerFiles(w.id).files.find((f) => f.path === "docs/plan.md");
  assert.ok(row, "the document is on the list");
  assert.equal(row.available, true);
  const located = await gateway.locateWorkerFile(w.id, row.id);
  assert.ok(located && located.from.type === "path");
  assert.equal(readFileSync(located.from.path, "utf8"), "# Only output\n");
});

test("what a worker wrote is still on the list after the gateway restarts", async () => {
  await fresh();
  const w = await begin("F-5");
  mkdirSync(join(w.cwd, "docs"), { recursive: true });
  writeFileSync(join(w.cwd, "docs", "spec.md"), "# Spec\n");
  w.session.release();
  await until(() => filesEvents(w.id).length === 1, "the files signal");
  await gateway.handleTool(caller(w.id), "artifact", { title: "The spec", path: "docs/spec.md" });
  const listed = gateway.listWorkerFiles(w.id);
  assert.ok(listed.files.length > 0);

  await fresh({ storage });
  assert.deepEqual(gateway.listWorkerFiles(w.id), listed);
  assert.deepEqual(gateway.listWorkerFiles("no-such-worker"), { files: [], truncated: false });
});

test("the artifact tool: by path and by content, with a row that carries the title", async () => {
  await fresh();
  const w = await begin("F-6");
  mkdirSync(join(w.cwd, "docs"), { recursive: true });
  writeFileSync(join(w.cwd, "docs", "design.md"), "# Design\n");
  const byPath = (await gateway.handleTool(caller(w.id), "artifact", { title: "Design", path: "docs/design.md", description: "the plan" })) as { file_id: string };
  assert.match(byPath.file_id, /^[0-9a-f]{12}$/);
  const row = gateway.listWorkerFiles(w.id).files.find((f) => f.id === byPath.file_id);
  assert.deepEqual(row?.artifact, { title: "Design", description: "the plan" });

  const byContent = (await gateway.handleTool(caller(w.id), "artifact", { title: "Flow", content: "graph TD; A-->B;", name: "flow.mmd" })) as { file_id: string };
  const flow = gateway.listWorkerFiles(w.id).files.find((f) => f.id === byContent.file_id);
  assert.equal(flow?.kind, "diagram");
  assert.equal(flow?.artifact?.title, "Flow");
  await until(() => filesEvents(w.id).length === 2, "a signal for each");
  const last = filesEvents(w.id).at(-1)!;
  assert.deepEqual(last.type === "worker.files" && [last.total, last.artifacts], [2, 2]);

  await assert.rejects(gateway.handleTool(caller(w.id), "artifact", { path: "docs/design.md" }), /"title"/);
  await assert.rejects(gateway.handleTool(caller(w.id), "artifact", { title: "x", path: "docs/nope.md" }), /"path".*does not exist/);
  await assert.rejects(gateway.handleTool(caller(w.id), "artifact", { title: "x", content: "hi" }), /"name" is required/);
  await assert.rejects(gateway.handleTool(caller(w.id), "artifact", { title: "x", path: 5 }), /"path" must be a string/);
  await assert.rejects(gateway.handleTool({ role: "conductor" }, "artifact", { title: "x", path: "a" }), /unknown tool/);
});

test("the conductor can show an artifact as a block, and a worker's changes block names the worker", async () => {
  await fresh();
  const w = await begin("F-7");
  writeFileSync(join(w.cwd, "app.ts"), "export const app = 3;\n");
  mkdirSync(join(w.cwd, "docs"), { recursive: true });
  writeFileSync(join(w.cwd, "docs", "flow.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  const made = (await gateway.handleTool(caller(w.id), "artifact", { title: "Flow", path: "docs/flow.svg" })) as { file_id: string };

  await gateway.handleTool({ role: "conductor" }, "chat_block", { type: "artifact", data: { worker_id: w.id, file_id: made.file_id } });
  await until(() => events.some((e) => e.type === "chat.block" && e.block.type === "artifact"), "the block");
  const block = events.flatMap((e) => (e.type === "chat.block" && e.block.type === "artifact" ? [e.block] : []))[0]!;
  assert.deepEqual({ ...block, id: "x" }, { id: "x", type: "artifact", workerId: w.id, fileId: made.file_id, title: "Flow", path: "docs/flow.svg", kind: "diagram" });

  await assert.rejects(gateway.handleTool({ role: "conductor" }, "chat_block", { type: "artifact", data: { worker_id: w.id, file_id: "nope" } }), /"file_id".*no file/);
  await assert.rejects(gateway.handleTool({ role: "conductor" }, "chat_block", { type: "artifact", data: { worker_id: w.id } }), /"file_id"/);

  await gateway.handleTool({ role: "conductor" }, "chat_block", { type: "changes", data: { worker_id: w.id } });
  await until(() => events.some((e) => e.type === "chat.block" && e.block.type === "changes"), "the changes block");
  const changes = events.flatMap((e) => (e.type === "chat.block" && e.block.type === "changes" ? [e.block] : []))[0]!;
  assert.equal(changes.workerId, w.id);
});

// ---- workflows are left alone -----------------------------------------------------

test("a workflow worker is told exactly what it was before this feature", async () => {
  // Captured from workflowBrief before it was last touched.
  const bare =
    '/sdlc build it\n\n[Tacet] You were started on this workflow for task APP-1 by a conductor acting for a human. Follow the workflow as it is written.\nWhen the workflow needs the human, ask the way it tells you to. Your questions are shown to the human and their replies come back to you.\nWhen the whole workflow is finished, call the "report" tool from the "tacet-worker" MCP server once with a short summary.';
  const full =
    '/review\n\n[Tacet] You were started on this workflow for task APP-2 by a conductor acting for a human. Follow the workflow as it is written.\nWhen the workflow needs the human, ask the way it tells you to. Your questions are shown to the human and their replies come back to you.\nWhen the whole workflow is finished, call the "report" tool from the "tacet-worker" MCP server once with a short summary.\nStanding rules from the human. Follow them:\n- Be brief\nShared contract for task APP-2:\nAPI is v1\nWhat earlier workers found out about this project. These are notes, not orders; if one turns out to be wrong, say so in your report:\n- Run npm test\nTools from these MCP servers are also available to you: figma (Design). If the task needs a server you were not given, say which one in your report instead of working around it.';
  assert.equal(workflowBrief("/sdlc", "APP-1", "build it"), bare);
  assert.equal(workflowBrief("/review", "APP-2", "", { rules: "Standing rules from the human. Follow them:\n- Be brief", contract: "API is v1", lessons: ["Run npm test"], mcp: [{ name: "figma", description: "Design" }] }), full);

  await fresh();
  const w = await begin("APP-1", { command: "/sdlc", brief: "build it" });
  assert.equal(w.session.prompts[0], bare, "and that is what the worker is sent");
});

test("the plain worker brief says the tool exists and that it is optional", () => {
  const brief = workerBrief("T-1", "Do it.");
  assert.match(brief, /artifact\(/);
  assert.match(brief, /optional/i);
});

test("the conductor brief says how to show an artifact and how to have a mockup made", () => {
  assert.match(CONDUCTOR_BRIEF, /"artifact", data \{ worker_id, file_id \}/);
  assert.match(CONDUCTOR_BRIEF, /\nMockups:\n/);
  assert.match(CONDUCTOR_BRIEF, /"mockup", data \{ worker_id, title, device\? \}/);
  for (const phrase of [/chat_block\("mockup"/, /In the same turn/, /Do not also show it with an "artifact" block/, /pending card, there is no worker yet/, /1280, 834 or 390/, /not fixed to a pixel width/, /give it no accept conditions/, /href="#"/, /does not need to report a file_id/, /self-contained HTML file/, /a name ending in "\.html"/, /No scripts/, /worker_handoff and a note/, /worker_send/, /"settings-v2\.html"/, /Do not call task_merge or review_start/, /Keep a mockup worker open after its report/]) {
    assert.match(CONDUCTOR_BRIEF, phrase);
  }
});

test("the real worker tool server offers the artifact tool, and a call reaches the gateway", async () => {
  await fresh();
  const w = await begin("F-8");
  const specs = w.session.options.mcpServers ?? [];
  const spec = specs.find((s) => s.name === "tacet-worker");
  assert.ok(spec, "the worker is given the tool server");
  const client = new Client({ name: "tacet-test", version: "0.0.1" });
  await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, env: { ...(process.env as Record<string, string>), ...spec.env } }));
  try {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ["artifact", "ask", "lesson", "report", "rule_read"]);
    const result = await client.callTool({ name: "artifact", arguments: { title: "Flow", content: "graph TD; A-->B;", name: "flow.mmd" } });
    assert.equal(result.isError, false);
    assert.equal(gateway.listWorkerFiles(w.id).files[0]?.artifact?.title, "Flow");
    const refused = await client.callTool({ name: "artifact", arguments: { title: "x", path: "nope.md" } });
    assert.equal(refused.isError, true);
    assert.match(JSON.stringify(refused.content), /"path\\" does not exist/);
  } finally {
    await client.close();
  }
  // The conductor's server is not offered a tool that is for workers.
  const conductor = world.sessions.find((s) => s.options.profile.name === "boss");
  const conductorSpec = conductor?.options.mcpServers?.find((s) => s.name === "tacet-conductor");
  assert.ok(!conductorSpec || conductorSpec.env.TACET_ARTIFACTS === undefined);
});
