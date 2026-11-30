/**
 * Landing a task in the human's branch, against temporary repositories: the card, the merge, and every way it is refused.
 * The project root is always a repository made here under the temp directory, never Tacet's own.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, Card, GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { landState } from "../src/git/merge.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

/** What the next worker writes into its worktree: by default a file of its own, so workers never collide. */
let script: Record<string, string> | undefined;

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions) {}
  async prompt(text: string) {
    this.prompts.push(text);
    if (this.options.profile.name !== "boss") {
      const files = script ?? { [`${this.options.cwd.slice(-6)}.txt`]: "work\n" };
      script = undefined;
      for (const [path, content] of Object.entries(files)) writeFileSync(join(this.options.cwd, path), content);
      this.options.hooks.onUpdate({ kind: "text", text: "Done." });
    }
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  async start(options: StartSessionOptions) {
    const session = new Session(options);
    this.sessions.push(session);
    return session;
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
const conductor = { role: "conductor" as const };
const scratch = mkdtempSync(join(tmpdir(), "tacet-land-"));
let made = 0;
let repo: string;
let world: World;
let gateway: Gateway | undefined;
let events: GatewayEvent[];
let auth: LocalTokenAuth;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const commit = (message: string) => {
  git(repo, "add", "-A");
  git(repo, "commit", "-m", message);
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 240 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const told = () => (world.sessions.find((s) => s.options.profile.name === "boss")?.prompts ?? []).join("\n");
const landCards = () => gateway!.listCards().filter((c) => c.kind === "land");

/** HEAD, the branch, the index, the stash and every file the folder holds, tracked or not: what a refusal must leave as it was. */
function snap(): string {
  const files = git(repo, "ls-files", "-co", "--exclude-standard")
    .split("\n")
    .filter(Boolean)
    .sort()
    .map((f) => `${f}=${readFileSync(join(repo, f), "utf8")}`);
  return JSON.stringify({
    head: git(repo, "rev-parse", "HEAD"),
    branch: git(repo, "branch", "--show-current"),
    status: git(repo, "status", "--porcelain=v1", "-uall"),
    index: git(repo, "ls-files", "-s"),
    stash: git(repo, "stash", "list"),
    gitFiles: ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"].map((f) => existsSync(join(repo, ".git", f))),
    files,
  });
}

/** A fresh repository on `main` with one commit, and a gateway whose project root is it. */
async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  repo = join(scratch, `repo-${++made}`);
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  // Whatever the machine's setting, so that "byte for byte" means the bytes this test wrote.
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  commit("init");
  world = new World();
  events = [];
  auth = new LocalTokenAuth();
  gateway = new Gateway({
    auth,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: repo,
    conductorProfile: "boss",
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(repo, ".tacet", "rules.json"),
    checks: [],
    pr: { pollSeconds: 3600 },
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}
after(async () => {
  await gateway?.shutdown();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

/** A worker on `task` finishes and its changes are merged into the integration branch. Returns what task_merge said. */
async function mergedTask(task: string, files?: Record<string, string>): Promise<{ merged: boolean; location?: string }> {
  const merged = await startedTask(task, files);
  return (await gateway!.handleTool(conductor, "task_merge", { worker_id: merged })) as { merged: boolean; location?: string };
}

/** A worker that has finished its turn and is idle with changes of its own; not merged. Returns its id. */
async function startedTask(task: string, files?: Record<string, string>): Promise<string> {
  script = files;
  const worker = await gateway!.startWorker({ taskId: task, brief: "do the thing" });
  await until(() => {
    const info = gateway!.readWorker(worker.id).worker;
    return info.state === "idle" && info.turns === 1 && info.verification?.status !== "running";
  }, "the worker to finish");
  return worker.id;
}

const ask = (task: string) => gateway!.handleTool(conductor, "task_land", { task }) as Promise<{ pending_card?: string; checking?: boolean; refused?: string; raised?: boolean }>;
const failures = () => events.filter((e) => e.type === "task.land_failed") as Array<Extract<GatewayEvent, { type: "task.land_failed" }>>;

test("a clean land: nothing happens until the card is answered, then one merge commit is made and everyone is told", async () => {
  await fresh();
  await gateway!.handleTool(conductor, "ledger_record", { task: "notes-1", goal: "Add the notes page" });
  const merged = await mergedTask("notes-1");
  assert.equal(merged.location, "This is on branch tacet/notes-1. It is not in the human's branch (main) yet.");
  const [before] = (await gateway!.dashboard.tasks()).filter((t) => t.task === "notes-1");
  assert.deepEqual([before!.landing, before!.canLand, before!.landBranch], ["unlanded", true, "main"]);

  const start = snap();
  const asked = await ask("notes-1");
  const [card] = landCards();
  assert.equal(asked.pending_card, card!.id);
  assert.equal(card!.title, "Merge notes-1 into main?");
  assert.match(card!.body, /^1 file, 1 line added, 0 removed, from 1 worker\.\n\nThis changes the files in your project folder\.\n\nTo undo: `git reset --hard ORIG_HEAD` \(before you commit anything else\)\.$/);
  assert.deepEqual(card!.options, [{ id: "merge", label: "Merge into main" }, { id: "no", label: "Not now" }]);
  assert.equal(card!.defaultOption, undefined);
  assert.equal(card!.allowText, false);
  assert.equal(card!.taskId, "notes-1");
  assert.equal(snap(), start, "asking changes nothing");
  assert.equal((await ask("notes-1")).pending_card, card!.id, "asking twice raises one card");
  assert.equal(landCards().length, 1);

  await gateway!.answerCard(card!.id, { optionId: "merge" });
  const sha = git(repo, "rev-parse", "HEAD");
  assert.equal(git(repo, "log", "-1", "--format=%s"), "Merge tacet/notes-1: Add the notes page");
  assert.equal(git(repo, "rev-list", "--parents", "-n1", "HEAD").split(" ").length, 3, "a merge commit, with two parents");
  assert.equal(git(repo, "branch", "--show-current"), "main");
  assert.equal(git(repo, "status", "--porcelain=v1", "-uall"), "");
  assert.ok(events.some((e) => e.type === "task.landed" && e.task === "notes-1" && e.branch === "main" && e.sha === sha));
  await until(() => told().includes(`notes-1 is now in main (${sha.slice(0, 7)}).`), "the conductor to be told");
  // Straight away, with no waiting for a refresh: the Dashboard's landed check has flipped, and nothing more is offered. (The
  // worker is still open, so the task's outcome stays "active" until it is stopped.)
  const [after] = (await gateway!.dashboard.tasks()).filter((t) => t.task === "notes-1");
  assert.deepEqual([after!.landing, after!.canLand, after!.landBranch], ["landed", false, undefined]);
  // Nothing was removed, and nothing was pushed (the repository has no remote to push to).
  assert.ok(git(repo, "rev-parse", "--verify", "refs/heads/tacet/notes-1"));
  assert.ok(existsSync(join(repo, ".tacet", "local", "worktrees", "notes-1-integration")));
  // Merging the same work again says it is already there.
  const [worker] = (await gateway!.listWorkers()).filter((w) => w.taskId === "notes-1");
  const again = (await gateway!.handleTool(conductor, "task_merge", { worker_id: worker!.id })) as { location: string };
  assert.equal(again.location, "This is on branch tacet/notes-1. It is already in the human's branch (main).");
  assert.equal((await ask("notes-1")).refused, "notes-1 is already in main.");
});

test("the Dashboard's route raises the same card, answers a refusal in words, and does not merge until the card is answered", async () => {
  await fresh();
  await mergedTask("notes-2");
  const post = (task: string) => fetch(`${gateway!.url}/v1/tasks/${encodeURIComponent(task)}/land`, { method: "POST", headers: { authorization: `Bearer ${auth.token}` } });
  const start = snap();

  const missing = await post("no-such-task");
  assert.equal(missing.status, 404);
  const res = await post("notes-2");
  assert.equal(res.status, 200);
  const body = (await res.json()) as { ok: boolean; result: { pending_card: string } };
  const [card] = landCards();
  assert.equal(body.result.pending_card, card!.id);
  assert.equal(card!.kind, "land");
  assert.equal(card!.title, "Merge notes-2 into main?");
  assert.equal(snap(), start);
  assert.equal(((await (await post("notes-2")).json()) as { result: { pending_card: string } }).result.pending_card, card!.id, "the route and the tool share one card");
  assert.equal((await ask("notes-2")).pending_card, card!.id);

  // The same card answered through the same route as every card.
  const answered = await fetch(`${gateway!.url}/v1/cards/${card!.id}/answer`, { method: "POST", headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" }, body: JSON.stringify({ optionId: "merge" }) });
  assert.equal(answered.status, 200);
  assert.equal(git(repo, "log", "-1", "--format=%s"), "Merge tacet/notes-2");

  const refused = await post("notes-2");
  assert.equal(refused.status, 409);
  assert.equal(((await refused.json()) as { error: string }).error, "notes-2 is already in main.");
  assert.equal(landCards().length, 0);
});

test("'Not now' changes nothing and the conductor is told", async () => {
  await fresh();
  await mergedTask("notes-3");
  const start = snap();
  await ask("notes-3");
  await gateway!.answerCard(landCards()[0]!.id, { optionId: "no" });
  assert.equal(snap(), start);
  assert.equal(events.filter((e) => e.type === "task.landed" || e.type === "task.land_failed").length, 0);
  await until(() => /answered the card about merging notes-3 into their branch: Not now\. Nothing was changed\./.test(told()), "the conductor to be told");
  // It can be asked again.
  assert.ok((await ask("notes-3")).pending_card);
});

test("trust mode does not skip the card: it is raised, and nothing merges until the human answers", async () => {
  for (const trustMode of ["trust", "standard", "ask"] as const) {
    await fresh({ trustMode });
    await mergedTask("notes-4");
    const start = snap();
    assert.ok((await ask("notes-4")).pending_card);
    await pause(150);
    assert.equal(landCards().length, 1, `${trustMode}: the card is still open`);
    assert.equal(landCards()[0]!.status, "open");
    assert.equal(snap(), start, `${trustMode}: nothing merged`);
    assert.equal(events.filter((e) => e.type === "task.landed").length, 0);
  }
});

test("every refusal says why, raises no card, and leaves HEAD, the index, the stash and the files as they were", async () => {
  type Case = { name: string; setup: () => Promise<void> | void; says: RegExp; task?: string };
  const diverge = () => {
    git(repo, "checkout", "-b", "other");
    writeFileSync(join(repo, "app.txt"), "other\n");
    commit("other");
    git(repo, "checkout", "main");
    writeFileSync(join(repo, "app.txt"), "main\n");
    commit("main");
  };
  const failing = (...args: string[]) => {
    try {
      git(repo, ...args);
    } catch {
      // a conflict is the point
    }
  };
  const cases: Case[] = [
    { name: "tracked changes", setup: () => writeFileSync(join(repo, "app.txt"), "edited\n"), says: /^Your project folder has uncommitted changes to tracked files \(app\.txt\)\. Commit or stash them first\.$/ },
    { name: "a detached HEAD", setup: () => void git(repo, "checkout", "--detach"), says: /not on a branch \(HEAD is detached\)/ },
    { name: "a merge in progress", setup: () => (diverge(), failing("merge", "other")), says: /in the middle of a merge/ },
    { name: "a cherry-pick in progress", setup: () => (diverge(), failing("cherry-pick", "other")), says: /in the middle of a cherry-pick/ },
    { name: "a rebase in progress", setup: () => (diverge(), git(repo, "checkout", "other"), failing("rebase", "main")), says: /in the middle of a rebase/ },
    {
      name: "a revert in progress",
      setup: () => {
        writeFileSync(join(repo, "app.txt"), "one\n");
        commit("one");
        writeFileSync(join(repo, "app.txt"), "two\n");
        commit("two");
        failing("revert", "HEAD~1");
      },
      says: /in the middle of a revert/,
    },
    { name: "a bisect in progress", setup: () => void git(repo, "bisect", "start"), says: /in the middle of a bisect/ },
    { name: "a task with no integration branch", setup: () => {}, says: /^other-task has no integration branch yet; merge its workers' branches with task_merge first\.$/, task: "other-task" },
  ];
  for (const c of cases) {
    await fresh();
    await mergedTask("notes-5");
    await c.setup();
    const start = snap();
    const result = await ask(c.task ?? "notes-5");
    assert.match(result.refused ?? "", c.says, c.name);
    assert.equal(result.raised, false, c.name);
    assert.equal(result.pending_card, undefined, c.name);
    assert.equal(landCards().length, 0, `${c.name}: no card`);
    assert.equal(snap(), start, `${c.name}: the folder is as it was`);
  }
});

test("an open worker with changes that are not merged refuses, by name; one with nothing to lose does not", async () => {
  await fresh();
  await mergedTask("notes-6");
  const open = await startedTask("notes-6");
  const start = snap();
  const result = await ask("notes-6");
  assert.match(result.refused ?? "", new RegExp(`^Worker ${open}( \\(.+\\))? is still open on notes-6 with changes that are not merged yet\\. Stop it or merge it first\\.$`));
  assert.equal(landCards().length, 0);
  assert.equal(snap(), start);
  // Merged, it no longer stands in the way.
  await gateway!.handleTool(conductor, "task_merge", { worker_id: open });
  assert.ok((await ask("notes-6")).pending_card);
});

test("an untracked file does not refuse, and is still there afterwards", async () => {
  await fresh();
  await mergedTask("notes-7");
  writeFileSync(join(repo, "scratch.txt"), "mine\n");
  assert.ok((await ask("notes-7")).pending_card);
  await gateway!.answerCard(landCards()[0]!.id, { optionId: "merge" });
  assert.equal(readFileSync(join(repo, "scratch.txt"), "utf8"), "mine\n");
  assert.equal(git(repo, "log", "-1", "--format=%s"), "Merge tacet/notes-7");
});

test("a conflict is aborted, the files are named, and the folder is as it was", async () => {
  await fresh();
  await mergedTask("notes-8", { "app.txt": "theirs\n" });
  writeFileSync(join(repo, "app.txt"), "mine\n");
  commit("my change");
  const start = snap();
  await ask("notes-8");
  await gateway!.answerCard(landCards()[0]!.id, { optionId: "merge" });
  assert.equal(snap(), start);
  assert.equal(existsSync(join(repo, ".git", "MERGE_HEAD")), false);
  assert.deepEqual(failures().map((f) => [f.task, f.branch, f.files, f.restored, f.reason]), [["notes-8", "main", ["app.txt"], true, "notes-8 does not merge cleanly into main: app.txt. Nothing was changed."]]);
  await until(() => told().includes("notes-8 does not merge cleanly into main: app.txt. Nothing was changed."), "the conductor to be told");
  assert.equal(events.filter((e) => e.type === "task.landed").length, 0);
  // Still not in the branch, and it can be asked for again once it is fixed.
  assert.equal((await gateway!.dashboard.tasks()).find((t) => t.task === "notes-8")!.canLand, true);
});

test("an untracked file the merge would overwrite is reported by git, aborted, and left alone", async () => {
  await fresh();
  await mergedTask("notes-9", { "brand-new.txt": "theirs\n" });
  writeFileSync(join(repo, "brand-new.txt"), "mine, not tracked\n");
  const start = snap();
  assert.ok((await ask("notes-9")).pending_card, "an untracked file alone does not refuse");
  await gateway!.answerCard(landCards()[0]!.id, { optionId: "merge" });
  assert.equal(snap(), start);
  assert.equal(readFileSync(join(repo, "brand-new.txt"), "utf8"), "mine, not tracked\n");
  assert.deepEqual(failures().map((f) => [f.files, f.restored]), [[["brand-new.txt"], true]]);
  assert.match(failures()[0]!.reason, /^notes-9 could not be merged into main: files in the project folder are in the way \(brand-new\.txt\)\. Nothing was changed\.$/);
});

test("a hook that fails the merge is reported with its output, and the folder is as it was", async () => {
  await fresh();
  await mergedTask("notes-10");
  writeFileSync(join(repo, ".git", "hooks", "pre-merge-commit"), "#!/bin/sh\necho 'lint says no' >&2\nexit 1\n", { mode: 0o755 });
  const start = snap();
  await ask("notes-10");
  await gateway!.answerCard(landCards()[0]!.id, { optionId: "merge" });
  assert.equal(snap(), start);
  assert.equal(failures().length, 1);
  assert.match(failures()[0]!.reason, /^notes-10 could not be merged into main: .*lint says no.* Nothing was changed\.$/);
  assert.equal(failures()[0]!.restored, true);
});

test("the checkout is looked at again when the card is answered: a change made while it sat open is caught", async () => {
  const changes: Array<[string, () => void, RegExp]> = [
    ["a tracked file was edited", () => writeFileSync(join(repo, "app.txt"), "edited since\n"), /^notes-11 was not merged: Your project folder has uncommitted changes to tracked files \(app\.txt\)\./],
    ["HEAD was detached", () => void git(repo, "checkout", "--detach"), /^notes-11 was not merged: Your project folder is not on a branch/],
    ["the work arrived another way", () => void git(repo, "merge", "--no-ff", "-m", "by hand", "tacet/notes-11"), /^notes-11 was not merged: notes-11 is already in main\./],
  ];
  for (const [what, change, says] of changes) {
    await fresh();
    await mergedTask("notes-11");
    await ask("notes-11");
    const card = landCards()[0]!;
    change();
    const start = snap();
    await gateway!.answerCard(card.id, { optionId: "merge" });
    assert.equal(snap(), start, `${what}: the answer changed nothing`);
    assert.equal(events.filter((e) => e.type === "task.landed").length, 0, what);
    assert.match(failures()[0]?.reason ?? "", says, what);
    await until(() => told().includes(failures()[0]!.reason), `${what}: the conductor to be told`);
  }
});

test("landState reads the checkout: branch, work in progress and tracked changes", async () => {
  await fresh();
  await mergedTask("notes-12");
  assert.deepEqual(await landState(repo, "notes-12", []), { branch: "main", hasCommits: true, hasIntegration: true, alreadyIn: false, openWorkers: [], dirtyTracked: [] });
  writeFileSync(join(repo, "untracked.txt"), "x\n");
  assert.deepEqual((await landState(repo, "notes-12", [])).dirtyTracked, [], "untracked files are not tracked changes");
  writeFileSync(join(repo, "app.txt"), "edited\n");
  git(repo, "mv", ".gitignore", "renamed.gitignore");
  assert.deepEqual((await landState(repo, "notes-12", [])).dirtyTracked.sort(), ["app.txt", "renamed.gitignore"]);
  assert.equal((await landState(repo, "never-merged", [])).hasIntegration, false);
});

/** A check that logs where it ran and exits as the test says, so runs on the integration branch can be told from workers'. */
function checkScript(): { command: string; log: string; exit: (code: number) => void; runsOnIntegration: () => number } {
  const dir = mkdtempSync(join(scratch, "check-"));
  const log = join(dir, "log.txt");
  const file = join(dir, "check.js");
  writeFileSync(file, `require("fs").appendFileSync(${JSON.stringify(log)}, process.cwd() + "\\n"); process.exit(Number(process.env.LAND_TEST_EXIT || 0));\n`);
  return {
    command: `node "${file}"`,
    log,
    exit: (code) => void (process.env.LAND_TEST_EXIT = String(code)),
    runsOnIntegration: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l.endsWith("-integration")).length : 0),
  };
}

test("checks run on the integration branch before the card, only when it has moved; the card says how they went", async () => {
  const check = checkScript();
  check.exit(0);
  await fresh({ checks: [{ name: "test", command: check.command }] });
  await mergedTask("notes-13");
  assert.equal(check.runsOnIntegration(), 0);

  const asked = await ask("notes-13");
  assert.equal(asked.checking, true, "the conductor is not kept waiting");
  assert.equal(asked.pending_card, undefined);
  assert.equal((await ask("notes-13")).checking, true, "asking while they run starts nothing new");
  await until(() => landCards().length === 1, "the card, after the checks");
  assert.equal(check.runsOnIntegration(), 1);
  const card = landCards()[0]!;
  assert.match(card.body, /\n\nThe project's checks passed on the integration branch\.$/);
  assert.deepEqual(card.options.map((o) => o.label), ["Merge into main", "Not now"]);
  assert.equal(card.defaultOption, undefined);

  // The branch has not moved, so asking again does not run them again, and the card comes at once.
  await gateway!.answerCard(card.id, { optionId: "no" });
  assert.ok((await ask("notes-13")).pending_card);
  assert.equal(check.runsOnIntegration(), 1);
  await gateway!.answerCard(landCards()[0]!.id, { optionId: "no" });

  // Once it has moved, they run again.
  await mergedTask("notes-13");
  assert.equal((await ask("notes-13")).checking, true);
  await until(() => landCards().length === 1, "the second card");
  assert.equal(check.runsOnIntegration(), 2);
  check.exit(0);
});

test("failing checks do not block: the merge option is renamed, the card says which fail, and the focus starts on 'Not now'", async () => {
  const check = checkScript();
  check.exit(0);
  await fresh({ checks: [{ name: "test", command: check.command }] });
  await mergedTask("notes-14");
  check.exit(1);
  assert.equal((await ask("notes-14")).checking, true);
  await until(() => landCards().length === 1, "the card");
  const card = landCards()[0]!;
  assert.match(card.body, /\n\nThe project's checks fail on the integration branch: test\. Merging is still your call\.$/);
  assert.deepEqual(card.options, [{ id: "merge", label: "Merge anyway" }, { id: "no", label: "Not now" }]);
  assert.equal(card.defaultOption, "no");
  // It is the human's branch: merging anyway merges.
  await gateway!.answerCard(card.id, { optionId: "merge" });
  assert.equal(git(repo, "log", "-1", "--format=%s"), "Merge tacet/notes-14");
  check.exit(0);
});

test("a task whose checks cannot be run in its worktree is still asked about, as not checked", async () => {
  const check = checkScript();
  check.exit(0);
  await fresh({ checks: [{ name: "test", command: check.command }] });
  await mergedTask("notes-15");
  rmSync(join(repo, ".tacet", "local", "worktrees", "notes-15-integration"), { recursive: true, force: true });
  git(repo, "worktree", "prune");
  const asked = await ask("notes-15");
  const card = landCards()[0] as Card;
  assert.equal(asked.pending_card, card.id);
  assert.match(card.body, /The project's checks have not been run on the integration branch\.$/);
});
