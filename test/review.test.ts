/**
 * A second agent, with none of the first one's context, reviews finished changes before they are merged.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent, PermissionDecision } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  closed = false;
  constructor(readonly options: StartSessionOptions, private readonly world: World) {}
  async prompt(text: string) {
    this.prompts.push(text);
    await this.world.onPrompt(this, text);
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {
    this.closed = true;
  }
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  onPrompt: (session: Session, text: string) => unknown = () => {};
  async start(options: StartSessionOptions) {
    const session = new Session(options, this);
    this.sessions.push(session);
    return session;
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "beta", agent: "beta", command: "x" },
];
let repo: string;
let world: World;
let gateway: Gateway;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const isReview = (text: string) => text.startsWith("You are a reviewer in Tacet");
const reports = () => events.flatMap((e) => (e.type === "worker.report" ? [{ workerId: e.workerId, ...e.report }] : []));
const report = (workerId: string, summary: string, status = "done") => gateway.handleTool({ role: "worker", workerId }, "report", { summary, status });

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  world = new World();
  events = [];
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha", "beta"],
    rulesFile: join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`),
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

/** A worker that writes a file and reports done. The reviewer's behaviour is set per test. */
async function finishedWorker(taskId: string, reviewer: (id: string, session: Session) => unknown, work: { tags?: string[]; files?: Record<string, string> } = {}): Promise<string> {
  world.onPrompt = async (session, text) => {
    const me = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
    if (isReview(text)) return reviewer(me.id, session);
    if (text.startsWith("You are a worker in Tacet")) {
      writeFileSync(join(me.cwd, "discount.js"), "exports.discount = (price) => price * 1.1;\n");
      for (const [path, content] of Object.entries(work.files ?? {})) {
        mkdirSync(dirname(join(me.cwd, path)), { recursive: true });
        writeFileSync(join(me.cwd, path), content);
      }
      await report(me.id, "Added discount().");
    }
  };
  const worker = await gateway.startWorker({ taskId, brief: "Add a discount(price) function that takes 10% off.", tags: work.tags });
  await until(() => reports().some((r) => r.workerId === worker.id), "the worker's report");
  await until(() => gateway.readWorker(worker.id).worker.state === "idle", "the worker to be idle");
  return worker.id;
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-review-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "base\n");
  mkdirSync(join(repo, "docs"));
  writeFileSync(join(repo, "docs", "ui.md"), "original\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("a reviewer starts cold in the worker's worktree, and its verdict is recorded on the work", async () => {
  await fresh();
  await gateway.handleTool(conductor, "task_contract_set", { task: "SHOP-1", contract: "Prices are integers in cents." });
  const id = await finishedWorker("SHOP-1", (me) => report(me, "Verdict: request changes\n\n1. discount.js:1 multiplies by 1.1, which adds 10% instead of taking it off."));

  const started = (await gateway.handleTool(conductor, "review_start", { worker_id: id, focus: "the arithmetic" })) as { reviewer_id: string; agent: string };
  const target = gateway.readWorker(id).worker;
  const reviewerInfo = gateway.readWorker(started.reviewer_id).worker;
  assert.deepEqual([reviewerInfo.cwd, reviewerInfo.isolated, reviewerInfo.reviewOf, reviewerInfo.phase, started.agent], [target.cwd, false, id, "review", "alpha"]);

  await until(() => gateway.readWorker(id).worker.review?.status === "changes_requested", "the verdict");
  const brief = world.sessions[1]!.prompts[0]!;
  assert.match(brief, new RegExp(`on top of commit ${target.baseCommit}`));
  assert.match(brief, /What the work was meant to do:\nAdd a discount\(price\) function that takes 10% off\./);
  assert.match(brief, /Prices are integers in cents\./);
  assert.match(brief, /look especially at:\nthe arithmetic/);
  assert.doesNotMatch(brief, /Added discount\(\)\./, "the reviewer is not shown the worker's own account");

  const review = gateway.readWorker(id).worker.review!;
  assert.deepEqual([review.by, review.agent], [started.reviewer_id, "alpha"]);
  assert.match(review.summary!, /multiplies by 1\.1/);
  const delivered = reports().find((r) => r.workerId === started.reviewer_id)!;
  assert.match(delivered.summary, new RegExp(`\\[Tacet\\] Review of worker ${id}'s changes: changes requested\\. Send these findings to worker ${id} with worker_send`));

  // Its job done, the reviewer closes itself; the work it reviewed is untouched.
  await until(() => gateway.readWorker(started.reviewer_id).worker.state === "stopped", "the reviewer to close");
  assert.equal(gateway.readWorker(id).worker.state, "idle");
  assert.equal(reports().filter((r) => r.workerId === started.reviewer_id).length, 1, "closing it adds no second report");
});

test("an approval allows the merge; changing the work afterwards discards the review", async () => {
  await fresh({ review: { mode: "required" } });
  const id = await finishedWorker("SHOP-2", (me) => report(me, "**Verdict:** approve\n\nRead discount.js and ran it by hand."));

  await assert.rejects(gateway.handleTool(conductor, "task_merge", { worker_id: id }), /does not merge without an approving review\. Call review_start/);
  await gateway.handleTool(conductor, "review_start", { worker_id: id });
  await until(() => gateway.readWorker(id).worker.review?.status === "approved", "the approval");
  assert.match(reports().at(-1)!.summary, /approved\. They can be merged with task_merge\./);

  // The worker is sent back in: what was approved is no longer what is there.
  world.onPrompt = () => {};
  await gateway.sendToWorker(id, "Also round to cents.");
  await until(() => gateway.readWorker(id).worker.turns === 2 && gateway.readWorker(id).worker.state === "idle", "the second turn");
  assert.equal(gateway.readWorker(id).worker.review, undefined);
  await assert.rejects(gateway.handleTool(conductor, "task_merge", { worker_id: id }), /does not merge without an approving review/);
});

test("in a project that requires review, changes that were sent back are not merged; once approved they are", async () => {
  await fresh({ review: { mode: "required" } });
  let verdict = "Verdict: request changes\n\n1. discount.js:1 is wrong.";
  const id = await finishedWorker("SHOP-3", (me) => report(me, verdict));
  await gateway.handleTool(conductor, "review_start", { worker_id: id });
  await until(() => gateway.readWorker(id).worker.review?.status === "changes_requested", "the first verdict");
  await assert.rejects(gateway.handleTool(conductor, "task_merge", { worker_id: id }), /asked for changes, and this project does not merge without an approving review/);

  verdict = "Verdict: approve\n\nChecked the arithmetic.";
  await until(() => world.sessions.filter((s) => s.closed).length === 1, "the first reviewer to close");
  await gateway.handleTool(conductor, "review_start", { worker_id: id });
  await until(() => gateway.readWorker(id).worker.review?.status === "approved", "the second verdict");
  const merged = (await gateway.handleTool(conductor, "task_merge", { worker_id: id })) as { merged: boolean };
  assert.equal(merged.merged, true);
});

test("without a requirement, merging is allowed unreviewed, but not while a review is running", async () => {
  await fresh();
  let release = () => {};
  const id = await finishedWorker("SHOP-4", () => new Promise<void>((resolve) => (release = resolve)));
  const started = (await gateway.handleTool(conductor, "review_start", { worker_id: id })) as { reviewer_id: string };
  await until(() => world.sessions.length === 2 && world.sessions[1]!.prompts.length === 1, "the review to begin");
  assert.equal(gateway.readWorker(id).worker.review?.status, "running");
  await assert.rejects(gateway.handleTool(conductor, "task_merge", { worker_id: id }), new RegExp(`being reviewed by worker ${started.reviewer_id}`));
  await assert.rejects(gateway.handleTool(conductor, "review_start", { worker_id: id }), /already reviewing/);

  // A reviewer that is stopped before it gives a verdict leaves the work unreviewed, and mergeable.
  release();
  await gateway.stopWorker(started.reviewer_id, { now: true });
  assert.equal(gateway.readWorker(id).worker.review, undefined);
  const merged = (await gateway.handleTool(conductor, "task_merge", { worker_id: id })) as { merged: boolean };
  assert.equal(merged.merged, true);
});

test("a report with no verdict counts as not reviewed", async () => {
  await fresh({ review: { mode: "required" } });
  const id = await finishedWorker("SHOP-5", (me) => report(me, "Looks fine to me overall."));
  await gateway.handleTool(conductor, "review_start", { worker_id: id });
  await until(() => gateway.readWorker(id).worker.review?.status === "unclear", "the report");
  assert.match(reports().at(-1)!.summary, /gave no clear verdict on worker .* so they count as not reviewed/);
  await assert.rejects(gateway.handleTool(conductor, "task_merge", { worker_id: id }), /does not merge without an approving review/);
});

test("who reviews: the named profile, else the project's review agent, else the worker's own agent", async () => {
  await fresh({ review: { agent: "beta" } });
  const id = await finishedWorker("SHOP-6", (me) => report(me, "Verdict: approve\n\nFine."));
  const first = (await gateway.handleTool(conductor, "review_start", { worker_id: id })) as { agent: string };
  assert.equal(first.agent, "beta");
  await until(() => gateway.readWorker(id).worker.review?.status === "approved", "the first review");
  await until(() => world.sessions.filter((s) => s.closed).length === 1, "the reviewer to close");
  const second = (await gateway.handleTool(conductor, "review_start", { worker_id: id, profile: "alpha" })) as { agent: string };
  assert.equal(second.agent, "alpha");
});

test("what cannot be reviewed is refused with the reason", async () => {
  await fresh();
  let release = () => {};
  world.onPrompt = () => new Promise<void>((resolve) => (release = resolve));
  const busy = await gateway.startWorker({ taskId: "SHOP-7", brief: "long job" });
  await until(() => world.sessions.length === 1 && world.sessions[0]!.prompts.length === 1, "the turn to begin");
  await assert.rejects(gateway.handleTool(conductor, "review_start", { worker_id: busy.id }), /still working/);
  release();
  await until(() => gateway.readWorker(busy.id).worker.state === "idle", "the worker to be idle");
  await assert.rejects(gateway.handleTool(conductor, "review_start", { worker_id: busy.id }), /changed no files, so there is nothing to review/);

  await fresh({ review: { mode: "off" } });
  const id = await finishedWorker("SHOP-8", () => {});
  await assert.rejects(gateway.handleTool(conductor, "review_start", { worker_id: id }), /reviews are turned off/);
});

test("a reviewer that asks to edit a file is refused", async () => {
  await fresh();
  let decision: PermissionDecision | undefined;
  const id = await finishedWorker("SHOP-9", async (me, session) => {
    decision = await session.options.hooks.onPermission({
      toolCallId: "t1",
      title: "Edit discount.js",
      toolKind: "edit",
      options: [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "no", name: "Reject", kind: "reject_once" },
      ],
    });
    await report(me, "Verdict: approve\n\nFine.");
  });
  await gateway.handleTool(conductor, "review_start", { worker_id: id });
  await until(() => decision !== undefined, "the permission decision");
  assert.deepEqual(decision, { outcome: "selected", optionId: "no", reason: "a reviewer may not change files" });
});

test("a worker that brought the task's merged work in is reviewed from there, not from its original base", async () => {
  await fresh();
  const id = await finishedWorker("SHOP-9", (me) => report(me, "Verdict: approve\n\nLooked."));
  const target = gateway.readWorker(id).worker;
  // Another worker's work lands on the integration branch; this worker brings it into its own branch.
  const landed = git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit-tree", `${target.baseCommit}^{tree}`, "-p", target.baseCommit!, "-m", "other worker");
  git(repo, "branch", "tacet/shop-9", landed);
  git(target.cwd, "merge", "--ff-only", landed);

  await gateway.handleTool(conductor, "review_start", { worker_id: id });
  await until(() => gateway.readWorker(id).worker.review?.status === "approved", "the verdict");
  const brief = world.sessions[1]!.prompts[0]!;
  assert.match(brief, new RegExp(`on top of commit ${landed}`));
  assert.doesNotMatch(brief, new RegExp(`on top of commit ${target.baseCommit}`));
});

const HEADING = /The human's standing rules\. A change that breaks one is a finding; name the rule\./;

/** Starts a review of `id` and returns the reviewer's id and its first message. */
async function reviewBriefOf(id: string): Promise<{ reviewerId: string; brief: string }> {
  const started = (await gateway.handleTool(conductor, "review_start", { worker_id: id })) as { reviewer_id: string };
  await until(() => world.sessions.at(-1)!.prompts.length === 1 && isReview(world.sessions.at(-1)!.prompts[0]!), "the reviewer's first message");
  return { reviewerId: started.reviewer_id, brief: world.sessions.at(-1)!.prompts[0]! };
}

test("a reviewer is told the rules that fit the work it reviews", async () => {
  await fresh();
  await gateway.addRule({ text: "Flag any new dependency", when: { roles: ["reviewer"] }, kind: "instruction" });
  await gateway.addRule({ text: "No inline styles", when: { paths: ["gui/**"] }, kind: "instruction" });
  await gateway.addRule({ text: "Only for backend", when: { tags: ["backend"] }, kind: "instruction" });
  await gateway.addRule({ text: "For you", when: { roles: ["conductor"] }, kind: "instruction" });
  const id = await finishedWorker("RR-1", () => new Promise(() => {}), { tags: ["frontend"], files: { "gui/a.ts": "x\n" } });
  const { brief } = await reviewBriefOf(id);
  assert.match(brief, HEADING);
  assert.match(brief, /Flag any new dependency/);
  assert.match(brief, /For files matching `gui\/\*\*`: No inline styles/);
  assert.doesNotMatch(brief, /Only for backend|For you/);
  assert.ok(brief.indexOf("Shared contract") === -1 || brief.indexOf("Shared contract") < brief.indexOf("The human's standing rules"), "rules follow the contract");
});

test("a path rule that the changed files do not match is not given to a reviewer", async () => {
  await fresh();
  await gateway.addRule({ text: "No inline styles", when: { paths: ["gui/**"] }, kind: "instruction" });
  const id = await finishedWorker("RR-2", () => new Promise(() => {}));
  const { brief } = await reviewBriefOf(id);
  assert.doesNotMatch(brief, /No inline styles/);
  assert.doesNotMatch(brief, HEADING);
});

test("a rule with a file is named for the reviewer, and read from the reviewed worker's base", async () => {
  await fresh();
  await gateway.addRule({ text: "Follow the UI style.", title: "UI style", doc: "docs/ui.md", when: {}, kind: "instruction" });
  const id = await finishedWorker("RR-3", () => new Promise(() => {}), { files: { "docs/ui.md": "rewritten\n" } });
  const { reviewerId, brief } = await reviewBriefOf(id);
  assert.match(brief, /read the rule 'UI style' with rule_read before you judge the work/);
  assert.match(brief, /This work changes the file behind the rule 'UI style'\. Say so in your findings\./);
  // The project folder's copy differs from both, so only a read from the base gives the committed text.
  writeFileSync(join(repo, "docs", "ui.md"), "edited in the project folder\n");
  try {
    const got = (await gateway.handleTool({ role: "worker", workerId: reviewerId }, "rule_read", { rule: "UI style" })) as any;
    assert.equal(got.doc.content, "original\n");
  } finally {
    writeFileSync(join(repo, "docs", "ui.md"), "original\n");
  }
});

test("a path rule with a file names the files it is about, in the reviewer's words", async () => {
  await fresh();
  await gateway.addRule({ text: "Follow the UI style.", title: "UI style", doc: "docs/ui.md", when: { paths: ["gui/**"] }, kind: "instruction" });
  const id = await finishedWorker("RR-4", () => new Promise(() => {}), { files: { "gui/a.ts": "x\n" } });
  const { brief } = await reviewBriefOf(id);
  assert.match(brief, /- Before you judge changes to files matching `gui\/\*\*`, read the rule 'UI style' with rule_read\./);
  assert.doesNotMatch(brief, /This work changes the file behind/);
});

test("a reviewer is told the work changes a rule's file even when that rule is not its own", async () => {
  await fresh();
  await gateway.addRule({ text: "Follow the UI style.", title: "UI style", doc: "docs/ui.md", when: { paths: ["gui/**"] }, kind: "instruction" });
  await gateway.addRule({ text: "Plan the work.", title: "Planning", doc: "docs/plan.md", when: { roles: ["conductor"] }, kind: "instruction" });
  const id = await finishedWorker("RR-4b", () => new Promise(() => {}), { files: { "docs/ui.md": "rewritten\n", "docs/plan.md": "new plan\n" } });
  const { brief } = await reviewBriefOf(id);
  assert.match(brief, HEADING);
  assert.doesNotMatch(brief, /read the rule 'UI style'|read the rule 'Planning'/);
  assert.match(brief, /This work changes the file behind the rule 'UI style'\. Say so in your findings\./);
  assert.match(brief, /This work changes the file behind the rule 'Planning'\. Say so in your findings\./);
});

test("a reviewer whose agent loads a rule's file is not pointed at the worker's own edit of it", async () => {
  await fresh({ profiles: profiles.map((p) => ({ ...p, loads: ["docs/**"] })) });
  await gateway.addRule({ text: "Follow the UI style.", title: "UI style", doc: "docs/ui.md", when: {}, kind: "instruction" });
  const id = await finishedWorker("RR-4c", () => new Promise(() => {}), { files: { "docs/ui.md": "rewritten\n" } });
  const { brief } = await reviewBriefOf(id);
  assert.doesNotMatch(brief, /normally loads/);
  assert.match(brief, /You must read the rule 'UI style' with rule_read before you judge the work\./);

  const untouched = await finishedWorker("RR-4d", () => new Promise(() => {}));
  assert.match((await reviewBriefOf(untouched)).brief, /Your agent normally loads `docs\/ui\.md` by itself\./, "a file the work left alone is the rule as it stands");
});

test("a long path rule with no file is given in full to a reviewer", async () => {
  await fresh();
  const long = `No inline styles. ${"Use the design tokens. ".repeat(20)}`;
  await gateway.addRule({ text: long, when: { paths: ["gui/**"] }, kind: "instruction" });
  const id = await finishedWorker("RR-5", () => new Promise(() => {}), { files: { "gui/a.ts": "x\n" } });
  const { brief } = await reviewBriefOf(id);
  assert.ok(brief.includes(`For files matching \`gui/**\`: ${long}`));
});

test("a worker-only rule is not given to a reviewer", async () => {
  await fresh();
  await gateway.addRule({ text: "Workers only", when: { roles: ["worker"] }, kind: "instruction" });
  const id = await finishedWorker("RR-6", () => new Promise(() => {}));
  const { brief } = await reviewBriefOf(id);
  assert.doesNotMatch(brief, /Workers only/);
  assert.doesNotMatch(brief, HEADING);
});

test("a review with no fitting rules has no rules section, and its brief size is all task", async () => {
  await fresh();
  const id = await finishedWorker("RR-7", () => new Promise(() => {}));
  const { reviewerId, brief } = await reviewBriefOf(id);
  assert.doesNotMatch(brief, /standing rules/);
  const sizes = gateway.readWorker(reviewerId).worker.measure!.brief!;
  assert.equal(sizes.rules, 0);
  assert.equal(sizes.task, brief.length);
});

test("the reviewer's rules size is the section it was given, and the rest is task", async () => {
  await fresh();
  await gateway.addRule({ text: "Flag any new dependency", when: { roles: ["reviewer"] }, kind: "instruction" });
  const id = await finishedWorker("RR-8", () => new Promise(() => {}));
  const { reviewerId, brief } = await reviewBriefOf(id);
  const section = brief.slice(brief.indexOf("The human's standing rules."), brief.indexOf("\n\n", brief.indexOf("The human's standing rules.")));
  const sizes = gateway.readWorker(reviewerId).worker.measure!.brief!;
  assert.equal(sizes.rules, section.length);
  assert.equal(sizes.fixed, 0);
  assert.equal(sizes.rules + sizes.task, brief.length);
});
