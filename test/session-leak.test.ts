/**
 * An agent that started but could not be taken into use is closed, not left running.
 * A conductor that fails this way is retried on every message and every schedule, so each one left behind adds up.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { GatewayEvent } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

/** Starts fine, then throws when the gateway reads what it offers. */
class BrokenAfterStart implements AgentAdapter {
  started = 0;
  closed = 0;
  async start(_options: StartSessionOptions): Promise<AgentSession> {
    this.started += 1;
    const adapter = this;
    return {
      sessionId: `s-${this.started}`,
      capabilities: { resume: false, needsLogin: false },
      get availableModels(): string[] {
        throw new Error("the list could not be read");
      },
      exited: new Promise(() => {}),
      async prompt() {
        return { stopReason: "end_turn" };
      },
      async cancel() {},
      async close() {
        adapter.closed += 1;
      },
    };
  }
}

test("a conductor that fails after its agent started closes that agent, every time it is retried", async () => {
  const project = mkdtempSync(join(tmpdir(), "tacet-leak-"));
  const adapter = new BrokenAfterStart();
  const gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles: [{ name: "boss", agent: "boss", command: "x" }],
    projectRoot: project,
    conductorProfile: "boss",
  });
  const events: GatewayEvent[] = [];
  await gateway.subscribe((event) => events.push(event));
  const failures = () => events.filter((e) => e.type === "conductor.state" && e.state === "failed").length;
  const until = async (count: number) => {
    for (let waited = 0; waited < 5000 && failures() < count; waited += 10) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  try {
    gateway.chat("hello");
    await until(1);
    gateway.chat("hello again");
    await until(2);
    assert.equal(failures(), 2);
    assert.equal(adapter.started, 2);
    assert.equal(adapter.closed, 2, "each agent that was started is closed");
  } finally {
    await gateway.shutdown();
    rmSync(project, { recursive: true, force: true, maxRetries: 5 });
  }
});
