/**
 * `tacet mcp serve`: the stdio bridge in front of a background headless gateway.
 * These run the real command line against throwaway projects, with the scripted mock agent as every worker.
 * No real agent is started.
 */
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { findRunning, stateFile } from "../src/commands/background.js";
import { SqliteStorage } from "../src/providers/sqlite.js";
import { makeRepo, removeRepo, sleep, until } from "./fixtures/headless.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const loader = import.meta.resolve("tsx");

/** The bridge as a host sees it: a child process, JSON-RPC lines in and out. Whatever is not JSON-RPC on stdout is kept. */
class Host {
  readonly child: ChildProcessWithoutNullStreams;
  readonly stderr: string[] = [];
  /** Every stdout line, raw. */
  readonly lines: string[] = [];
  /** Lines that are not a JSON-RPC message. Must stay empty. */
  readonly strays: string[] = [];
  readonly exited: Promise<number | null>;
  private buffer = "";
  private nextId = 1;
  private readonly waiting = new Map<number, (message: any) => void>();

  constructor(repo: string, args: string[]) {
    this.child = spawn(process.execPath, ["--import", loader, cli, "mcp", "serve", "--cwd", repo, ...args], { windowsHide: true });
    this.child.stderr.on("data", (chunk: Buffer) => this.stderr.push(chunk.toString()));
    this.child.stdout.on("data", (chunk: Buffer) => this.onData(chunk.toString()));
    this.exited = new Promise((resolve) => this.child.once("exit", resolve));
  }

  private onData(text: string): void {
    this.buffer += text;
    for (let at = this.buffer.indexOf("\n"); at >= 0; at = this.buffer.indexOf("\n")) {
      const line = this.buffer.slice(0, at).replace(/\r$/, "");
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      this.lines.push(line);
      try {
        const message = JSON.parse(line);
        if (message?.jsonrpc !== "2.0") throw new Error("not JSON-RPC");
        this.waiting.get(message.id)?.(message);
      } catch {
        this.strays.push(line);
      }
    }
  }

  get errText(): string {
    return this.stderr.join("");
  }

  request(method: string, params: unknown = {}, ms = 30_000): Promise<any> {
    const id = this.nextId++;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer to ${method} in ${ms} ms. stderr: ${this.errText}`)), ms);
      this.waiting.set(id, (message) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(message);
      });
    });
  }

  /** Waits for the handshake. Rejects if the process exits first, with what it said on stderr. */
  async initialize(): Promise<void> {
    const answer = await Promise.race([
      this.request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test-host", version: "0" } }, 60_000),
      this.exited.then((code) => {
        throw new Error(`the bridge exited with ${code} before it answered. stderr: ${this.errText}`);
      }),
    ]);
    assert.ok(answer.result, JSON.stringify(answer));
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  }

  async tools(): Promise<string[]> {
    return ((await this.request("tools/list")).result.tools as Array<{ name: string }>).map((t) => t.name);
  }

  /** Calls a tool and returns the text it gave, and the parsed JSON when it is. */
  async tool(name: string, args: Record<string, unknown> = {}, ms = 60_000): Promise<{ isError: boolean; text: string; json: any }> {
    const { result, error } = await this.request("tools/call", { name, arguments: args }, ms);
    if (error) throw new Error(`${name}: ${JSON.stringify(error)}`);
    const text = (result.content as Array<{ text: string }>).map((c) => c.text).join("");
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      // an error message, not JSON
    }
    return { isError: Boolean(result.isError), text, json };
  }

  /** The way a host closes a server: end its stdin. */
  async close(): Promise<number | null> {
    this.child.stdin.end();
    return Promise.race([this.exited, sleep(20_000).then(() => (this.child.kill(), this.exited))]);
  }
}

const hosts: Host[] = [];
const repos: string[] = [];

async function project(): Promise<string> {
  const repo = makeRepo();
  repos.push(repo);
  return repo;
}

function host(repo: string, ...args: string[]): Host {
  const h = new Host(repo, args);
  hosts.push(h);
  return h;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Stops whatever gateway the project has, the way `tacet stop` does, and waits until it is gone. */
async function stopGateway(repo: string): Promise<void> {
  const running = await findRunning(repo).catch(() => undefined);
  if (!running) return;
  await fetch(`${running.url}/v1/shutdown`, { method: "POST", headers: { authorization: `Bearer ${running.token}`, "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(5000) }).catch(() => {});
  for (let waited = 0; waited < 20_000 && alive(running.pid); waited += 200) await sleep(200);
  if (alive(running.pid)) process.kill(running.pid);
}

afterEach(async () => {
  for (const h of hosts.splice(0)) {
    h.child.kill();
    await Promise.race([h.exited, sleep(5000)]);
  }
  for (const repo of repos.splice(0)) {
    await stopGateway(repo);
    removeRepo(repo);
  }
});

/** A one-time sign-in link: a path under /auth/ with a code. (Tool descriptions mention paths such as src/auth/**.) */
const SIGN_IN = /\/auth\/[A-Za-z0-9_-]{8,}/;

const mockFlags = ["--worker", "mock", "--trust", "trust"];

const DEFAULT_TOOLS = [
  "tacet_status", "worker_wait", "inbox_read", "worker_start", "worker_list", "worker_read", "worker_send", "worker_stop", "worker_handoff",
  "task_contract_set", "task_merge", "task_land", "checks_run", "review_start", "question_answer", "question_escalate", "model_list", "workflow_list",
];
const EXTENDED_TOOLS = ["mcp_list", "rule_list", "rule_set", "rule_remove", "pr_open", "pr_update", "pr_status"];

test("starts a headless gateway quietly, says nothing but JSON-RPC on stdout, and leaves it running on disconnect", { timeout: 120_000 }, async () => {
  const repo = await project();
  assert.equal(await findRunning(repo), undefined);

  const first = host(repo, ...mockFlags, "--idle-minutes", "5");
  await first.initialize();
  const running = (await findRunning(repo))!;
  assert.equal(running.mode, "headless");
  assert.equal(running.background, true);

  const status = await first.tool("tacet_status");
  assert.equal(status.isError, false, status.text);
  assert.equal(status.json.mode, "headless");
  assert.equal(status.json.active_conductors, 1);
  assert.match(status.json.gui_url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(status.json.gui_url, running.url);
  assert.equal("rules" in status.json, false, "left out when the human has no rules for the conductor");

  assert.deepEqual(first.strays, [], "stdout held something that is not JSON-RPC");
  assert.ok(first.lines.length >= 2);
  assert.ok(!first.lines.some((line) => SIGN_IN.test(line)), "a sign-in link reached stdout");
  assert.doesNotMatch(first.errText, SIGN_IN, "a sign-in link reached stderr");

  assert.equal(await first.close(), 0);
  const after = await findRunning(repo);
  assert.equal(after?.pid, running.pid, "the gateway was stopped with the bridge");
  assert.ok(alive(running.pid));

  // The lease was given back, and a later host finds the same gateway without starting another.
  const second = host(repo, ...mockFlags);
  await second.initialize();
  const again = await second.tool("tacet_status");
  assert.equal(again.json.active_conductors, 1);
  assert.equal(again.json.gui_url, running.url);
  assert.equal((await findRunning(repo))?.pid, running.pid);
  assert.deepEqual(second.strays, []);
});

test("two bridges started at the same moment end up on one gateway", { timeout: 120_000 }, async () => {
  const repo = await project();
  const [a, b] = [host(repo, ...mockFlags), host(repo, ...mockFlags)];
  await Promise.all([a.initialize(), b.initialize()]);

  const running = (await findRunning(repo))!;
  const [sa, sb] = await Promise.all([a.tool("tacet_status"), b.tool("tacet_status")]);
  assert.equal(sa.json.gui_url, running.url);
  assert.equal(sb.json.gui_url, running.url);
  assert.equal(sa.json.active_conductors, 2);
  assert.match(sa.json.note, /2 MCP hosts/);
  assert.deepEqual([a.strays, b.strays], [[], []]);

  // One of them started it, and the other says nothing of the kind.
  assert.equal([a, b].filter((h) => h.errText.includes("started a background Tacet gateway")).length, 1, `${a.errText} | ${b.errText}`);

  // The first going away leaves the second with a working gateway.
  assert.equal(await a.close(), 0);
  const left = await b.tool("tacet_status");
  assert.equal(left.json.active_conductors, 1);
  assert.equal((await findRunning(repo))?.pid, running.pid);
});

test("attaching to a running headless gateway with other flags says which were ignored, and connects", { timeout: 120_000 }, async () => {
  const repo = await project();
  const first = host(repo, ...mockFlags);
  await first.initialize();

  const second = host(repo, "--worker", "claude-code", "--trust", "ask", "--idle-minutes", "7");
  await second.initialize();
  assert.match(second.errText, /Ignored, because it is already running: --worker claude-code, --trust ask, --idle-minutes 7/);
  assert.match(second.errText, /tacet stop/);
  assert.equal((await second.tool("tacet_status")).json.active_conductors, 2);
  assert.deepEqual(second.strays, []);

  // Flags that match are not mentioned.
  const third = host(repo, ...mockFlags);
  await third.initialize();
  assert.doesNotMatch(third.errText, /Ignored/);
});

test("refuses to attach to a gateway that has its own conductor", { timeout: 120_000 }, async () => {
  const repo = await project();
  const started = await run(process.execPath, ["--import", loader, cli, "start", "--conductor", "mock", "--port", "0", "--cwd", repo], { windowsHide: true });
  assert.match(started.stdout, /Tacet is running in the background/);
  const native = (await findRunning(repo))!;
  assert.notEqual(native.mode, "headless");

  const refused = host(repo, ...mockFlags);
  assert.equal(await refused.exited, 1);
  assert.match(refused.errText, new RegExp(`tacet: Tacet is already running for this project with its own conductor \\(pid ${native.pid}\\)\\. Stop it with "tacet stop" before using headless MCP mode\\.`));
  assert.equal(refused.lines.length, 0, "nothing belongs on stdout");
  assert.equal((await findRunning(repo))?.pid, native.pid, "the native gateway is left alone");
});

test("offers 18 tools, and 25 with --extended-tools, and none that would answer for the human", { timeout: 120_000 }, async () => {
  const repo = await project();
  const plain = host(repo, ...mockFlags);
  await plain.initialize();
  const names = await plain.tools();
  assert.deepEqual([...names].sort(), [...DEFAULT_TOOLS].sort());
  assert.equal(names.length, 18);
  await plain.close();

  const wide = host(repo, ...mockFlags, "--extended-tools");
  await wide.initialize();
  const all = await wide.tools();
  assert.deepEqual([...all].sort(), [...DEFAULT_TOOLS, ...EXTENDED_TOOLS].sort());
  assert.equal(all.length, 25);
  for (const left of ["chat_block", "card_raise", "card_withdraw", "card_approve", "ledger_record", "ledger_read", "schedule_set", "schedule_list", "schedule_runs", "schedule_pause", "schedule_resume", "schedule_remove"]) {
    assert.ok(!all.includes(left), left);
  }
  // rule_set takes the same fields as the conductor's own tool.
  const ruleSet = ((await wide.request("tools/list")).result.tools as Array<{ name: string; description: string; inputSchema: { properties: Record<string, unknown>; required?: string[] } }>).find((t) => t.name === "rule_set")!;
  for (const field of ["when", "title", "doc", "scope", "text", "kind"]) assert.ok(field in ruleSet.inputSchema.properties, field);
  assert.ok(!ruleSet.inputSchema.required?.includes("scope"), "scope is optional");
  assert.match(ruleSet.description, /when\.roles/);
  const proposed = await wide.tool("rule_set", { text: "Use Tailwind", kind: "instruction", title: "UI style", when: { paths: ["gui/**"] } });
  assert.equal(proposed.isError, false, proposed.text);
  // Arguments are checked before they reach the gateway, and the error names the field.
  const bad = await wide.tool("worker_wait", { timeout_seconds: 999 });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /timeout_seconds/);
});

/** Every inbox item the gateway has stored, read from its database without going through any bridge. */
async function storedInbox(repo: string): Promise<Array<{ seq: number; kind: string; workerId?: string }>> {
  const storage = new SqliteStorage(join(repo, ".tacet", "local", "tacet.db"));
  try {
    return await storage.list("inbox");
  } finally {
    await storage.close();
  }
}

test("a bridge that comes back hears what arrived while it was away, and nothing it already heard", { timeout: 180_000 }, async () => {
  const repo = await project();

  const one = host(repo, ...mockFlags);
  await one.initialize();
  const started = await one.tool("worker_start", { task: "first", brief: "Say hello." });
  assert.equal(started.isError, false, started.text);
  const w1: string = started.json.worker_id;
  assert.ok(w1, started.text);
  const heard = await one.tool("worker_wait", { timeout_seconds: 60 });
  const report1 = (heard.json.events as Array<{ kind: string; workerId: string; seq: number }>).find((e) => e.kind === "worker_report" && e.workerId === w1);
  assert.ok(report1, heard.text);
  // Leaving is what tells the gateway this was received.
  assert.equal(await one.close(), 0);

  const two = host(repo, ...mockFlags);
  await two.initialize();
  const second = await two.tool("worker_start", { task: "second", brief: "Say hello again." });
  const w2: string = second.json.worker_id;
  assert.ok(w2, second.text);
  assert.equal(await two.close(), 0);

  // Nobody is attached now. Wait until the second worker's report is stored.
  await until(async () => (await storedInbox(repo)).some((item) => item.kind === "worker_report" && item.workerId === w2), "the second report", 60_000);
  assert.equal((await findRunning(repo))?.mode, "headless");

  const three = host(repo, ...mockFlags);
  await three.initialize();
  const caught = await three.tool("worker_wait", { timeout_seconds: 5 });
  const events = caught.json.events as Array<{ kind: string; workerId: string; seq: number }>;
  assert.equal(caught.json.timed_out, false);
  assert.ok(events.some((e) => e.kind === "worker_report" && e.workerId === w2), caught.text);
  assert.ok(!events.some((e) => e.seq <= report1.seq), "an item the first bridge already heard came again");
  assert.equal(await three.close(), 0);

  const four = host(repo, ...mockFlags);
  await four.initialize();
  const quiet = await four.tool("worker_wait", { timeout_seconds: 1 });
  assert.equal(quiet.json.timed_out, true, quiet.text);
  assert.deepEqual(quiet.json.events, []);
  // History is still there for anyone who asks for it.
  const history = await four.tool("inbox_read", { after_seq: 0, limit: 50 });
  assert.ok((history.json.events as unknown[]).length >= 2);
});

test("two workers, a review, a merge and a landing, driven end to end through the bridge", { timeout: 240_000 }, async () => {
  const repo = await project();
  const h = host(repo, ...mockFlags);
  await h.initialize();

  const a = await h.tool("worker_start", { task: "alpha", brief: "[mock:write-notes] Write notes.md.", label: "Notes" });
  const b = await h.tool("worker_start", { task: "beta", brief: "Say hello.", label: "Hello" });
  assert.equal(a.isError, false, a.text);
  assert.equal(b.isError, false, b.text);
  const [wa, wb]: string[] = [a.json.worker_id, b.json.worker_id];
  assert.ok(wa && wb && wa !== wb);

  /** Waits, again and again as a host does, until a report from each of these workers has come. */
  const reported = new Set<string>();
  const waitFor = async (ids: string[]) => {
    for (let calls = 0; calls < 40 && !ids.every((id) => reported.has(id)); calls++) {
      const out = await h.tool("worker_wait", { timeout_seconds: 10 });
      assert.equal(out.isError, false, out.text);
      for (const e of out.json.events as Array<{ kind: string; workerId?: string }>) if (e.kind === "worker_report" && e.workerId) reported.add(e.workerId);
    }
    assert.ok(ids.every((id) => reported.has(id)), `no report from ${ids.filter((id) => !reported.has(id)).join(", ")}`);
  };
  await waitFor([wa, wb]);

  const review = await h.tool("review_start", { worker_id: wa });
  assert.equal(review.isError, false, review.text);
  const reviewer: string = review.json.worker_id ?? review.json.reviewer_id;
  assert.ok(reviewer, review.text);
  await waitFor([reviewer]);

  const merged = await h.tool("task_merge", { worker_id: wa });
  assert.equal(merged.isError, false, merged.text);

  const land = await h.tool("task_land", { task: "alpha" });
  assert.equal(land.isError, false, land.text);

  const status = await h.tool("tacet_status");
  assert.equal(status.isError, false, status.text);
  assert.match(status.json.gui_url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const cards = status.json.open_cards as Array<{ kind: string; task: string | null }>;
  assert.ok(cards.some((c) => c.kind === "land" && c.task === "alpha"), status.text);
  assert.equal(status.json.workers.length, 3);

  // The landing waits for a person in the web GUI; the host cannot approve it.
  assert.ok(!(await h.tools()).includes("card_approve"));
  for (const text of [...h.lines, h.errText]) assert.doesNotMatch(text, SIGN_IN, "a sign-in link came out");
  assert.deepEqual(h.strays, []);
});

test("tacet_status carries the conductor's standing rules, and worker_start a workflow's rules", { timeout: 120_000 }, async () => {
  const repo = await project();
  mkdirSync(join(repo, ".tacet"), { recursive: true });
  const rule = (id: string, text: string, when: Record<string, unknown>) => ({ id, text, kind: "instruction", when, createdAt: "2026-01-01T00:00:00.000Z" });
  writeFileSync(
    join(repo, ".tacet", "rules.json"),
    JSON.stringify({
      rules: [
        rule("reviewed", "Always have changes reviewed before merging.", { roles: ["conductor"] }),
        rule("on-review", "Offer a pull request once the review passes.", { roles: ["conductor"], commands: ["review"] }),
        rule("workers", "Workers use pnpm.", { roles: ["worker"] }),
      ],
    }),
  );
  const h = host(repo, ...mockFlags);
  await h.initialize();
  const status = await h.tool("tacet_status");
  assert.equal(status.isError, false, status.text);
  assert.equal(status.json.rules, "Rule 'reviewed':\nAlways have changes reviewed before merging.");

  // A worker started on a workflow brings that workflow's rules back in worker_start's result.
  const started = await h.tool("worker_start", { task: "review-1", brief: "Say hello.", command: "/review" });
  assert.equal(started.isError, false, started.text);
  assert.equal(started.json.rules_for_this_workflow, "Rule 'on-review':\nOffer a pull request once the review passes.");
  const plain = await h.tool("worker_start", { task: "plain-1", brief: "Say hello." });
  assert.equal(plain.json.rules_for_this_workflow, undefined);
  assert.deepEqual(h.strays, []);
});

test("stopping the project leaves no gateway record or process behind", { timeout: 120_000 }, async () => {
  const repo = await project();
  const h = host(repo, ...mockFlags);
  await h.initialize();
  const running = (await findRunning(repo))!;
  assert.equal(await h.close(), 0);
  await stopGateway(repo);
  assert.equal(alive(running.pid), false);
  assert.equal(existsSync(stateFile(repo)), false);
});
