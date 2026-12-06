/**
 * Reading a rule's file: the path check, where the text comes from, and the worker's rule_read tool.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, Rule } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { DOC_LIMIT, findRule, parseDoc, readRuleDoc, ruleName } from "../src/rules/doc.js";
import { ruleInput } from "../src/rules/when.js";

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  prompts = 0;
  constructor(readonly options: StartSessionOptions) {}
  async prompt() {
    this.prompts += 1;
    this.options.hooks.onUpdate({ kind: "text", text: "Done." });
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

const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
let repo: string;
let outside: string;
let world: World;
let gateway: Gateway;
let workerId: string;
let workerCwd: string;
let ruleId: string;
let goneId: string;
let plainId: string;
let longId: string;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const asWorker = (id: string, rule: string) => gateway.handleTool({ role: "worker", workerId: id }, "rule_read", { rule }) as Promise<any>;
const info = async (id: string) => (await gateway.listWorkers()).find((w) => w.id === id)!;

before(async () => {
  repo = mkdtempSync(join(tmpdir(), "tacet-ruledoc-"));
  outside = mkdtempSync(join(tmpdir(), "tacet-ruledoc-out-"));
  git(repo, "init", "-b", "main");
  mkdirSync(join(repo, "docs"));
  writeFileSync(join(repo, "docs/style.md"), "original\n");
  writeFileSync(join(repo, "docs/long.md"), "x".repeat(25_000));
  writeFileSync(join(outside, "secret.md"), "secret");
  symlinkSync(join(outside, "secret.md"), join(repo, "docs/escape.md"));
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  symlinkSync(join(outside, "secret.md"), join(repo, "docs/linked.md"));
  symlinkSync("style.md", join(repo, "docs/inside.md"));
  git(repo, "add", ".");
  git(repo, "commit", "-m", "init");

  world = new World();
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(repo, ".tacet", "rules.json"),
    checks: [],
  });
  await gateway.listen();
  ruleId = (await gateway.addRule({ text: "Follow the UI style.", title: "UI style", doc: "docs/style.md", when: {}, kind: "instruction" })).id;
  goneId = (await gateway.addRule({ text: "Keep it tidy.", title: "Tidy", doc: "docs/gone.md", when: { roles: ["conductor"] }, kind: "instruction" })).id;
  plainId = (await gateway.addRule({ text: "No file here.", title: "Plain", when: {}, kind: "instruction" })).id;
  longId = (await gateway.addRule({ text: "Long one.", title: "Long", doc: "docs/long.md", when: {}, kind: "instruction" })).id;
  const started = await gateway.startWorker({ taskId: "DOC-1", brief: "do the thing" });
  workerId = started.id;
  for (let i = 0; i < 200 && !world.sessions.at(-1)?.prompts; i++) await pause(25);
  const w = await info(workerId);
  workerCwd = w.cwd;
  // The worker rewrites the file in its own worktree.
  writeFileSync(join(workerCwd, "docs/style.md"), "EDITED");
  // The project folder's copy differs from the committed one, so base and project give different text.
  writeFileSync(join(repo, "docs/style.md"), "PROJECT EDIT");
});
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
  rmSync(outside, { recursive: true, force: true, maxRetries: 5 });
});

test("a doc path must stay inside the project", () => {
  for (const bad of ["", "/etc/passwd", "../x.md", "docs/../../x.md", "C:\\x.md", "docs/", ".", "./x.md", "docs//x.md"]) assert.throws(() => parseDoc(bad));
  assert.equal(parseDoc("docs\\style.md"), "docs/style.md");
});

test("a rule's doc is checked wherever a rule comes in, and an empty one is absent", () => {
  assert.throws(() => ruleInput({ text: "t", doc: "../x.md" }), /doc/);
  assert.equal(ruleInput({ text: "t", doc: "docs\\style.md" }).doc, "docs/style.md");
  assert.equal(ruleInput({ text: "t", doc: "   " }).doc, undefined);
});

test("the copy from the worker's base wins over its own edit", async () => {
  const w = await info(workerId);
  assert.ok(w.baseCommit);
  const got = await readRuleDoc(repo, w, "docs/style.md");
  assert.deepEqual([got!.content, got!.from], ["original\n", "base"]);
});

test("a file not committed yet is read from the project folder", async () => {
  writeFileSync(join(repo, "docs/new.md"), "fresh");
  const got = await readRuleDoc(repo, await info(workerId), "docs/new.md");
  assert.deepEqual([got!.content, got!.from], ["fresh", "project"]);
});

test("a long file is cut and says so", async () => {
  const got = await readRuleDoc(repo, undefined, "docs/long.md");
  assert.deepEqual([got!.content.length, got!.truncated, got!.from], [DOC_LIMIT, true, "project"]);
  assert.equal((await readRuleDoc(repo, undefined, "docs/style.md"))!.truncated, false);
});

test("a missing file, a folder, a symlink out of the project and a bad path are all undefined", async () => {
  assert.equal(await readRuleDoc(repo, undefined, "docs/nope.md"), undefined);
  assert.equal(await readRuleDoc(repo, undefined, "docs"), undefined);
  assert.equal(await readRuleDoc(repo, undefined, "docs/escape.md"), undefined);
  assert.equal(await readRuleDoc(repo, undefined, "../x.md"), undefined);
});

const rules = [
  { id: "a1", title: "UI style", text: "t", kind: "instruction", when: {} },
  { id: "c3", text: "no title", kind: "instruction", when: {} },
] as unknown as Rule[];

test("a rule is found by id, then by title, and a shared title is refused with both ids", () => {
  assert.equal(findRule(rules, "a1").id, "a1");
  assert.equal(findRule(rules, "ui STYLE").id, "a1");
  assert.equal(findRule(rules, "c3").id, "c3");
  assert.throws(() => findRule([...rules, { ...rules[0]!, id: "b2" }], "UI style"), /a1.*b2/);
  assert.throws(() => findRule(rules, "nope"), /no rule.*nope/);
  assert.equal(ruleName(rules[0]!), "UI style");
  assert.equal(ruleName(rules[1]!), "c3");
});

test("rule_read gives the text and the file, and is remembered", async () => {
  const got = await asWorker(workerId, "UI style");
  assert.equal(got.rule, "UI style");
  assert.equal(got.text, "Follow the UI style.");
  assert.deepEqual([got.doc.path, got.doc.content, got.doc.truncated], ["docs/style.md", "original\n", false]);
  await asWorker(workerId, ruleId);
  const w = await info(workerId);
  assert.deepEqual(w.rulesRead, [ruleId]);
  assert.equal(w.measure!.calls!.rule_read, 2);
});

test("rule_read on a rule whose file is gone still answers and counts as read, whatever the rule's when says", async () => {
  const got = await asWorker(workerId, "Tidy");
  assert.deepEqual(got.doc, { path: "docs/gone.md", missing: true });
  assert.match(got.message, /not found/);
  assert.ok((await info(workerId)).rulesRead!.includes(goneId));
});

test("rule_read on a rule with no file returns the text alone, and a long file says it was cut", async () => {
  const plain = await asWorker(workerId, "Plain");
  assert.deepEqual([plain.rule, plain.text, plain.doc], ["Plain", "No file here.", undefined]);
  assert.ok((await info(workerId)).rulesRead!.includes(plainId));
  const long = await asWorker(workerId, "Long");
  assert.deepEqual([long.doc.content.length, long.doc.truncated], [DOC_LIMIT, true]);
  assert.match(long.message, /cut/);
  assert.ok((await info(workerId)).rulesRead!.includes(longId));
});

test("rule_read refuses a name nothing matches", async () => {
  await assert.rejects(asWorker(workerId, "nope"), /no rule/);
});

test("at the base, a folder and a committed symlink are not returned as listings or as target names", async () => {
  const w = await info(workerId);
  assert.ok(w.baseCommit);
  assert.equal(await readRuleDoc(repo, w, "docs"), undefined);
  assert.equal(await readRuleDoc(repo, w, "docs/"), undefined);
  assert.equal(await readRuleDoc(repo, w, "docs/linked.md"), undefined, "a symlink out of the project");
  // A symlink inside the project is read through the project folder, never as its target's name.
  const inside = await readRuleDoc(repo, w, "docs/inside.md");
  assert.deepEqual([inside?.from, inside?.content], ["project", "PROJECT EDIT"]);
});

async function reviewerOf(id: string): Promise<string> {
  // A report from a worker on its own branch is held while Tacet reads what it changed for the rules with a file.
  for (let i = 0; i < 200 && !gateway.isQuiet(); i++) await pause(25);
  const before = world.sessions.length;
  const started = (await gateway.handleTool({ role: "conductor" }, "review_start", { worker_id: id })) as { reviewer_id: string };
  for (let i = 0; i < 200 && world.sessions.length === before; i++) await pause(25);
  return started.reviewer_id;
}

test("a reviewer reads at the base of the worker it reviews, and it is recorded on the reviewer", async () => {
  const reviewer = await reviewerOf(workerId);
  const got = await asWorker(reviewer, "UI style");
  assert.equal(got.doc.content, "original\n");
  const r = await info(reviewer);
  assert.deepEqual(r.rulesRead, [ruleId]);
  assert.equal(r.measure!.calls!.rule_read, 1);
});

test("a reviewer whose worker is gone reads the project folder's copy", async () => {
  const started = await gateway.startWorker({ taskId: "DOC-2", brief: "do the thing" });
  for (let i = 0; i < 200 && (await info(started.id)).state !== "idle"; i++) await pause(25);
  writeFileSync(join((await info(started.id)).cwd, "docs/style.md"), "EDITED");
  const reviewer = await reviewerOf(started.id);
  (gateway as any).live.delete(started.id);
  const got = await asWorker(reviewer, "UI style");
  assert.equal(got.doc.content, "PROJECT EDIT", "the project folder's copy, not the base");
  const r = await info(reviewer);
  assert.deepEqual(r.rulesRead, [ruleId]);
  assert.equal(r.measure!.calls!.rule_read, 1);
});
