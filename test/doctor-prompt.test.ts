/**
 * `tacet doctor --prompt`: one tiny prompt per agent, and what came back or why not.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import { PROBE_PROMPT, probeAgent } from "../src/commands/doctor.js";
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
