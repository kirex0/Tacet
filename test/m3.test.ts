/**
 * M3 checks: the public API that both front ends use, and its sign-in and request protection.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { GatewayEvent } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

class EchoAdapter implements AgentAdapter {
  sessions: Array<{ options: StartSessionOptions; prompts: string[] }> = [];
  async start(options: StartSessionOptions): Promise<AgentSession> {
    const record = { options, prompts: [] as string[] };
    this.sessions.push(record);
    return {
      sessionId: `s-${this.sessions.length}`,
      capabilities: { resume: false, needsLogin: false },
      availableModels: [],
      exited: new Promise(() => {}),
      async prompt(text) {
        record.prompts.push(text);
        options.hooks.onUpdate({ kind: "text", text: `echo ${record.prompts.length}` });
        return { stopReason: "end_turn" };
      },
      async cancel() {},
      async close() {},
    };
  }
}

let project: string;
let gateway: Gateway;
let adapter: EchoAdapter;
let cookie = "";
const auth = new LocalTokenAuth();

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${gateway.url}${path}`, {
    method,
    redirect: "manual",
    headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async (response: Response) => (await response.json()) as { ok: boolean; result?: any; error?: string };
const settle = async () => {
  for (let calm = 0; calm < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
};

before(async () => {
  project = mkdtempSync(join(tmpdir(), "tacet-m3-"));
  adapter = new EchoAdapter();
  gateway = new Gateway({
    auth,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles: [
      { name: "alpha", agent: "alpha", command: "x" },
      { name: "boss", agent: "boss", command: "x" },
    ],
    projectRoot: project,
    conductorProfile: "boss",
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
  });
  await gateway.listen();
});
after(async () => {
  await gateway.shutdown();
  rmSync(project, { recursive: true, force: true, maxRetries: 5 });
});

test("the API refuses requests that are not signed in", async () => {
  assert.equal((await call("GET", "/v1/state")).status, 401);
  assert.equal((await call("POST", "/v1/chat/messages", { text: "hi" })).status, 401);
  assert.equal((await call("GET", "/v1/state", undefined, { authorization: "Bearer wrong" })).status, 401);
});

test("meta needs no sign-in and says the gateway is local", async () => {
  const response = await fetch(`${gateway.url}/v1/meta`);
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { ok: true, result: { api: 1, mode: "local" } });
});

test("a sign-in link works once, sets an HttpOnly same-site cookie, and then expires", async () => {
  const link = new URL(gateway.loginLink());
  const first = await call("GET", link.pathname);
  assert.equal(first.status, 302);
  const setCookie = first.headers.get("set-cookie")!;
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.equal((await call("GET", link.pathname)).status, 403, "the same link cannot be used twice");
  assert.equal((await call("GET", "/auth/deadbeef")).status, 403);

  cookie = setCookie.split(";")[0]!;
  const state = await json(await call("GET", "/v1/state"));
  assert.equal(state.ok, true);
  assert.equal(state.result.conductorProfile, "boss");
  assert.deepEqual(state.result.profiles.map((p: { name: string; available: boolean }) => [p.name, p.available]), [["alpha", true], ["boss", false]]);
});

test("a bearer token works in place of the cookie, for programmatic clients", async () => {
  const response = await fetch(`${gateway.url}/v1/state`, { headers: { authorization: `Bearer ${auth.token}` } });
  assert.equal(response.status, 200);
});

test("requests from another origin or with a foreign Host header are refused, even with the cookie", async () => {
  assert.equal((await call("POST", "/v1/chat/messages", { text: "hi" }, { origin: "https://evil.example" })).status, 403);
  // fetch does not let a caller set Host, so this one goes through node:http, as a rebinding attack would arrive.
  const foreignHost = await new Promise<number>((resolve, reject) => {
    const url = new URL(gateway.url);
    request({ host: url.hostname, port: url.port, path: "/v1/state", headers: { host: "evil.example", cookie } }, (res) => resolve(res.statusCode ?? 0))
      .on("error", reject)
      .end();
  });
  assert.equal(foreignHost, 403);
  const own = await call("GET", "/v1/state", undefined, { origin: gateway.url });
  assert.equal(own.status, 200);
});

test("chat, workers, cards and rules can all be driven through the API", async () => {
  assert.equal((await json(await call("POST", "/v1/chat/messages", { text: "hello" }))).ok, true);
  await settle();
  const boss = adapter.sessions.find((s) => s.options.profile.name === "boss")!;
  assert.match(boss.prompts[0]!, /\[human\] hello/);

  const started = await gateway.startWorker({ taskId: "T-1", brief: "work" });
  await settle();
  const read = await json(await call("GET", `/v1/workers/${started.id}`));
  assert.equal(read.result.worker.state, "idle");
  assert.match(read.result.recentOutput, /echo 1/);

  await call("POST", `/v1/workers/${started.id}/messages`, { text: "add tests too" });
  await settle();
  const workerSession = adapter.sessions.find((s) => s.options.profile.name === "alpha")!;
  assert.match(workerSession.prompts[1]!, /Message from the human:\nadd tests too/);
  assert.match(boss.prompts.join("\n"), /The human sent worker .* a message directly: add tests too/);

  const proposal = (await gateway.handleTool({ role: "conductor" }, "rule_set", { text: "Write tests first", scope: "all", kind: "instruction" })) as { pending_card: string };
  const bad = await json(await call("POST", `/v1/cards/${proposal.pending_card}/answer`, { optionId: "nope" }));
  assert.match(bad.error!, /has no option/);
  assert.equal((await json(await call("POST", `/v1/cards/${proposal.pending_card}/answer`, { optionId: "accept" }))).ok, true);

  const added = await json(await call("POST", "/v1/rules", { text: "Use small commits", scope: "tag:backend", kind: "instruction" }));
  assert.equal(added.result.scope, "tag:backend");
  const rules = (await json(await call("GET", "/v1/state"))).result.rules as Array<{ id: string; text: string }>;
  assert.deepEqual(rules.map((r) => r.text), ["Write tests first", "Use small commits"]);
  assert.equal((await call("DELETE", `/v1/rules/${added.result.id}`)).status, 200);
  assert.equal((await call("DELETE", `/v1/rules/${added.result.id}`)).status, 404);
  assert.match((await json(await call("POST", "/v1/rules", { text: "x", scope: "bogus" }))).error!, /invalid scope/);

  const withWhen = await json(await call("POST", "/v1/rules", { text: "Use Tailwind", title: "UI style", doc: "docs/ui.md", when: { tags: ["frontend"], paths: ["gui/**"] }, kind: "instruction" }));
  assert.deepEqual(withWhen.result.when, { tags: ["frontend"], paths: ["gui/**"] });
  assert.deepEqual([withWhen.result.title, withWhen.result.doc], ["UI style", "docs/ui.md"]);
  const refused = await call("POST", "/v1/rules", { text: "x", when: { tags: "x" } });
  assert.equal(refused.status, 400);
  assert.match((await json(refused)).error!, /tags/);
  // The web GUI's form sends empty agent and model for an instruction rule.
  const form = await json(await call("POST", "/v1/rules", { text: "From the form", scope: "all", kind: "instruction", agent: "", model: "" }));
  assert.equal(form.ok, true, form.error);
  const formPut = await json(await call("PUT", `/v1/rules/${form.result.id}`, { text: "Edited in the form", scope: "all", kind: "instruction", agent: "", model: "" }));
  assert.equal(formPut.ok, true, formPut.error);
  assert.equal(formPut.result.text, "Edited in the form");
  const noScope = await json(await call("POST", "/v1/rules", { text: "Everywhere" }));
  assert.deepEqual(noScope.result.when, {});

  assert.equal((await json(await call("POST", `/v1/workers/${started.id}/stop`))).ok, true);
  assert.equal((await json(await call("GET", `/v1/workers/${started.id}`))).result.worker.state, "stopped");
  assert.equal((await call("GET", "/v1/nothing")).status, 404);
});

test("a rule can be edited in place over the API, keeping its id, time and position", async () => {
  const seen: GatewayEvent[] = [];
  const stop = await gateway.subscribe((event) => seen.push(event));
  const first = (await json(await call("POST", "/v1/rules", { text: "edit me", scope: "all", kind: "instruction" }))).result;
  const second = (await json(await call("POST", "/v1/rules", { text: "stay put", scope: "all" }))).result;
  const before = (await json(await call("GET", "/v1/state"))).result.rules as Array<{ id: string }>;

  const put = await call("PUT", `/v1/rules/${first.id}`, { text: "edited", scope: "Tag:Backend", kind: "routing", agent: "alpha", model: "fast" });
  assert.equal(put.status, 200);
  const updated = (await json(put)).result;
  assert.deepEqual(updated, { id: first.id, createdAt: first.createdAt, text: "edited", scope: "tag:backend", when: { tags: ["backend"] }, kind: "routing", agent: "alpha", model: "fast" });
  const after = (await json(await call("GET", "/v1/state"))).result.rules as Array<{ id: string; text: string }>;
  assert.deepEqual(after.map((r) => r.id), before.map((r) => r.id), "order is unchanged");
  assert.equal(after.find((r) => r.id === first.id)?.text, "edited");
  assert.equal(after.find((r) => r.id === second.id)?.text, "stay put");
  const changed = seen.filter((e) => e.type === "rule.changed").at(-1);
  assert.ok(changed && changed.type === "rule.changed" && changed.rules.some((r) => r.id === first.id && r.text === "edited"), "rule.changed carries the edit");

  // Dropped fields are cleared, not kept: the body replaces the rule.
  const plain = (await json(await call("PUT", `/v1/rules/${first.id}`, { text: "plain", scope: "all" }))).result;
  assert.deepEqual([plain.kind, plain.agent, plain.model], ["instruction", undefined, undefined]);

  const count = seen.length;
  assert.match((await json(await call("PUT", `/v1/rules/${first.id}`, { text: "x", scope: "bogus" }))).error!, /invalid scope/);
  assert.match((await json(await call("PUT", `/v1/rules/${first.id}`, { scope: "all" }))).error!, /text/);
  assert.equal((await call("PUT", "/v1/rules/nope00", { text: "x", scope: "all" })).status, 404);
  assert.equal(seen.length, count, "a refused edit emits nothing");
  stop();
  await call("DELETE", `/v1/rules/${first.id}`);
  await call("DELETE", `/v1/rules/${second.id}`);
});

test("the event stream replays from any sequence number, so a late client sees the same history", async () => {
  const read = async (after: number) => {
    const controller = new AbortController();
    const response = await fetch(`${gateway.url}/v1/events?after=${after}`, { headers: { cookie }, signal: controller.signal });
    assert.match(response.headers.get("content-type")!, /text\/event-stream/);
    const reader = response.body!.getReader();
    let text = "";
    const deadline = Date.now() + 400;
    while (Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 100))]);
      if (chunk?.value) text += new TextDecoder().decode(chunk.value);
    }
    // Close the stream before going on. Left open, it sometimes killed this file's process on Windows
    // (exit code 0xC0000409, about 1 run in 75 under load) before any test had reported.
    await reader.cancel().catch(() => {});
    controller.abort();
    return text
      .split("\n\n")
      // Named events (appearance) are not history; an EventSource's default handler never sees them either.
      .flatMap((block) => (block.includes("data: ") && !block.startsWith("event: ") ? [JSON.parse(block.slice(block.indexOf("data: ") + 6)) as GatewayEvent] : []));
  };
  const all = await read(0);
  assert.ok(all.length > 5);
  assert.deepEqual(all.map((e) => e.seq), all.map((_, index) => index + 1), "events are numbered without gaps");
  assert.equal(all[0]!.type, "chat.message");
  const tail = await read(all.length - 2);
  assert.deepEqual(tail.map((e) => e.seq), [all.length - 1, all.length]);
});

test("the internal tool endpoint still rejects the human session token", async () => {
  const response = await fetch(`${gateway.url}/internal/tool`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" },
    body: JSON.stringify({ tool: "worker_list", args: {} }),
  });
  assert.deepEqual(await response.json(), { ok: false, error: "unknown token" });
});
