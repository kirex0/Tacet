/**
 * `tacet doctor --prompt`: one tiny prompt per agent, and what came back or why not.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { AcpAdapter } from "../src/adapters/acp.js";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { doctor, PROBE_PROMPT, probeAgent } from "../src/commands/doctor.js";
import { init } from "../src/commands/init.js";
import type { AgentProfile } from "../src/core/types.js";

const profile: AgentProfile = { name: "fake", agent: "fake", command: "x" };

class Fake implements AgentSession {
  readonly sessionId = "s";
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  closed = false;
  cancelled = false;
  constructor(private readonly options: StartSessionOptions, private readonly behave: (session: Fake, options: StartSessionOptions) => Promise<void>) {}
  async prompt(text: string) {
    this.prompts.push(text);
    await this.behave(this, this.options);
    return { stopReason: "end_turn" };
  }
  async cancel() {
    this.cancelled = true;
  }
  async close() {
    this.closed = true;
  }
}

function adapterOf(behave: (session: Fake, options: StartSessionOptions) => Promise<void>): AgentAdapter & { session?: Fake } {
  const adapter: AgentAdapter & { session?: Fake } = {
    async start(options) {
      adapter.session = new Fake(options, behave);
      return adapter.session;
    },
  };
  return adapter;
}

test("an agent that answers is reported with its reply and how long it took", async () => {
  const adapter = adapterOf(async (_, options) => options.hooks.onUpdate({ kind: "text", text: "ready" }));
  const result = await probeAgent(adapter, profile, 2000);
  assert.deepEqual([result.profile, result.answered, result.reply, result.error], ["fake", true, "ready", undefined]);
  assert.ok(result.ms >= 0 && result.ms < 2000);
  assert.deepEqual(adapter.session!.prompts, [PROBE_PROMPT]);
  assert.equal(PROBE_PROMPT, "Reply with the single word: ready");
  assert.equal(adapter.session!.closed, true);
});

test("an agent that answers with no text still answered, and says so", async () => {
  const result = await probeAgent(adapterOf(async () => {}), profile, 2000);
  assert.deepEqual([result.answered, result.reply], [true, undefined]);
});

test("an agent that fails with Authentication required is reported with that text", async () => {
  const adapter = adapterOf(async () => {
    throw new Error("Authentication required");
  });
  const result = await probeAgent(adapter, profile, 2000);
  assert.deepEqual([result.answered, result.error], [false, "Authentication required"]);
  assert.equal(adapter.session!.closed, true, "the session is closed after a failure");
});

test("an agent that cannot be started is reported with the error it failed with, cut to a readable length", async () => {
  const adapter: AgentAdapter = {
    async start() {
      throw new Error(`spawn failed\n${"x".repeat(1000)}`);
    },
  };
  const result = await probeAgent(adapter, profile, 2000);
  assert.equal(result.answered, false);
  assert.ok(result.error!.startsWith("spawn failed x"));
  assert.ok(result.error!.length <= 300 && result.error!.endsWith("..."));
});

test("an agent that never answers times out, and its session is cancelled and closed", async () => {
  const adapter = adapterOf(() => new Promise<void>(() => {}));
  const result = await probeAgent(adapter, profile, 100);
  assert.deepEqual([result.answered, result.error], [false, "no answer within 0.1s"]);
  assert.ok(result.ms >= 90);
  assert.deepEqual([adapter.session!.cancelled, adapter.session!.closed], [true, true]);
});

const installed = { ...profile, command: process.execPath };
const missing = {
  ...installed,
  name: "missing",
  args: [join(tmpdir(), "tacet-nonexistent-agent-fixture.cjs")],
  installHint: "Install the missing agent",
};
const unavailable = [missing, { ...missing, name: "also-missing" }, { ...installed, name: "mock", agent: "mock" }];

test("doctor reports found agents and counts them even when a handshake fails", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  t.mock.method(AcpAdapter.prototype, "start", async (options: StartSessionOptions) => {
    if (options.profile.name === "broken") throw new Error("Handshake failed");
    return new Fake(options, async () => {});
  });
  assert.equal(await doctor([installed, { ...installed, name: "broken" }, missing], []), 0);
  const output = log.mock.calls.map(({ arguments: args }) => args[0]).join("\n");
  assert.match(output, /fake\s+OK/);
  assert.match(output, /broken\s+error\s+Handshake failed/);
  assert.match(output, /1 of 2 found agents are ready: fake/);
  assert.doesNotMatch(output, /not installed|Install the missing agent/);
});

test("doctor shows a missing project's agent and either kind of explicitly named missing agent", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  for (const run of [
    () => doctor([missing], [missing.name]),
    () => doctor([missing], [], undefined, undefined, [missing.name]),
    () => doctor([missing], [], undefined, { agents: [missing.name] }),
  ]) {
    log.mock.resetCalls();
    assert.equal(await run(), 1);
    assert.match(log.mock.calls.map(({ arguments: args }) => args[0]).join("\n"), /^missing\s+not installed\s+Install the missing agent/m);
  }
});

test("doctor gives setup guidance when it finds no agents", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  assert.equal(await doctor(unavailable, []), 1);
  const output = log.mock.calls.map(({ arguments: args }) => args[0]).join("\n");
  assert.match(output, /No supported coding agents were found/);
  assert.match(output, /Supported agents: missing, also-missing\. Run `tacet doctor <agent>` for install instructions/);
  assert.doesNotMatch(output, /not installed|agents are ready|docs\/agents-and-models/);
});

test("doctor fails with no ready agents and omits the prompt heading when there is nobody to ask", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  t.mock.method(AcpAdapter.prototype, "start", async () => { throw new Error("Login required"); });
  const adapter = adapterOf(async () => {});
  for (const prompt of [undefined, { agents: [], adapter }]) {
    log.mock.resetCalls();
    assert.equal(await doctor([installed], [], undefined, prompt), 1);
    const output = log.mock.calls.map(({ arguments: args }) => args[0]).join("\n");
    assert.match(output, /fake\s+needs login/);
    assert.doesNotMatch(output, /Asking each agent|No supported coding agents were found/);
  }
  assert.equal(adapter.session, undefined);
});

test("init reports found agents and gives setup guidance when there are none", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  t.mock.method(AcpAdapter.prototype, "start", async () => { throw new Error("Login required"); });
  assert.equal(await init(tmpdir(), true, [installed, missing]), 1);
  const output = log.mock.calls.map(({ arguments: args }) => args[0]).join("\n");
  assert.match(output, /fake\s+needs login/);
  assert.doesNotMatch(output, /not installed/);

  log.mock.resetCalls();
  assert.equal(await init(tmpdir(), true, unavailable), 1);
  const emptyOutput = log.mock.calls.map(({ arguments: args }) => args[0]).join("\n");
  assert.match(emptyOutput, /No supported coding agents were found/);
  assert.match(emptyOutput, /Supported agents: missing, also-missing\. Run `tacet doctor <agent>` for install instructions/);
  assert.doesNotMatch(emptyOutput, /not installed|docs\/agents-and-models/);
});
