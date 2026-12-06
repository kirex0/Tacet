/**
 * M1 checks that need no real agent: the gateway's worker lifecycle, worktrees,
 * the loopback tool endpoint, and the injected MCP server.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AcpAdapter } from "../src/adapters/acp.js";
import { composeTurn } from "../src/conductor/briefs.js";
import { defaultProfiles, nodeScript } from "../src/config.js";
import type { GatewayEvent } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { startToolServer } from "../src/server/http.js";

let repo: string;
let gateway: Gateway;
const events: GatewayEvent[] = [];

const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const quiet = async () => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};
// Long enough that a turn outlasts the other worker's worktree and process start, so overlap is observable. 400 ms was
// not, on a machine busy with other test runs: the second worker then started after the first one's turn had ended.
const fastMock = defaultProfiles.map((p) => (p.name === "mock" ? { ...p, env: { MOCK_DELAY_MS: "2000" } } : p));

before(async () => {
  repo = mkdtempSync(join(tmpdir(), "tacet-test-"));
  git("init", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# test repo\n");
  git("add", ".");
  git("-c", "user.name=tacet-test", "-c", "user.email=test@example.invalid", "commit", "-m", "init");

  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: new AcpAdapter(),
    profiles: fastMock,
    projectRoot: repo,
    defaultWorkerProfile: "mock",
    maxWorkers: 3,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
});

after(async () => {
  await gateway.shutdown();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test("two workers run in parallel, each in its own worktree and branch", async () => {
  type Started = { worker_id: string; branch: string };
  const a = (await gateway.handleTool({ role: "conductor" }, "worker_start", { task: "PROJ-1", brief: "first" })) as Started;
  const b = (await gateway.handleTool({ role: "conductor" }, "worker_start", { task: "PROJ-2", brief: "second" })) as Started;
  await quiet();

  const workers = await gateway.listWorkers();
  assert.equal(workers.length, 2);
  for (const worker of workers) {
    assert.equal(worker.state, "idle");
    assert.equal(worker.isolated, true);
    assert.ok(existsSync(join(worker.cwd, "README.md")), "worktree has the repo's files");
    assert.notEqual(worker.cwd, repo);
  }
  assert.notEqual(a.branch, b.branch);
  const branches = git("branch", "--list", "tacet/*");
  assert.match(branches, /tacet\/proj-1-/);
  assert.match(branches, /tacet\/proj-2-/);

  // Their turns overlapped: both started before either finished.
  const started = events.filter((e) => e.type === "worker.started").map((e) => e.seq);
  const firstEnd = Math.min(...events.filter((e) => e.type === "worker.turn_ended").map((e) => e.seq));
  assert.ok(started.every((seq) => seq < firstEnd));
});

test("a worker that never calls report still produces one, marked unstructured", async () => {
  const [worker] = await gateway.listWorkers();
  assert.ok(worker?.lastReport);
  assert.equal(worker.lastReport.structured, false);
  assert.equal(worker.lastReport.status, "done");
  assert.match(worker.lastReport.summary, /Done with:/);
});

test("worker_send runs another turn; worker_read and worker_list reflect it; worker_stop closes it", async () => {
  const [first] = await gateway.listWorkers();
  const id = first!.id;
  await gateway.handleTool({ role: "conductor" }, "worker_send", { worker_id: id, message: "one more thing" });
  await quiet();

  const read = (await gateway.handleTool({ role: "conductor" }, "worker_read", { worker_id: id })) as ReturnType<Gateway["readWorker"]>;
  assert.equal(read.worker.turns, 2);
  assert.equal(read.worker.state, "idle");
  assert.match(read.recentOutput, /Message from the conductor/);
  assert.ok(read.recentTools.some((t) => t.startsWith("Write notes.md")));

  await gateway.handleTool({ role: "conductor" }, "worker_stop", { worker_id: id });
  const list = (await gateway.handleTool({ role: "conductor" }, "worker_list", {})) as { workers: Array<{ worker_id: string; state: string }> };
  assert.equal(list.workers.find((w) => w.worker_id === id)?.state, "stopped");
  await assert.rejects(gateway.sendToWorker(id, "hello"), /stopped/);
});

test("the worker limit is enforced and unknown profiles are refused", async () => {
  await gateway.startWorker({ taskId: "PROJ-3", brief: "third" });
  await gateway.startWorker({ taskId: "PROJ-4", brief: "fourth" });
  await assert.rejects(gateway.startWorker({ taskId: "PROJ-5", brief: "fifth" }), /worker limit reached \(3 open\)/);
  await assert.rejects(gateway.startWorker({ taskId: "X", brief: "x", profile: "nope" }), /unknown agent profile/);
  await quiet();
});

test("a worker token can report but cannot use conductor tools", async () => {
  const [, second] = await gateway.listWorkers();
  const caller = { role: "worker" as const, workerId: second!.id };
  await assert.rejects(gateway.handleTool(caller, "worker_start", { task: "evil", brief: "x" }), /workers cannot call/);
  await gateway.handleTool(caller, "report", { summary: "all good", status: "done" });
  const read = gateway.readWorker(second!.id);
  assert.equal(read.worker.lastReport?.structured, true);
  assert.equal(read.worker.lastReport?.summary, "all good");
});

test("the tool endpoint rejects missing tokens, unknown tokens and browser origins", async () => {
  const server = await startToolServer(async (token) => {
    if (token !== "good") throw new Error("unknown token");
    return { fine: true };
  });
  try {
    const post = (headers: Record<string, string>) =>
      fetch(`${server.url}/internal/tool`, { method: "POST", headers, body: JSON.stringify({ tool: "t", args: {} }) });
    assert.equal((await post({})).status, 401);
    assert.deepEqual(await (await post({ authorization: "Bearer bad" })).json(), { ok: false, error: "unknown token" });
    assert.equal((await post({ authorization: "Bearer good", origin: "https://example.com" })).status, 403);
    assert.deepEqual(await (await post({ authorization: "Bearer good" })).json(), { ok: true, result: { fine: true } });
  } finally {
    await server.close();
  }
});

test("the injected MCP server offers role-specific tools and reaches the gateway", async () => {
  const seen: Array<{ tool: string; args: unknown }> = [];
  const server = await startToolServer(async (_token, tool, args) => {
    seen.push({ tool, args });
    return { workers: [] };
  });
  const connect = async (role: string) => {
    const client = new Client({ name: "tacet-test", version: "0.0.1" });
    const script = nodeScript("src/mcp/server.ts");
    await client.connect(
      new StdioClientTransport({
        ...script,
        env: { ...(process.env as Record<string, string>), TACET_URL: server.url, TACET_TOKEN: "t", TACET_ROLE: role },
      }),
    );
    return client;
  };
  const conductor = await connect("conductor");
  const worker = await connect("worker");
  try {
    const conductorTools = (await conductor.listTools()).tools.map((t) => t.name).sort();
    for (const tool of ["worker_list", "worker_read", "worker_send", "worker_start", "worker_stop", "rule_set", "question_answer", "task_merge"]) {
      assert.ok(conductorTools.includes(tool), `conductor has ${tool}`);
    }
    assert.ok(!conductorTools.includes("report") && !conductorTools.includes("ask"));
    assert.deepEqual((await worker.listTools()).tools.map((t) => t.name).sort(), ["ask", "lesson", "report", "rule_read"]);

    const result = await conductor.callTool({ name: "worker_list", arguments: {} });
    assert.equal(result.isError, false);
    assert.deepEqual(seen, [{ tool: "worker_list", args: {} }]);
  } finally {
    await conductor.close();
    await worker.close();
    await server.close();
  }
});

test("reports that arrive together reach the conductor as one turn", () => {
  const worker = { id: "ab12", taskId: "PROJ-1", agent: "kiro" } as never;
  const report = { status: "done" as const, summary: "fixed", structured: true, at: "" };
  const turn = composeTurn(
    [{ from: "worker", worker, report }, { from: "worker", worker, report: { ...report, structured: false } }, { from: "human", text: "status?" }],
    false,
  );
  assert.equal(turn.split("\n").length, 4);
  assert.match(turn, /\[worker ab12, task PROJ-1, kiro, status done\] fixed/);
  assert.match(turn, /did not call report/);
  assert.match(turn, /\[human\] status\?/);
  assert.match(composeTurn([{ from: "human", text: "hi" }], true), /^You are the conductor in Tacet/);
});
