/**
 * What a worker finds out about a project reaches later workers, but only once the human has kept it.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions) {}
  async prompt(text: string) {
    this.prompts.push(text);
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
let repo: string;
let rulesFile: string;
let world: World;
let gateway: Gateway;
const conductor = { role: "conductor" as const };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const lesson = (workerId: string, text: string, applies_to?: string) =>
  gateway.handleTool({ role: "worker", workerId }, "lesson", { text, applies_to }) as Promise<{ proposed: boolean; message: string }>;

async function fresh(): Promise<void> {
  await gateway?.shutdown();
  world = new World();
  rulesFile = join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`);
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile,
    checks: [],
  });
  await gateway.listen();
}

async function worker(taskId: string, tags: string[] = []): Promise<{ id: string; brief: string }> {
  const before = world.sessions.length;
  const started = await gateway.startWorker({ taskId, brief: "do the thing", tags });
  await until(() => world.sessions.length > before && world.sessions.at(-1)!.prompts.length === 1, "the worker's first turn");
  return { id: started.id, brief: world.sessions.at(-1)!.prompts[0]! };
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-lessons-"));
  execFileSync("git", ["-C", repo, "init", "-b", "main"]);
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init"]);
});
after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("a lesson reaches later workers only after the human keeps it", async () => {
  await fresh();
  const first = await worker("API-1");
  assert.doesNotMatch(first.brief, /What earlier workers found out/);
  assert.match(first.brief, /- lesson\(text\):/, "workers are told the tool exists");

  const proposed = await lesson(first.id, "The tests need   `npm run build` first.");
  assert.equal(proposed.proposed, true);
  const [card] = gateway.listCards();
  assert.deepEqual([card!.kind, card!.title, card!.allowText], ["rule", "Remember this for future workers?", true]);
  assert.match(card!.body, new RegExp(`Worker ${first.id} on API-1 found out:\\n\\n"The tests need \`npm run build\` first\\."\\n\\nIf you keep it, later work is told this\\. Applies to: every worker and reviewer\\.`));

  // Not yet kept: a worker started now is told nothing.
  assert.doesNotMatch((await worker("API-2")).brief, /What earlier workers found out/);
  assert.equal(gateway.listRules().length, 0);

  await gateway.answerCard(card!.id, { optionId: "accept" });
  assert.deepEqual(gateway.listRules().map((r) => [r.kind, r.scope, r.text]), [["lesson", "all", "The tests need `npm run build` first."]]);
  assert.match(readFileSync(rulesFile, "utf8"), /"kind": "lesson"/, "kept with the standing rules, in the project");
  const later = await worker("API-3");
  assert.match(later.brief, /What earlier workers found out about this project\. These are notes, not orders; .*\n- The tests need `npm run build` first\./);
});

test("the human can drop a lesson, or keep it in their own words", async () => {
  await fresh();
  const w = await worker("WEB-1");
  await lesson(w.id, "Never touch the generated client.");
  await gateway.answerCard(gateway.listCards()[0]!.id, { optionId: "reject" });
  assert.equal(gateway.listRules().length, 0);

  await lesson(w.id, "The API client is generated, I think.");
  await gateway.answerCard(gateway.listCards()[0]!.id, { text: "src/api/client.ts is generated by `npm run codegen`; edit the schema, not the file." });
  assert.deepEqual(gateway.listRules().map((r) => r.text), ["src/api/client.ts is generated by `npm run codegen`; edit the schema, not the file."]);
});

test("a lesson for one kind of work goes only to workers doing that work", async () => {
  await fresh();
  const w = await worker("WEB-2", ["frontend"]);
  await lesson(w.id, "Component tests run with `npm run test:ui`.", "frontend");
  assert.match(gateway.listCards()[0]!.body, /later work is told this\. Applies to: tags frontend/);
  await gateway.answerCard(gateway.listCards()[0]!.id, { optionId: "accept" });
  assert.deepEqual(gateway.listRules().map((r) => r.when), [{ tags: ["frontend"] }]);
  assert.match((await worker("WEB-3", ["frontend"])).brief, /Component tests run with/);
  assert.doesNotMatch((await worker("API-9", ["backend"])).brief, /Component tests run with/);
});

test("repeats are not asked twice, and one worker cannot flood the human with cards", async () => {
  await fresh();
  const w = await worker("API-4");
  await lesson(w.id, "CI uses Node 22.");
  assert.match((await lesson(w.id, "ci uses node 22.")).message, /already been asked/);
  assert.equal(gateway.listCards().length, 1);
  await gateway.answerCard(gateway.listCards()[0]!.id, { optionId: "accept" });
  assert.match((await lesson(w.id, "CI uses Node 22.")).message, /already recorded/);

  await lesson(w.id, "Two.");
  await lesson(w.id, "Three.");
  const fourth = await lesson(w.id, "Four.");
  assert.deepEqual([fourth.proposed, gateway.listCards().length], [false, 2]);
  assert.match(fourth.message, /three lessons already/);
  await assert.rejects(lesson(w.id, "x".repeat(401)), /longer than 400 characters/);
});

test("the conductor can record a lesson the human states, and remove one", async () => {
  await fresh();
  await gateway.handleTool(conductor, "rule_set", { text: "Integration tests need Docker running.", scope: "all", kind: "lesson" });
  assert.match(gateway.listCards()[0]!.body, /Remember: "Integration tests need Docker running\."/);
  await gateway.answerCard(gateway.listCards()[0]!.id, { optionId: "accept" });
  const [rule] = gateway.listRules();
  assert.equal(rule!.kind, "lesson");
  assert.match((await worker("API-5")).brief, /- Integration tests need Docker running\./);
  assert.equal(await gateway.removeRule(rule!.id), true);
  assert.doesNotMatch((await worker("API-6")).brief, /Docker/);
});

test("editing a lesson's words leaves it a lesson", async () => {
  const lesson = await gateway.addRule({ text: "The dev server needs port 4000 free.", scope: "all", kind: "lesson" });
  const saved = await gateway.updateRule(lesson.id, { text: "The dev server needs port 4000 free; stop anything on it first.", scope: "all", kind: "instruction" });
  assert.equal(saved?.kind, "lesson");
  assert.equal(saved?.id, lesson.id);
  assert.match(saved!.text, /stop anything on it first/);
  // Turning it into a routing rule is a real change of kind, and is kept.
  const routed = await gateway.updateRule(lesson.id, { text: "Use the fast agent", scope: "all", kind: "routing", agent: "alpha" });
  assert.equal(routed?.kind, "routing");
});
