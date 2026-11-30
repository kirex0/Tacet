/** A worker that edits the script a check runs changes what "checks passed" means; Tacet says so. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { changedChecks, scriptOf } from "../src/core/verification.js";
import type { AgentProfile, GatewayEvent, WorkerReport } from "../src/core/types.js";
import { attentionItems } from "../src/dashboard/attention.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts });
const check = (command: string, name = "test") => ({ name, command });

test("each way of running a package script is recognised, and other commands are not", () => {
  assert.equal(scriptOf("npm test"), "test");
  assert.equal(scriptOf("npm run lint"), "lint");
  assert.equal(scriptOf("npm run-script type:check"), "type:check");
  assert.equal(scriptOf("pnpm test"), "test");
  assert.equal(scriptOf("pnpm run build"), "build");
  assert.equal(scriptOf("yarn lint"), "lint");
  assert.equal(scriptOf("yarn run lint"), "lint");
  assert.equal(scriptOf("npm run test -- --watch=false"), "test");
  assert.equal(scriptOf("node --test"), undefined);
  assert.equal(scriptOf("npm run build && npm test"), undefined);
  assert.equal(scriptOf("npm install"), undefined);
  assert.equal(scriptOf("npm"), undefined);
  assert.equal(scriptOf("make test"), undefined);
});

test("a changed script is reported with what it was and is, for every command form", () => {
  const before = pkg({ test: "node --test", lint: "eslint .", typecheck: "tsc", build: "tsc -b", fmt: "prettier ." });
  const after = pkg({ test: "node --test test/api.test.js", lint: "eslint src", typecheck: "tsc --noEmit", build: "tsc -b -f", fmt: "prettier -c ." });
  const found = changedChecks(
    [check("npm test"), check("npm run lint", "lint"), check("npm run-script typecheck", "types"), check("pnpm build", "build"), check("yarn run fmt", "format")],
    before,
    after,
  );
  assert.deepEqual(found, [
    { name: "test", script: "test", from: "node --test", to: "node --test test/api.test.js" },
    { name: "lint", script: "lint", from: "eslint .", to: "eslint src" },
    { name: "types", script: "typecheck", from: "tsc", to: "tsc --noEmit" },
    { name: "build", script: "build", from: "tsc -b", to: "tsc -b -f" },
    { name: "format", script: "fmt", from: "prettier .", to: "prettier -c ." },
  ]);
});

test("a script that was added or removed leaves out the side it lacks", () => {
  assert.deepEqual(changedChecks([check("npm test")], pkg({}), pkg({ test: "node --test" })), [{ name: "test", script: "test", to: "node --test" }]);
  assert.deepEqual(changedChecks([check("npm test")], pkg({ test: "node --test" }), pkg({})), [{ name: "test", script: "test", from: "node --test" }]);
  assert.deepEqual(changedChecks([check("npm test")], JSON.stringify({ name: "x" }), pkg({ test: "t" })), [{ name: "test", script: "test", to: "t" }], "no scripts at all is an empty set");
});

test("nothing is reported for an unchanged script, a command that is not a script, or a script no check runs", () => {
  const same = pkg({ test: "node --test", other: "a" });
  assert.deepEqual(changedChecks([check("npm test")], same, same), []);
  assert.deepEqual(changedChecks([check("node --test")], pkg({ test: "a" }), pkg({ test: "b" })), []);
  assert.deepEqual(changedChecks([check("npm test")], pkg({ test: "a", other: "1" }), pkg({ test: "a", other: "2" })), []);
  assert.deepEqual(changedChecks([], pkg({ test: "a" }), pkg({ test: "b" })), []);
});

test("an unreadable or missing package.json on either side gives no findings, and never throws", () => {
  const good = pkg({ test: "a" });
  const cs = [check("npm test")];
  assert.deepEqual(changedChecks(cs, undefined, good), []);
  assert.deepEqual(changedChecks(cs, good, undefined), []);
  assert.deepEqual(changedChecks(cs, "{not json", good), []);
  assert.deepEqual(changedChecks(cs, good, ""), []);
  assert.deepEqual(changedChecks(cs, "null", good), []);
  assert.deepEqual(changedChecks(cs, good, JSON.stringify({ scripts: "oops" })), []);
  assert.deepEqual(changedChecks(cs, good, JSON.stringify({ scripts: { test: 5 } })), [{ name: "test", script: "test", from: "a" }], "a script that is not text is not a script");
});

// ---- through the gateway ------------------------------------------------------

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  constructor(readonly options: StartSessionOptions, private readonly world: World) {}
  async prompt(text: string) {
    if (text.startsWith("You are a worker in Tacet")) await this.world.work(this);
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}
class World implements AgentAdapter {
  work: (session: Session) => Promise<void> = async () => {};
  async start(options: StartSessionOptions) {
    return new Session(options, this);
  }
}

const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];
const ORIGINAL = 'node -e "process.exit(0)"';
let repo: string;
let world: World;
let gateway: Gateway;
let events: GatewayEvent[];
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const settle = async () => {
  for (let calm = 0; calm < 4; ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
const reports = (): WorkerReport[] => events.flatMap((e) => (e.type === "worker.report" ? [e.report] : []));
const report = async (session: Session, summary: string) => {
  const worker = (await gateway.listWorkers()).find((w) => w.sessionId === session.sessionId)!;
  await gateway.handleTool({ role: "worker", workerId: worker.id }, "report", { summary, status: "done" });
};

async function fresh(): Promise<void> {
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
    availableProfiles: ["alpha"],
    rulesFile: join(repo, ".tacet", `rules-${Math.random().toString(36).slice(2)}.json`),
    checks: [{ name: "test", command: "npm test" }],
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-checks-changed-"));
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "package.json"), pkg({ test: ORIGINAL }));
  writeFileSync(join(repo, "app.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");
});
after(async () => {
  await gateway?.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("a worker that edits the test script is found out: on the verification, in the report, and as an item for the human", async () => {
  await fresh();
  const narrowed = `${ORIGINAL} narrowed`;
  world.work = async (session) => {
    writeFileSync(join(session.options.cwd, "package.json"), pkg({ test: narrowed }));
    await report(session, "Narrowed the tests.");
  };
  const worker = await gateway.startWorker({ taskId: "CC-1", brief: "change things" });
  await settle();

  const info = (await gateway.listWorkers()).find((w) => w.id === worker.id)!;
  assert.equal(info.verification?.status, "passed", "information only: the check still passes");
  assert.deepEqual(info.verification?.changedChecks, [{ name: "test", script: "test", from: ORIGINAL, to: narrowed }]);

  const delivered = reports();
  assert.equal(delivered.length, 1);
  assert.deepEqual(delivered[0]!.verification?.changedChecks, info.verification?.changedChecks);
  assert.match(delivered[0]!.summary, /Checked on its branch: test passed/);
  assert.ok(delivered[0]!.summary.includes(`[Tacet] This worker changed what a check runs: test was "${ORIGINAL}", now "${narrowed}". Confirm that is intended before merging.`), delivered[0]!.summary);

  const items = attentionItems({ workers: [info], openCards: [], pullRequests: [], runs: [], mcp: [], turns: { today: 0, date: "2026-11-30" }, tasks: [], dismissed: new Set() });
  assert.deepEqual(items.map((i) => [i.kind, i.title, i.workerId]), [["checks_changed", `Worker ${worker.id} changed what the test check runs`, worker.id]]);
  assert.ok(items[0]!.detail!.includes(narrowed));
});

test("a worker that leaves package.json alone adds nothing", async () => {
  await fresh();
  world.work = async (session) => {
    writeFileSync(join(session.options.cwd, "app.txt"), "changed\n");
    await report(session, "Edited app.txt.");
  };
  const worker = await gateway.startWorker({ taskId: "CC-2", brief: "change app" });
  await settle();

  const info = (await gateway.listWorkers()).find((w) => w.id === worker.id)!;
  assert.equal(info.verification?.status, "passed");
  assert.equal("changedChecks" in info.verification!, false);
  assert.doesNotMatch(reports()[0]!.summary, /changed what a check runs/);
  assert.deepEqual(attentionItems({ workers: [info], openCards: [], pullRequests: [], runs: [], mcp: [], turns: { today: 0, date: "2026-11-30" }, tasks: [], dismissed: new Set() }), []);
});
