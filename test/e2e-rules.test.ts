/**
 * End to end: the human's standing rules through the real application. The gateway runs as its own process
 * (`tsx src/cli.ts serve`) on a scratch git project, and is driven only over its HTTP API. Its agents are the scripted
 * mock agent (test/fixtures/mock-agent.ts) in separate processes, calling the gateway's real MCP tools over stdio; each
 * one writes what it was told to a log (MOCK_LOG_DIR), and that log is the evidence of what reached which agent.
 *
 * The tests share one project and run in order: each leaves the gateway as the next expects it.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "src", "cli.ts");
const MOCK = join(ROOT, "test", "fixtures", "mock-agent.ts");
const TSX = import.meta.resolve("tsx");

// ---- the scratch project ----------------------------------------------------------------------------------------

const UI_DOC = "# UI style guide\n\nButtons use the primary colour. Never use inline styles.\n";
const scratch = mkdtempSync(join(tmpdir(), "tacet-e2e-rules-"));
const logDir = join(scratch, "agent-log");
const home = join(scratch, "home");
mkdirSync(home);

const mockProfile = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  agent: name,
  command: process.execPath,
  args: ["--import", TSX, MOCK],
  tags: ["test"],
  env: { MOCK_PROFILE: name, MOCK_COMMANDS: "ai-sdlc" },
  ...extra,
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

/** A git repository with docs/ui.md, a few files and a .tacet/config.json that makes the mock every agent. */
function makeProject(name: string, files: Record<string, string> = {}, config: Record<string, unknown> = {}): string {
  const dir = join(scratch, name);
  mkdirSync(dir);
  const all: Record<string, string> = {
    "README.md": "# Scratch project\n",
    "docs/ui.md": UI_DOC,
    "gui/app.tsx": "export const App = () => null;\n",
    "src/index.ts": "export const answer = 42;\n",
    ".tacet/config.json": JSON.stringify(
      {
        conductor: "mock",
        worker: "mock",
        trust: "standard",
        checks: [],
        profiles: [
          mockProfile("mock"),
          mockProfile("mock-b"),
          mockProfile("mock-entry", { entry: "/ai-sdlc" }),
          mockProfile("mock-loads", { loads: ["docs/**"] }),
        ],
        ...config,
      },
      null,
      2,
    ),
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

// ---- the gateway process ----------------------------------------------------------------------------------------

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

class RunningGateway {
  readonly events: Json[] = [];
  output = "";
  private readonly stream = new AbortController();
  private exited: Promise<number | null>;

  private constructor(
    readonly project: string,
    readonly proc: ChildProcess,
    readonly url: string,
    readonly token: string,
  ) {
    this.exited = new Promise((resolve) => (proc.exitCode !== null ? resolve(proc.exitCode) : proc.once("exit", (code) => resolve(code))));
  }

  static async start(project: string): Promise<RunningGateway> {
    const port = await freePort();
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith("TACET_") && key !== "ANTHROPIC_API_KEY" && key !== "NODE_TEST_CONTEXT") env[key] = value;
    }
    Object.assign(env, {
      HOME: home,
      MOCK_LOG_DIR: logDir,
      MOCK_DELAY_MS: "5",
      NO_COLOR: "1",
      GIT_AUTHOR_NAME: "tacet-e2e",
      GIT_AUTHOR_EMAIL: "e2e@example.invalid",
      GIT_COMMITTER_NAME: "tacet-e2e",
      GIT_COMMITTER_EMAIL: "e2e@example.invalid",
    });
    // Its own process group, so whatever it leaves behind can be found and stopped.
    const proc = spawn(process.execPath, ["--import", "tsx", CLI, "serve", "--cwd", project, "--port", String(port)], {
      cwd: ROOT,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    running.add(proc);
    let output = "";
    proc.stdout!.on("data", (chunk) => (output += chunk));
    proc.stderr!.on("data", (chunk) => (output += chunk));
    await until("the gateway to listen", () => proc.exitCode !== null || /listening on/.test(output), 30_000);
    if (proc.exitCode !== null) throw new Error(`the gateway exited with ${proc.exitCode}:\n${output}`);
    // Signed in the way docs/http-api.md says a script on the same machine does: the token in .tacet/local/gateway.json.
    const token = (JSON.parse(readFileSync(join(project, ".tacet", "local", "gateway.json"), "utf8")) as { token: string }).token;
    const gateway = new RunningGateway(project, proc, `http://127.0.0.1:${port}`, token);
    proc.stdout!.on("data", (chunk) => (gateway.output += chunk));
    proc.stderr!.on("data", (chunk) => (gateway.output += chunk));
    gateway.output = output;
    await gateway.follow();
    return gateway;
  }

  async api(method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
    const response = await fetch(`${this.url}/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  /** The result of a request that must succeed. */
  async ok(method: string, path: string, body?: unknown): Promise<Json> {
    const { status, body: answer } = await this.api(method, path, body);
    assert.equal(status, 200, `${method} ${path} answered ${status}: ${JSON.stringify(answer)}`);
    assert.equal(answer.ok, true);
    return answer.result;
  }

  /** Reads the event stream into `events` until stopped; resolves once the history has been replayed. */
  private async follow(): Promise<void> {
    const response = await fetch(`${this.url}/v1/events`, { headers: { authorization: `Bearer ${this.token}` }, signal: this.stream.signal });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let ready!: () => void;
    const replayed = new Promise<void>((resolve) => (ready = resolve));
    void (async () => {
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let end: number;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (/^event: ready/m.test(frame)) ready();
            if (/^event: /m.test(frame)) continue;
            const data = frame.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
            if (data) this.events.push(JSON.parse(data));
          }
        }
      } catch {
        // Stopped.
      }
    })();
    await replayed;
  }

  /** Asks it to stop as `tacet stop` does, and waits for the process to exit. */
  async stop(): Promise<void> {
    if (this.proc.exitCode === null) {
      await fetch(`${this.url}/v1/shutdown`, { method: "POST", headers: { authorization: `Bearer ${this.token}` } }).catch(() => {});
      const code = await Promise.race([this.exited, new Promise((resolve) => setTimeout(() => resolve("timeout"), 20_000))]);
      if (code === "timeout") killGroup(this.proc);
    }
    this.stream.abort();
    await this.exited;
    running.delete(this.proc);
  }

  /** The processes still in its group, with their command lines: the agents and tool servers it started and did not stop. */
  leftovers(): string[] {
    try {
      return execFileSync("pgrep", ["-a", "-g", String(this.proc.pid)], { encoding: "utf8" }).split("\n").filter(Boolean);
    } catch {
      return [];
    }
  }

  /** Waits for every process it started to be gone; they are signalled as it exits, and take a moment. */
  async allGone(): Promise<void> {
    await until("every process the gateway started to exit", () => this.leftovers().length === 0, 10_000).catch(() => {
      throw new Error(`still running 10 s after the gateway stopped:\n${this.leftovers().join("\n")}`);
    });
  }
}

const running = new Set<ChildProcess>();
function killGroup(proc: ChildProcess): void {
  try {
    process.kill(-proc.pid!, "SIGKILL");
  } catch {
    // Already gone.
  }
}

async function until<T>(what: string, check: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

// ---- what the agents were told ----------------------------------------------------------------------------------

interface LogEntry {
  at: string;
  pid: number;
  profile: string | null;
  cwd: string;
  role: "conductor" | "worker" | "reviewer";
  turn: number;
  event: "prompt" | "tool" | "write" | "bad";
  text?: string;
  tool?: string;
  args?: Json;
  result?: string;
  isError?: boolean;
  error?: string;
}

function agentLog(): LogEntry[] {
  if (!existsSync(logDir)) return [];
  const entries: LogEntry[] = [];
  for (const file of readdirSync(logDir).filter((name) => name.endsWith(".jsonl"))) {
    // The last piece is empty, or a line the agent is still writing: only whole lines are read.
    const lines = readFileSync(join(logDir, file), "utf8").split("\n").slice(0, -1);
    for (const line of lines) entries.push(JSON.parse(line));
  }
  return entries.sort((a, b) => a.at.localeCompare(b.at));
}

const conductorPrompts = (pids?: Set<number>) => agentLog().filter((e) => e.role === "conductor" && e.event === "prompt" && (!pids || !pids.has(e.pid)));
const promptsIn = (cwd: string, role: LogEntry["role"] = "worker") => agentLog().filter((e) => e.event === "prompt" && e.role === role && e.cwd === cwd);
const toolCalls = (role: LogEntry["role"], tool: string) => agentLog().filter((e) => e.event === "tool" && e.role === role && e.tool === tool);
const count = (text: string, part: string) => text.split(part).length - 1;

// The directives a prompt scripts a mock agent with. See test/fixtures/mock-agent.ts.
type Role = "conductor" | "worker" | "reviewer";
const call = (role: Role, tool: string, args: Record<string, unknown>) =>
  `[mock@${role}:tool ${role === "conductor" ? "tacet-conductor" : "tacet-worker"} ${tool} ${JSON.stringify(args)}]`;
const write = (path: string, content: string) => `[mock@worker:write ${path} ${JSON.stringify(content)}]`;
const report = (summary: string) => call("worker", "report", { status: "done", summary });
const later = "[mock@worker:next]";

// ---- rules ------------------------------------------------------------------------------------------------------

const PLAIN = "Write tests with node:test, never with Jest.";
const SHORT_PATH = "Use CSS modules for styling, never inline styles.";
const UI_RULE = "Follow the UI style guide in docs/ui.md.";
const REVIEWER_ONLY = "Flag every new dependency as a finding.";
const WORKER_ONLY = "Commit nothing yourself; Tacet commits for you.";
const CONDUCTOR_STANDING = "Always have changes reviewed before you merge them.";
const CONDUCTOR_COMMAND = "After /ai-sdlc finishes, offer the human a pull request.";
const WORKER_COMMAND = "Work run under /ai-sdlc writes its plan to docs/plans/.";
const ROUTING = "Routed work goes to the second mock.";
const OLD_STYLE = "Frontend work uses the design tokens.";
const CONDUCTOR_HEADING = "Standing rules from the human for you. Follow them:";
const REVIEWER_HEADING = "The human's standing rules. A change that breaks one is a finding; name the rule.";
const SENT_BACK = "Tacet: your changes touch files that a standing rule of the human's covers, and you had not read it.";

const ids: Record<string, string> = {};
let gw: RunningGateway;
let project: string;
/** Conductor processes from before a restart, whose prompts are left out of "the first turn after". */
let conductorPidsBefore: Set<number> | undefined;

/** What the conductor's worker_start returned for a task, once it has called it. */
async function workerStartedFor(task: string): Promise<Json> {
  const entry = await until(`the conductor's worker_start for ${task}`, () => toolCalls("conductor", "worker_start").find((e) => e.args.task === task));
  assert.equal(entry.isError, false, `worker_start for ${task} failed: ${entry.result}`);
  return JSON.parse(entry.result!);
}

async function workerRecord(id: string): Promise<Json> {
  return (await gw.ok("GET", `/workers/${id}`)).worker;
}

/** The conductor's prompt that carries this worker's report, once it has one. */
const reportToConductor = (workerId: string) => conductorPrompts().find((e) => e.text!.includes(`[worker ${workerId}`));

/** Waits until nothing is running: the conductor idle, and no worker starting, in a turn, or with a report held. Seen three times running. */
async function settled(): Promise<void> {
  let calm = 0;
  await until("the gateway to settle", async () => {
    const state = gw.events.filter((e) => e.type === "conductor.state").at(-1)?.state;
    let quiet = state === undefined || state === "idle";
    for (const id of new Set(gw.events.filter((e) => e.type === "worker.started").map((e) => e.worker.id as string))) {
      if (!quiet) break;
      const w = await workerRecord(id);
      quiet = w.state !== "starting" && w.state !== "running" && !w.reportHeld && w.verification?.status !== "running";
    }
    calm = quiet ? calm + 1 : 0;
    return calm >= 3;
  });
}

/** Starts a worker through the conductor: the human's message scripts the conductor's worker_start. */
async function startThroughConductor(args: Record<string, unknown>, prefix = "Please start this."): Promise<{ started: Json; worker: Json }> {
  await gw.ok("POST", "/chat/messages", { text: `${prefix} ${call("conductor", "worker_start", args)}` });
  const started = await workerStartedFor(args.task as string);
  const worker = await workerRecord(started.worker_id);
  return { started, worker };
}

before(async () => {
  project = makeProject("project");
  gw = await RunningGateway.start(project);
});

after(async () => {
  for (const proc of running) {
    if (proc.exitCode === null) proc.kill("SIGTERM");
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  for (const proc of running) killGroup(proc);
  // To look at the agents' log and the projects after a failure.
  if (process.env.E2E_RULES_KEEP) return console.log(`kept ${scratch}`);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

describe("standing rules, end to end through the gateway process", { concurrency: false }, () => {
  test("1. rules through the API: every kind is added, bad input is refused naming the field, PUT replaces, DELETE removes, the file is version 2", async () => {
    const add = async (key: string, body: Record<string, unknown>) => {
      const rule = await gw.ok("POST", "/rules", body);
      ids[key] = rule.id;
      return rule;
    };
    await add("plain", { text: PLAIN });
    await add("shortPath", { text: SHORT_PATH, when: { paths: ["gui/**"] } });
    const ui = await add("ui", { text: UI_RULE, title: "UI style", doc: "docs/ui.md", when: { paths: ["gui/**"] } });
    assert.deepEqual([ui.title, ui.doc, ui.when], ["UI style", "docs/ui.md", { paths: ["gui/**"] }]);
    await add("reviewer", { text: REVIEWER_ONLY, when: { roles: ["reviewer"] } });
    await add("workerOnly", { text: WORKER_ONLY, when: { roles: ["worker"] } });
    await add("conductor", { text: CONDUCTOR_STANDING, title: "Reviews", when: { roles: ["conductor"] } });
    await add("conductorCommand", { text: CONDUCTOR_COMMAND, when: { roles: ["conductor"], commands: ["/ai-sdlc"] } });
    const workerCommand = await add("workerCommand", { text: WORKER_COMMAND, when: { commands: ["ai-sdlc"] } });
    assert.deepEqual(workerCommand.when, { commands: ["ai-sdlc"] });
    await add("routing", { text: ROUTING, kind: "routing", agent: "mock-b", when: { tags: ["routed"] } });
    const old = await add("oldStyle", { text: OLD_STYLE, scope: "tag:frontend" });
    assert.deepEqual(old.when, { tags: ["frontend"] });

    const refused = async (body: Record<string, unknown>, field: RegExp) => {
      const { status, body: answer } = await gw.api("POST", "/rules", body);
      assert.equal(status, 400, `${JSON.stringify(body).slice(0, 80)} answered ${status}`);
      assert.equal(answer.ok, false);
      assert.match(answer.error, field);
    };
    await refused({ text: "x", when: { tags: "frontend" } }, /when\.tags/);
    await refused({ text: "x", doc: "../x" }, /^doc\b.*\.\./);
    await refused({ text: "x", doc: "docs/" }, /^doc\b.*folder/);
    await refused({ text: "x".repeat(4001) }, /^text is over 4,000 characters/);
    await refused({ text: "x", when: { roles: ["manager"] } }, /when\.roles/);
    await refused({ text: "x", doc: "/etc/passwd" }, /^doc\b.*absolute/);
    await refused({ text: "x", title: "t".repeat(81) }, /^title is over 80 characters/);
    // Exactly at the limit is fine.
    const longest = await gw.ok("POST", "/rules", { text: "y".repeat(4000), when: { tags: ["nothing-has-this-tag"] } });

    // PUT replaces the whole rule in place: a field left out is cleared.
    const temp = await gw.ok("POST", "/rules", { text: "Temporary rule", title: "Temp", when: { tags: ["temp"] } });
    const replaced = await gw.ok("PUT", `/rules/${temp.id}`, { text: "Temporary rule, edited" });
    assert.equal(replaced.id, temp.id);
    assert.equal(replaced.createdAt, temp.createdAt);
    assert.equal(replaced.text, "Temporary rule, edited");
    assert.equal(replaced.title, undefined);
    assert.deepEqual(replaced.when, {});
    const order = (await gw.ok("GET", "/state")).rules.map((r: Json) => r.id);
    assert.equal(order.indexOf(temp.id), order.length - 1, "an edited rule keeps its place");
    assert.equal((await gw.api("PUT", "/rules/nosuch", { text: "x" })).status, 404);
    await gw.ok("DELETE", `/rules/${temp.id}`);
    await gw.ok("DELETE", `/rules/${longest.id}`);
    assert.equal((await gw.api("DELETE", `/rules/${temp.id}`)).status, 404);

    const state = await gw.ok("GET", "/state");
    assert.deepEqual(state.rules.map((r: Json) => r.id), Object.values(ids));

    const file = JSON.parse(readFileSync(join(project, ".tacet", "rules.json"), "utf8"));
    assert.equal(file.version, 2);
    const scopeOf = (key: string) => file.rules.find((r: Json) => r.id === ids[key]);
    const expected: Record<string, [string, Json]> = {
      plain: ["all", {}],
      shortPath: ["v2:only", { paths: ["gui/**"] }],
      ui: ["v2:only", { paths: ["gui/**"] }],
      reviewer: ["v2:only", { roles: ["reviewer"] }],
      workerOnly: ["all", { roles: ["worker"] }],
      conductor: ["v2:only", { roles: ["conductor"] }],
      conductorCommand: ["v2:only", { roles: ["conductor"], commands: ["ai-sdlc"] }],
      workerCommand: ["v2:only", { commands: ["ai-sdlc"] }],
      routing: ["tag:routed", { tags: ["routed"] }],
      oldStyle: ["tag:frontend", { tags: ["frontend"] }],
    };
    assert.equal(file.rules.length, Object.keys(expected).length);
    for (const [key, [scope, when]] of Object.entries(expected)) {
      assert.equal(scopeOf(key).scope, scope, `scope of ${key}`);
      assert.deepEqual(scopeOf(key).when, when, `when of ${key}`);
    }
    assert.equal(scopeOf("ui").doc, "docs/ui.md");
    assert.equal(scopeOf("ui").title, "UI style");
  });

  test("2. the conductor's first turn carries its standing rule, and not the worker or reviewer rules", async () => {
    await gw.ok("POST", "/chat/messages", { text: "Hello. What are you working on?" });
    const first = await until("the conductor's first prompt", () => conductorPrompts()[0]);
    const text = first.text!;
    assert.equal(count(text, CONDUCTOR_HEADING), 1);
    const section = text.slice(text.indexOf(CONDUCTOR_HEADING));
    assert.match(section, new RegExp(`^${CONDUCTOR_HEADING}\\nRule 'Reviews':\\n${CONDUCTOR_STANDING}`));
    assert.equal(count(text, CONDUCTOR_STANDING), 1);
    for (const other of [PLAIN, SHORT_PATH, UI_RULE, REVIEWER_ONLY, WORKER_ONLY, WORKER_COMMAND, CONDUCTOR_COMMAND, OLD_STYLE]) {
      assert.ok(!text.includes(other), `the conductor's first turn does not carry "${other}"`);
    }
    assert.ok(text.includes("[human] Hello. What are you working on?"));
    await until("the conductor to answer", () => gw.events.some((e) => e.type === "chat.message" && e.from === "conductor"));
  });

  let w1: Json;
  test("3. a worker the conductor starts gets the plain rule in full, the short path rule inline, a pointer to the rule with a doc, and no conductor or reviewer rule", async () => {
    const brief = `Build the button. ${write("gui/button.tsx", 'export const Button = () => <button style={{ color: "red" }} />;\n')} ${report("First report: the button is built.")} ${later} ${report("Second report: brought in line with the UI style.")}`;
    const { started, worker } = await startThroughConductor({ task: "UI-1", brief, tags: ["frontend"], label: "Button" });
    w1 = worker;
    assert.equal(started.agent, "mock");
    const prompt = await until("the worker's brief", () => promptsIn(worker.cwd)[0]);
    const text = prompt.text!;
    const section = text.slice(text.indexOf("Standing rules from the human"));
    assert.ok(text.includes("Standing rules from the human"), "the brief has a rules section");
    assert.ok(section.includes(`- ${PLAIN}`), "the plain rule in full");
    assert.ok(section.includes(`- For files matching \`gui/**\`: ${SHORT_PATH}`), "the short path rule inline, with its condition");
    assert.ok(section.includes("- Before changing files matching `gui/**`, read the rule 'UI style' with rule_read."), "the pointer to the rule with a doc");
    assert.ok(!text.includes(UI_RULE), "the rule with a doc is named, not written out");
    assert.ok(!text.includes("Buttons use the primary colour"), "nor its file");
    assert.ok(section.includes(`- ${WORKER_ONLY}`), "the worker-only rule");
    assert.ok(section.includes(`- ${OLD_STYLE}`), "the old-style tag:frontend rule, for a frontend worker");
    for (const absent of [CONDUCTOR_STANDING, CONDUCTOR_COMMAND, REVIEWER_ONLY, WORKER_COMMAND, ROUTING]) {
      assert.ok(!text.includes(absent), `the brief does not carry "${absent}"`);
    }
    assert.deepEqual(worker.rulesPointed, [ids.ui]);
  });

  test("4. a worker that changes a file under the path rule without reading it is sent back once, with the rule and its file, and its second report is delivered", async () => {
    const delivered = await until("the worker's report to reach the conductor", () => reportToConductor(w1.id));
    const prompts = promptsIn(w1.cwd);
    assert.equal(prompts.length, 2, "two prompts: the brief and one send-back");
    const back = prompts[1]!.text!;
    assert.ok(back.startsWith(SENT_BACK), `the second prompt starts with the send-back sentence: ${back.slice(0, 120)}`);
    assert.ok(back.includes("Rule 'UI style' (for files matching `gui/**`):"), "it names the rule");
    assert.ok(back.includes(UI_RULE), "it has the rule's text");
    assert.ok(back.includes(`The file docs/ui.md:\n${UI_DOC}`), "it has the rule's file");
    assert.match(delivered.text!, /status done\] Second report: brought in line with the UI style\./);
    // Its own lines only: the human's message to the conductor quoted the whole script, report text included.
    const linesAbout = conductorPrompts().flatMap((e) => e.text!.split("\n").filter((line) => line.startsWith(`[worker ${w1.id}`)));
    assert.equal(linesAbout.length, 1, `one report reached the conductor: ${linesAbout.join(" | ")}`);
    assert.ok(!linesAbout[0]!.includes("First report"), "the first report was held, not delivered");
    await settled();
    assert.equal(promptsIn(w1.cwd).length, 2, "no third prompt");
    const record = await workerRecord(w1.id);
    assert.equal(record.ruleSentBack, true);
    assert.deepEqual(record.measure.sentBack, { rule: 1 });
    assert.equal(record.lastReport.summary, "Second report: brought in line with the UI style.");
    assert.ok(gw.events.some((e) => e.type === "worker.log" && e.workerId === w1.id && /sent back once/.test(e.line)));
  });

  let w2: Json;
  test("5. a worker that reads the rule first gets its text and the committed file, even after editing its own copy, and is not sent back", async () => {
    const brief = `Build the panel. ${write("docs/ui.md", "# Edited in the worktree\n")} ${call("worker", "rule_read", { rule: "UI style" })} ${write("gui/panel.tsx", "export const Panel = () => null;\n")} ${report("Panel built after reading the rule.")}`;
    const { worker } = await startThroughConductor({ task: "UI-2", brief, label: "Panel" });
    w2 = worker;
    const delivered = await until("the panel worker's report", () => reportToConductor(w2.id));
    const read = toolCalls("worker", "rule_read").find((e) => e.cwd === w2.cwd);
    assert.ok(read, "it called rule_read");
    assert.equal(read.isError, false);
    const result = JSON.parse(read.result!);
    assert.equal(result.rule, "UI style");
    assert.equal(result.text, UI_RULE);
    assert.deepEqual(result.doc, { path: "docs/ui.md", content: UI_DOC, truncated: false });
    assert.equal(readFileSync(join(w2.cwd, "docs/ui.md"), "utf8"), "# Edited in the worktree\n", "its own copy was edited");
    assert.match(delivered.text!, /Panel built after reading the rule\./);
    await settled();
    assert.equal(promptsIn(w2.cwd).length, 1, "not sent back");
    const record = await workerRecord(w2.id);
    assert.equal(record.ruleSentBack, undefined);
    assert.equal(record.measure.sentBack, undefined);
    assert.deepEqual(record.rulesRead, [ids.ui]);
    assert.equal(record.measure.calls?.rule_read, 1);
  });

  let w3: Json;
  test("6. a worker that changes the rule's own file: its delivered report says so", async () => {
    const brief = `Reword the style guide. ${write("docs/ui.md", `${UI_DOC}\nLinks are underlined.\n`)} ${report("Reworded the style guide.")}`;
    const { worker } = await startThroughConductor({ task: "DOC-1", brief, label: "Style guide" });
    w3 = worker;
    const delivered = await until("the style guide worker's report", () => reportToConductor(w3.id));
    const line = "[Tacet] This worker changed `docs/ui.md`, the file behind the rule 'UI style'. The change applies to later workers once it is merged.";
    assert.ok(delivered.text!.includes(`Reworded the style guide.\n\n${line}`), delivered.text);
    // The panel worker changed it too.
    assert.ok(reportToConductor(w2.id)!.text!.includes(line), "the panel worker's report says so too");
    await settled();
    assert.equal(promptsIn(w3.cwd).length, 1, "changing the rule's file alone does not send it back");
    assert.equal(readFileSync(join(project, "docs/ui.md"), "utf8"), UI_DOC, "the project's copy is untouched");
  });

  let reviewer: Json;
  test("7. a reviewer gets the reviewers' heading, the reviewer-only rule, the path rules with their condition, and a line saying the work changes a rule's file", async () => {
    const verdict = `${call("reviewer", "rule_read", { rule: "ui style" })} ${call("reviewer", "report", { status: "done", summary: "Verdict: approve\nChecked gui/panel.tsx and the change to docs/ui.md, which is the file behind the rule 'UI style'." })}`;
    await gw.ok("POST", "/chat/messages", { text: `Review the panel. ${call("conductor", "review_start", { worker_id: w2.id, focus: verdict })}` });
    const entry = await until("review_start", () => toolCalls("conductor", "review_start").find((e) => e.args.worker_id === w2.id));
    assert.equal(entry.isError, false, entry.result);
    reviewer = JSON.parse(entry.result!);
    const prompt = await until("the reviewer's brief", () => promptsIn(w2.cwd, "reviewer")[0]);
    const text = prompt.text!;
    assert.ok(text.startsWith("You are a reviewer in Tacet."));
    assert.equal(count(text, REVIEWER_HEADING), 1);
    const section = text.slice(text.indexOf(REVIEWER_HEADING));
    assert.ok(section.includes(`- ${REVIEWER_ONLY}`), "the reviewer-only rule");
    assert.ok(section.includes(`- ${PLAIN}`), "the rule for workers and reviewers");
    assert.ok(section.includes(`- For files matching \`gui/**\`: ${SHORT_PATH}`), "the short path rule with its condition");
    assert.ok(section.includes("- Before you judge changes to files matching `gui/**`, read the rule 'UI style' with rule_read."), "the rule with a doc, named");
    assert.ok(section.includes("This work changes the file behind the rule 'UI style'. Say so in your findings."));
    for (const absent of [WORKER_ONLY, CONDUCTOR_STANDING, CONDUCTOR_COMMAND, WORKER_COMMAND, OLD_STYLE]) {
      assert.ok(!text.includes(absent), `the reviewer's brief does not carry "${absent}"`);
    }
    // The reviewer reads the rule's file as it stood before the work, not the panel worker's edited copy; by title, in any case.
    const read = await until("the reviewer's rule_read", () => toolCalls("reviewer", "rule_read").find((e) => e.cwd === w2.cwd));
    assert.equal(read.isError, false, read.result);
    assert.equal(JSON.parse(read.result!).doc.content, UI_DOC);
    await until("the review to be recorded", async () => (await workerRecord(w2.id)).review?.status === "approved");
    await settled();
  });

  test("8. workflow command rules reach the conductor, come back from worker_start, and reach a worker on the command or on a profile whose entry supplies it", async () => {
    const before = conductorPrompts().length;
    const brief = `add rate limiting ${write("docs/plans/rate-limit.md", "# Plan\n")} ${report("Planned the rate limiting.")}`;
    const { started, worker } = await startThroughConductor({ task: "CMD-1", brief, command: "/ai-sdlc", tags: ["backend"] }, "/ai-sdlc add rate limiting.");
    const turn = conductorPrompts()[before]!.text!;
    assert.ok(turn.includes("[human] /ai-sdlc add rate limiting."));
    const heading = "The human's rules for /ai-sdlc:";
    assert.equal(count(turn, heading), 1, "the conductor is given its rules for /ai-sdlc");
    assert.ok(turn.slice(turn.indexOf(heading)).includes(CONDUCTOR_COMMAND));
    assert.ok(!turn.includes(WORKER_COMMAND), "not the workers' rule for it");
    assert.equal(started.workflow, "/ai-sdlc");
    assert.ok(typeof started.rules_for_this_workflow === "string" && started.rules_for_this_workflow.includes(CONDUCTOR_COMMAND), JSON.stringify(started));
    const workerPrompt = await until("the /ai-sdlc worker's brief", () => promptsIn(worker.cwd)[0]);
    assert.ok(workerPrompt.text!.startsWith("/ai-sdlc add rate limiting"), workerPrompt.text!.slice(0, 80));
    assert.ok(workerPrompt.text!.includes(`- ${WORKER_COMMAND}`), "the worker rule tied to the command");
    assert.ok(!workerPrompt.text!.includes(CONDUCTOR_COMMAND), "not the conductor's");
    await until("the /ai-sdlc worker's report", () => reportToConductor(worker.id));

    // The command comes from the profile's entry.
    const entryBrief = `write the plan ${report("Plan written.")}`;
    const viaEntry = await startThroughConductor({ task: "CMD-2", brief: entryBrief, profile: "mock-entry" });
    assert.equal(viaEntry.started.agent, "mock-entry");
    assert.equal(viaEntry.started.workflow, "/ai-sdlc");
    assert.ok(viaEntry.started.rules_for_this_workflow?.includes(CONDUCTOR_COMMAND), JSON.stringify(viaEntry.started));
    const entryPrompt = await until("the entry worker's brief", () => promptsIn(viaEntry.worker.cwd)[0]);
    assert.ok(entryPrompt.text!.startsWith("/ai-sdlc write the plan"), entryPrompt.text!.slice(0, 80));
    assert.ok(entryPrompt.text!.includes(`- ${WORKER_COMMAND}`), "the worker rule tied to the command its entry supplies");
    await until("the entry worker's report", () => reportToConductor(viaEntry.worker.id));
    await settled();
  });

  test("9. adding, changing and removing a standing conductor rule each put a [tacet] line before the open conductor", async () => {
    // A rule that is not the conductor's says nothing to it.
    const quietRule = await gw.ok("POST", "/rules", { text: "Name branches after the ticket.", when: { roles: ["worker"] } });
    const rule = await gw.ok("POST", "/rules", { text: "Answer the human in one short paragraph.", title: "Brevity", when: { roles: ["conductor"] } });
    const added = await until("the added line", () => conductorPrompts().find((e) => e.text!.includes("[tacet] A standing rule for you was added: Brevity")));
    assert.ok(added.text!.includes("Rule 'Brevity':\nAnswer the human in one short paragraph."));
    assert.ok(!conductorPrompts().some((e) => e.text!.includes("Name branches after the ticket.")), "a worker rule is not announced to the conductor");

    await gw.ok("PUT", `/rules/${rule.id}`, { text: "Answer the human in two sentences at most.", title: "Brevity", when: { roles: ["conductor"] } });
    const changed = await until("the changed line", () => conductorPrompts().find((e) => e.text!.includes("[tacet] A standing rule for you was changed: Brevity")));
    assert.ok(changed.text!.includes("Answer the human in two sentences at most."));

    await gw.ok("DELETE", `/rules/${rule.id}`);
    await until("the removed line", () => conductorPrompts().find((e) => e.text!.includes("[tacet] A standing rule for you was removed: Brevity")));
    await gw.ok("DELETE", `/rules/${quietRule.id}`);
    await settled();
  });

  test("17. a conductor rule with a doc reaches the conductor with the file; one that stops being the conductor's counts as removed", async () => {
    const rule = await gw.ok("POST", "/rules", { text: "Follow the merge policy.", title: "Merge policy", doc: "docs/ui.md", when: { roles: ["conductor"] } });
    const added = await until("the added line", () => conductorPrompts().find((e) => e.text!.includes("[tacet] A standing rule for you was added: Merge policy")));
    assert.ok(added.text!.includes(`Rule 'Merge policy':\nFollow the merge policy.\nThe file docs/ui.md:\n${UI_DOC}`), added.text);
    await gw.ok("PUT", `/rules/${rule.id}`, { text: "Follow the merge policy.", title: "Merge policy", doc: "docs/ui.md", when: { roles: ["worker"] } });
    await until("the removed line", () => conductorPrompts().find((e) => e.text!.includes("[tacet] A standing rule for you was removed: Merge policy")));
    await gw.ok("DELETE", `/rules/${rule.id}`);
    await settled();
    assert.ok(!conductorPrompts().some((e) => e.text!.includes("was removed: Merge policy") && e.text!.includes("was changed: Merge policy")));
  });

  test("18. the one-time sign-in link the gateway prints signs a browser in once", async () => {
    const link = /(http:\/\/127\.0\.0\.1:\d+\/auth\/\S+)/.exec(gw.output)?.[1];
    assert.ok(link, `the gateway printed a sign-in link: ${gw.output}`);
    const first = await fetch(link, { redirect: "manual" });
    assert.equal(first.status, 302);
    const cookie = first.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie, "it sets a session cookie");
    const state = await fetch(`${gw.url}/v1/state`, { headers: { cookie } });
    assert.equal(state.status, 200);
    assert.ok(((await state.json()) as Json).result.rules.length > 0);
    const again = await fetch(link, { redirect: "manual" });
    assert.notEqual(again.status, 302, "the link works once");
    assert.equal((await fetch(`${gw.url}/v1/state`)).status, 401, "nothing is served without signing in");
  });

  test("10. rule_set raises a card and answering it saves the rule; an over-long rule is refused to the conductor with no card", async () => {
    const cardsBefore = gw.events.filter((e) => e.type === "card.raised").length;
    await gw.ok("POST", "/chat/messages", {
      text: `From now on, keep pull requests small. ${call("conductor", "rule_set", { text: "Keep each pull request under 400 changed lines.", title: "Small PRs", kind: "instruction", when: { roles: ["worker"] } })}`,
    });
    const proposed = await until("rule_set", () => toolCalls("conductor", "rule_set").find((e) => e.args.title === "Small PRs"));
    assert.equal(proposed.isError, false, proposed.result);
    const pending = JSON.parse(proposed.result!).pending_card;
    const raised = await until("the rule card", () => gw.events.find((e) => e.type === "card.raised" && e.card.id === pending));
    assert.equal(raised.card.kind, "rule");
    assert.match(raised.card.body, /Keep each pull request under 400 changed lines\./);
    assert.match(raised.card.body, /Applies to: worker/);
    assert.ok(!(await gw.ok("GET", "/state")).rules.some((r: Json) => r.title === "Small PRs"), "not active before the human answers");
    await gw.ok("POST", `/cards/${pending}/answer`, { optionId: "accept" });
    const saved = await until("the rule to be saved", async () => (await gw.ok("GET", "/state")).rules.find((r: Json) => r.title === "Small PRs"));
    assert.deepEqual(saved.when, { roles: ["worker"] });
    const file = JSON.parse(readFileSync(join(project, ".tacet", "rules.json"), "utf8"));
    assert.ok(file.rules.some((r: Json) => r.id === saved.id && r.scope === "all"));
    ids.smallPrs = saved.id;

    await settled();
    await gw.ok("POST", "/chat/messages", { text: `And this one. ${call("conductor", "rule_set", { text: "z".repeat(4001), title: "Too long", kind: "instruction" })}` });
    const refused = await until("the long rule_set", () => toolCalls("conductor", "rule_set").find((e) => e.args.title === "Too long"));
    assert.equal(refused.isError, true);
    assert.match(refused.result!, /text is over 4,000 characters/);
    assert.equal(gw.events.filter((e) => e.type === "card.raised").length, cardsBefore + 1, "no card for the long rule");
    await settled();
  });

  test("11. a worker whose tags match the routing rule runs on the second profile", async () => {
    const { started, worker } = await startThroughConductor({ task: "ROUTE-1", brief: `Routed work. ${report("Routed work done.")}`, tags: ["routed"] });
    assert.equal(started.agent, "mock-b");
    assert.equal(worker.profile, "mock-b");
    const prompt = await until("the routed worker's brief", () => promptsIn(worker.cwd)[0]);
    assert.equal(prompt.profile, "mock-b", "the process that got the brief is the mock-b profile's");
    assert.ok(!prompt.text!.includes(ROUTING), "a routing rule is not an instruction");
    await until("the routed worker's report", () => reportToConductor(worker.id));
    await settled();
  });

  test("12. a worker on a profile that loads the rule's file by itself is told so and is not sent back for it", async () => {
    const brief = `Style the loader. ${write("gui/loader.tsx", "export const Loader = () => null;\n")} ${report("Loader styled.")}`;
    const { worker } = await startThroughConductor({ task: "LOADS-1", brief, profile: "mock-loads" });
    const prompt = await until("the loads worker's brief", () => promptsIn(worker.cwd)[0]);
    assert.ok(prompt.text!.includes("- Your agent normally loads `docs/ui.md` by itself. If you do not already have it, read the rule 'UI style' with rule_read."), prompt.text);
    assert.ok(!prompt.text!.includes("- Before changing files matching `gui/**`, read the rule 'UI style'"));
    assert.equal(worker.rulesPointed, undefined, "nothing to be sent back for");
    const delivered = await until("the loads worker's report", () => reportToConductor(worker.id));
    assert.match(delivered.text!, /Loader styled\./);
    await settled();
    assert.equal(promptsIn(worker.cwd).length, 1, "not sent back");
    assert.equal((await workerRecord(worker.id)).measure.sentBack, undefined);
  });

  test("15. the outcomes table counts the ended workers and the one sent back", async () => {
    const workers = gw.events.filter((e) => e.type === "worker.started").map((e) => e.worker);
    const open = workers.filter((w: Json) => !w.reviewOf);
    for (const w of open) await gw.ok("POST", `/workers/${w.id}/stop`, { now: true });
    await until("every worker to end", async () => {
      for (const w of workers) {
        const state = (await workerRecord(w.id)).state;
        if (state !== "stopped" && state !== "failed") return false;
      }
      return true;
    });
    const rows: Json[] = await gw.ok("GET", "/dashboard/outcomes");
    const row = (agent: string) => rows.find((r) => r.agent === agent);
    const byAgent = (agent: string) => open.filter((w: Json) => w.agent === agent).length;
    assert.equal(byAgent("mock"), 4, "four workers on the mock: UI-1, UI-2, DOC-1, CMD-1");
    assert.equal(row("mock")?.workers, 4, JSON.stringify(rows));
    assert.equal(row("mock").sentBack, 1, "UI-1 was sent back once for the rule");
    assert.equal(row("mock").reviewed, 1);
    assert.equal(row("mock").approvedFirst, 1);
    assert.equal(row("mock").failed, 0);
    assert.equal(row("mock").small, true);
    for (const agent of ["mock-b", "mock-entry", "mock-loads"]) {
      assert.equal(row(agent)?.workers, 1, `${agent}: ${JSON.stringify(rows)}`);
      assert.equal(row(agent).sentBack, 0);
    }
    assert.equal(rows.reduce((sum, r) => sum + r.workers, 0), open.length, "reviewers are left out");
    // The task list carries the same measure.
    const tasks: Json[] = await gw.ok("GET", "/tasks");
    assert.equal(tasks.find((t) => t.task === "UI-1")?.measure?.sentBack, 1, JSON.stringify(tasks.find((t) => t.task === "UI-1")));
    assert.equal(tasks.find((t) => t.task === "UI-2")?.measure?.sentBack, 0);
  });

  test("16. after the human clears the conversation, the next first turn carries the conductor's rules once", async () => {
    await settled();
    await gw.ok("POST", "/chat/clear");
    const before = conductorPrompts().length;
    await gw.ok("POST", "/chat/messages", { text: "Start afresh, please." });
    const first = await until("the first turn of the new conversation", () => conductorPrompts()[before]);
    assert.ok(first.text!.includes("[human] Start afresh, please."), "it is the turn with the new message");
    assert.equal(count(first.text!, CONDUCTOR_HEADING), 1, first.text);
    assert.equal(count(first.text!, CONDUCTOR_STANDING), 1);
    await settled();
  });

  test("13. after a restart the rules are all still there and still apply, and the conductor is told them once", async () => {
    const rulesBefore = (await gw.ok("GET", "/state")).rules;
    const fileBefore = readFileSync(join(project, ".tacet", "rules.json"), "utf8");
    conductorPidsBefore = new Set(conductorPrompts().map((e) => e.pid));
    await gw.stop();
    await gw.allGone();
    gw = await RunningGateway.start(project);
    assert.deepEqual((await gw.ok("GET", "/state")).rules, rulesBefore);
    assert.equal(readFileSync(join(project, ".tacet", "rules.json"), "utf8"), fileBefore, "starting did not rewrite the file");

    const brief = `After the restart. ${write("gui/after.tsx", "export const After = () => null;\n")} ${report("Done after the restart.")} ${later} ${report("Done after the restart, second time.")}`;
    const { worker } = await startThroughConductor({ task: "RESTART-1", brief, tags: ["frontend"] });
    const first = conductorPrompts(conductorPidsBefore)[0]!.text!;
    assert.equal(count(first, CONDUCTOR_HEADING), 1, first);
    assert.equal(count(first, CONDUCTOR_STANDING), 1);
    const prompt = await until("the new worker's brief", () => promptsIn(worker.cwd)[0]);
    for (const line of [`- ${PLAIN}`, `- For files matching \`gui/**\`: ${SHORT_PATH}`, "- Before changing files matching `gui/**`, read the rule 'UI style' with rule_read.", `- ${OLD_STYLE}`, "- Keep each pull request under 400 changed lines."]) {
      assert.ok(prompt.text!.includes(line), `after the restart the brief still has: ${line}`);
    }
    // The path rule still sends back a worker that did not read it.
    await until("the restarted worker's report", () => reportToConductor(worker.id));
    assert.equal(promptsIn(worker.cwd).length, 2);
    assert.ok(promptsIn(worker.cwd)[1]!.text!.startsWith(SENT_BACK));
    await settled();
    // Only the one first turn of this process carries the heading.
    assert.equal(conductorPrompts(conductorPidsBefore).filter((e) => e.text!.includes(CONDUCTOR_HEADING)).length, 1);
  });

  test("20. a conductor rule added after a restart, before the conductor has spoken, reaches it once", async () => {
    await settled();
    const pidsBefore = new Set(conductorPrompts().map((e) => e.pid));
    await gw.stop();
    await gw.allGone();
    gw = await RunningGateway.start(project);
    const rule = await gw.ok("POST", "/rules", { text: "Tell the human which agent ran each worker.", title: "Name the agent", when: { roles: ["conductor"] } });
    const first = await until("the conductor's first turn after the restart", () => conductorPrompts(pidsBefore)[0]);
    assert.equal(count(first.text!, "Tell the human which agent ran each worker."), 1, `the new rule once:\n${first.text}`);
    assert.equal(count(first.text!, CONDUCTOR_STANDING), 1);
    await settled();
    await gw.ok("DELETE", `/rules/${rule.id}`);
    await settled();
  });

  test("14. an old rules file is read, applies, is left as it is until a rule is saved, and is then version 2 with its scopes kept", async () => {
    const old = {
      rules: [
        { id: "old-fe", text: "Old frontend rule: use the design tokens.", scope: "tag:frontend", kind: "instruction", createdAt: "2025-01-01T00:00:00.000Z" },
        { id: "old-all", text: "Old rule for everyone: keep functions short.", scope: "all", kind: "instruction", createdAt: "2025-01-01T00:00:00.000Z" },
        { id: "old-be", text: "Old backend rule: log every request.", scope: "tag:backend", kind: "instruction", createdAt: "2025-01-01T00:00:00.000Z" },
      ],
    };
    const oldText = `${JSON.stringify(old, null, 2)}\n`;
    // It rolls the conductor over after three turns, for scenario 19.
    const oldProject = makeProject("old-project", { ".tacet/rules.json": oldText }, { conductorRollover: { turns: 3, idleMinutes: 0 } });
    await gw.stop();
    gw = await RunningGateway.start(oldProject);
    const rules = (await gw.ok("GET", "/state")).rules;
    assert.deepEqual(
      rules.map((r: Json) => [r.id, r.when]),
      [
        ["old-fe", { tags: ["frontend"] }],
        ["old-all", {}],
        ["old-be", { tags: ["backend"] }],
      ],
    );
    const { worker } = await startThroughConductor({ task: "OLD-1", brief: `Old project work. ${report("Old project work done.")}`, tags: ["frontend"] });
    const prompt = await until("the worker's brief in the old project", () => promptsIn(worker.cwd)[0]);
    assert.ok(prompt.text!.includes("- Old frontend rule: use the design tokens."));
    assert.ok(prompt.text!.includes("- Old rule for everyone: keep functions short."));
    assert.ok(!prompt.text!.includes("Old backend rule"));
    await until("the old project's report", () => reportToConductor(worker.id));
    await settled();
    assert.equal(readFileSync(join(oldProject, ".tacet", "rules.json"), "utf8"), oldText, "not rewritten before a save");

    await gw.ok("POST", "/rules", { text: "A new rule in the old project.", when: { paths: ["src/**"] } });
    const file = JSON.parse(readFileSync(join(oldProject, ".tacet", "rules.json"), "utf8"));
    assert.equal(file.version, 2);
    assert.deepEqual(
      file.rules.map((r: Json) => [r.id, r.scope, r.when, r.text]),
      [
        ["old-fe", "tag:frontend", { tags: ["frontend"] }, old.rules[0]!.text],
        ["old-all", "all", {}, old.rules[1]!.text],
        ["old-be", "tag:backend", { tags: ["backend"] }, old.rules[2]!.text],
        [file.rules[3].id, "v2:only", { paths: ["src/**"] }, "A new rule in the old project."],
      ],
    );
    assert.equal(file.rules[0].createdAt, "2025-01-01T00:00:00.000Z");
  });

  test("19. after a rollover the new session's snapshot carries the conductor's rules once, also when a rule change is waiting", async () => {
    // The old project's conductor has had two turns (OLD-1 and its report); a rule notice is the third.
    const pidsBefore = new Set(conductorPrompts().map((e) => e.pid));
    const rule = await gw.ok("POST", "/rules", { text: "Old project: say which branch holds the work.", title: "Say the branch", when: { roles: ["conductor"] } });
    await until("the added line", () => conductorPrompts().find((e) => e.text!.includes("[tacet] A standing rule for you was added: Say the branch")));
    await settled();
    const before = conductorPrompts().length;
    await gw.ok("POST", "/chat/messages", { text: "Carry on with the old project." });
    const rolled = await until("the rollover turn", () => conductorPrompts()[before]);
    assert.ok(rolled.text!.includes("Tacet started a fresh session for you because the earlier one had grown long."), rolled.text);
    assert.ok(!pidsBefore.has(rolled.pid) || rolled.turn === 1, "a new session");
    assert.equal(count(rolled.text!, CONDUCTOR_HEADING), 1, rolled.text);
    assert.equal(count(rolled.text!, "Old project: say which branch holds the work."), 1, rolled.text);
    await settled();

    // Two more turns, and a rule change comes in as the session is due to roll over again.
    for (const text of ["One.", "Two."]) {
      const n = conductorPrompts().length;
      await gw.ok("POST", "/chat/messages", { text });
      await until(`the turn for ${text}`, () => conductorPrompts()[n]);
      await settled();
    }
    const n = conductorPrompts().length;
    await gw.ok("PUT", `/rules/${rule.id}`, { text: "Old project: always say which branch holds the work.", title: "Say the branch", when: { roles: ["conductor"] } });
    const next = await until("the turn after the change", () => conductorPrompts()[n]);
    assert.ok(next.text!.includes("Tacet started a fresh session for you"), next.text);
    assert.equal(count(next.text!, "Old project: always say which branch holds the work."), 1, `the rule once, not in the snapshot and again in a notice:\n${next.text}`);
    await settled();
    await gw.stop();
    await gw.allGone();
  });

  test("21. a report held for the checks when the gateway stops is run through again after it starts: sent back for the rule once, delivered once", async () => {
    // A check that takes a few seconds, so the gateway can be stopped while the report is held for it.
    const slow = { name: "slow", command: `"${process.execPath}" -e "setTimeout(() => {}, 2500)"` };
    // Its worker agent can load an earlier session, so the worker can be sent back after the restart.
    const resumable = { ...mockProfile("mock"), env: { MOCK_PROFILE: "mock", MOCK_RESUME: "1" } };
    const heldProject = makeProject("held-project", {}, { checks: [slow], profiles: [resumable] });
    gw = await RunningGateway.start(heldProject);
    await gw.ok("POST", "/rules", { text: UI_RULE, title: "UI style", doc: "docs/ui.md", when: { paths: ["gui/**"] } });
    const brief = `Build the menu. ${write("gui/menu.tsx", "export const Menu = () => null;\n")} ${report("Menu built.")} ${later} ${report("Menu brought in line.")}`;
    const { worker } = await startThroughConductor({ task: "HELD-1", brief });
    await until("the checks to be running", async () => (await workerRecord(worker.id)).verification?.status === "running");
    assert.ok((await workerRecord(worker.id)).reportHeld, "the report is held");
    const pidsBefore = new Set(agentLog().map((e) => e.pid));
    await gw.stop();
    await gw.allGone();

    gw = await RunningGateway.start(heldProject);
    // Run through again: the checks, then the rule it did not read, so it is sent back to a new session of its agent.
    const back = await until("the send-back after the restart", () => promptsIn(worker.cwd).find((e) => !pidsBefore.has(e.pid)), 30_000);
    assert.ok(back.text!.startsWith(SENT_BACK), back.text);
    const delivered = await until("the report to reach the conductor", () => conductorPrompts().find((e) => e.text!.includes(`[worker ${worker.id}`)), 30_000);
    await settled();
    const lines = conductorPrompts().flatMap((e) => e.text!.split("\n").filter((line) => line.startsWith(`[worker ${worker.id}`)));
    assert.equal(lines.length, 1, `delivered once: ${lines.join(" | ")}`);
    assert.ok(!lines[0]!.includes("] Menu built."), `the first report was not delivered: ${delivered.text}`);
    assert.equal(promptsIn(worker.cwd).filter((e) => e.text!.startsWith(SENT_BACK)).length, 1, "sent back once");
    const record = await workerRecord(worker.id);
    assert.deepEqual(record.measure.sentBack, { rule: 1 });
    assert.equal(record.reportHeld, undefined);
    await gw.stop();
    await gw.allGone();
  });
});
