/**
 * Headless mode's HTTP surface and its shutdown: who may mint a conductor token and keep a lease, which tools a
 * headless conductor has, and when an idle gateway stops itself.
 */
import assert from "node:assert/strict";
import { request } from "node:http";
import { after, afterEach, before, test } from "node:test";
import type { Gateway } from "../src/gateway.js";
import { Gateway as GatewayClass } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { raw, settingsFor } from "./fixtures/hosted.js";
import { callTool, conductor, HeldAdapter, makeRepo, profiles, removeRepo, sleep, startGateway, until } from "./fixtures/headless.js";

let repo: string;
const open: Gateway[] = [];
const track = async (...args: Parameters<typeof startGateway>) => {
  const rig = await startGateway(...args);
  open.push(rig.gateway);
  return rig;
};

before(() => {
  repo = makeRepo();
});
afterEach(async () => {
  for (const gateway of open.splice(0)) await gateway.shutdown();
});
after(() => removeRepo(repo));

const local = (gateway: Gateway) => {
  const url = new URL(gateway.url);
  return { port: Number(url.port), host: url.host };
};
const asLocal = (gateway: Gateway, extra: Record<string, string> = {}) => ({ host: local(gateway).host, ...extra });
const json = (text: string) => JSON.parse(text) as { ok: boolean; result?: any; error?: string };

test("the token route needs the local token, and hands out a token, a lease and the cursor", async () => {
  const { gateway, auth } = await track(repo);
  const { port } = local(gateway);
  const withToken = asLocal(gateway, { authorization: `Bearer ${auth.token}` });

  assert.equal((await raw(port, "POST", "/v1/conductor/token", asLocal(gateway), "{}")).status, 401);
  assert.equal((await raw(port, "POST", "/v1/conductor/token", asLocal(gateway, { authorization: "Bearer nope" }), "{}")).status, 401);

  const res = await raw(port, "POST", "/v1/conductor/token", withToken, "{}");
  assert.equal(res.status, 200);
  const { token, leaseId, cursor } = json(res.body).result;
  assert.equal(typeof token, "string");
  assert.match(leaseId, /^lease-/);
  assert.equal(cursor, 0);

  // The token it gave is a conductor's, and not the local one.
  assert.equal((await callTool(gateway, token, "tacet_status")).ok, true);
  assert.equal((await raw(port, "GET", "/v1/state", asLocal(gateway, { authorization: `Bearer ${token}` }))).status, 401);
  assert.equal(json((await raw(port, "GET", "/v1/state", withToken)).body).result.mode, "headless");
});

test("a gateway with its own conductor refuses to mint one", async () => {
  const { gateway, auth } = await track(repo, { headless: false });
  const res = await raw(local(gateway).port, "POST", "/v1/conductor/token", asLocal(gateway, { authorization: `Bearer ${auth.token}` }), "{}");
  assert.equal(res.status, 409);
  assert.match(json(res.body).error!, /--headless/);
  assert.equal(json((await raw(local(gateway).port, "GET", "/v1/state", asLocal(gateway, { authorization: `Bearer ${auth.token}` }))).body).result.mode, "native");
});

test("the public listener of a hosted gateway never serves the token route", async () => {
  const gateway = new GatewayClass({
    auth: new LocalTokenAuth(),
    publicAuth: new LocalTokenAuth("good"),
    server: settingsFor(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: new HeldAdapter(),
    profiles,
    projectRoot: repo,
    availableProfiles: ["alpha"],
    headless: true,
  });
  await gateway.listen();
  open.push(gateway);
  const port = gateway.publicPort!;
  for (const path of ["/v1/conductor/token", "/v1/conductor/token/", "/v1//conductor//token", "/v1/conductor/token//"]) {
    const r = await raw(port, "POST", path, { host: "tacet.test", authorization: "Bearer good" }, "{}");
    assert.equal(r.status, 403, path);
    assert.equal(json(r.body).error, "only available on this machine", path);
  }
  // The lease routes are internal, so the public listener does not have them at all.
  for (const [method, path] of [["POST", "/internal/conductor/heartbeat"], ["DELETE", "/internal/conductor/lease"]] as const) {
    assert.equal((await raw(port, method, path, { host: "tacet.test", authorization: "Bearer good" }, "{}")).status, 404);
  }
});

async function lease(gateway: Gateway, auth: LocalTokenAuth) {
  const res = await raw(local(gateway).port, "POST", "/v1/conductor/token", asLocal(gateway, { authorization: `Bearer ${auth.token}` }), "{}");
  return json(res.body).result as { token: string; leaseId: string; cursor: number };
}

test("the lease routes refuse browsers, bad tokens and other methods", async () => {
  const { gateway, auth } = await track(repo);
  const { port } = local(gateway);
  const { token, leaseId } = await lease(gateway, auth);
  const body = JSON.stringify({ leaseId });
  const bearer = (t: string) => asLocal(gateway, { authorization: `Bearer ${t}` });

  for (const [method, path] of [["POST", "/internal/conductor/heartbeat"], ["DELETE", "/internal/conductor/lease"]] as const) {
    assert.equal((await raw(port, method, path, { ...bearer(token), origin: "http://evil.example" }, method === "POST" ? body : undefined)).status, 403, `${method} ${path} with an Origin`);
    assert.equal((await raw(port, method, path, asLocal(gateway), method === "POST" ? body : undefined)).status, 401, `${method} ${path} without a token`);
    assert.equal((await raw(port, method, path, bearer("nope"), method === "POST" ? body : undefined)).status, 401, `${method} ${path} with a bad token`);
    assert.equal((await raw(port, method, path, bearer(auth.token), method === "POST" ? body : undefined)).status, 401, `${method} ${path} with the local token`);
  }
  assert.equal((await raw(port, "GET", "/internal/conductor/heartbeat", bearer(token))).status, 404);
  assert.equal((await raw(port, "DELETE", "/internal/conductor/heartbeat", bearer(token))).status, 404);
  assert.equal((await raw(port, "POST", "/internal/conductor/lease", bearer(token), body)).status, 404);
  // None of that touched the lease.
  assert.equal((await callTool(gateway, token, "tacet_status")).result.active_conductors, 1);
});

test("a heartbeat renews the lease and a release ends it with its token", async () => {
  const { gateway, auth } = await track(repo);
  const { port } = local(gateway);
  const a = await lease(gateway, auth);
  const b = await lease(gateway, auth);
  const bearer = (t: string) => asLocal(gateway, { authorization: `Bearer ${t}` });

  assert.equal(json((await raw(port, "POST", "/internal/conductor/heartbeat", bearer(a.token), JSON.stringify({ leaseId: a.leaseId }))).body).ok, true);
  // A bridge cannot keep another's lease alive, or name one that does not exist.
  assert.equal((await raw(port, "POST", "/internal/conductor/heartbeat", bearer(a.token), JSON.stringify({ leaseId: b.leaseId }))).status, 404);
  assert.equal((await raw(port, "POST", "/internal/conductor/heartbeat", bearer(a.token), JSON.stringify({ leaseId: "lease-x" }))).status, 404);
  assert.equal((await raw(port, "POST", "/internal/conductor/heartbeat", bearer(a.token), "{}")).status, 400);
  assert.equal((await callTool(gateway, a.token, "tacet_status")).result.active_conductors, 2);

  const released = await raw(port, "DELETE", "/internal/conductor/lease", bearer(a.token));
  assert.deepEqual(json(released.body), { ok: true, result: { released: true } });
  assert.equal((await callTool(gateway, a.token, "tacet_status")).error, "unknown token");
  assert.equal((await raw(port, "POST", "/internal/conductor/heartbeat", bearer(a.token), JSON.stringify({ leaseId: a.leaseId }))).status, 401);
  assert.equal((await raw(port, "DELETE", "/internal/conductor/lease", bearer(a.token))).status, 401);
  assert.equal((await callTool(gateway, b.token, "tacet_status")).result.active_conductors, 1);
});

test("a native gateway has no lease routes", async () => {
  const { gateway } = await track(repo, { headless: false });
  const { port } = local(gateway);
  assert.equal((await raw(port, "POST", "/internal/conductor/heartbeat", asLocal(gateway, { authorization: "Bearer x" }), "{}")).status, 404);
  assert.equal((await raw(port, "DELETE", "/internal/conductor/lease", asLocal(gateway, { authorization: "Bearer x" }))).status, 404);
});

test("a headless conductor has the new tools and none of the omitted ones", async () => {
  const { gateway } = await track(repo);
  const omitted = ["chat_block", "card_raise", "card_withdraw", "ledger_record", "ledger_read", "schedule_set", "schedule_list", "schedule_runs", "schedule_pause", "schedule_resume", "schedule_remove"];
  for (const name of omitted) {
    await assert.rejects(gateway.handleTool(conductor, name, {}), new RegExp(`"${name}" is not available in headless mode`));
  }
  assert.ok(await gateway.handleTool(conductor, "worker_list", {}));
  assert.ok(await gateway.handleTool(conductor, "tacet_status", {}));
  assert.ok(await gateway.handleTool(conductor, "inbox_read", {}));
});

test("a worker cannot call the headless tools", async () => {
  const { gateway, adapter } = await track(repo);
  adapter.hold();
  const { worker_id } = (await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "x" })) as { worker_id: string };
  for (const name of ["tacet_status", "worker_wait", "inbox_read"]) {
    await assert.rejects(gateway.handleTool({ role: "worker", workerId: worker_id }, name, {}), /workers cannot call/);
  }
  adapter.letGo();
});

test("a request that hangs up ends its worker_wait", async () => {
  const { gateway, auth } = await track(repo);
  const { token } = await lease(gateway, auth);
  const waiters = () => (gateway as unknown as { headless: { inbox: { waiters: Set<unknown> } } }).headless.inbox.waiters.size;
  const req = request(`${gateway.url}/internal/tool`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  req.on("error", () => {});
  req.end(JSON.stringify({ tool: "worker_wait", args: { timeout_seconds: 120 } }));
  await until(() => waiters() === 1, "the wait to begin");
  req.destroy();
  await until(() => waiters() === 0, "the wait to end after the hang-up");
});

// ---- idle shutdown ---------------------------------------------------------------------

// Long enough that starting a worker (a git worktree) takes less time than the gateway needs to count as idle.
const IDLE_MINUTES = 0.025;
const IDLE_MS = IDLE_MINUTES * 60_000;
const idleRig = async (overrides: Parameters<typeof startGateway>[1] = {}) => {
  let stops = 0;
  const gateway = (await track(repo, { idleMinutes: IDLE_MINUTES, headlessIdleCheckMs: 20, ...overrides, adapter: overrides.adapter })).gateway;
  gateway.onShutdownRequest = () => void (stops += 1);
  return { gateway, stops: () => stops };
};

test("an idle gateway asks to shut down, even with idle workers", async () => {
  const { gateway, stops } = await idleRig();
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "x" });
  await until(() => gateway.isQuiet(), "the worker to go idle");
  assert.equal((await gateway.listWorkers())[0]!.state, "idle");
  await until(() => stops() > 0, "the idle shutdown", 5000);
  assert.equal(stops(), 1, "it asks once");
});

test("a running worker keeps the gateway up", async () => {
  const adapter = new HeldAdapter();
  adapter.hold();
  const { gateway, stops } = await idleRig({ adapter });
  // A bridge is attached while it starts the worker, as in real use: making the worktree can take longer than the idle time here.
  const { token } = gateway.registerConductor();
  await gateway.handleTool(conductor, "worker_start", { task: "T-1", brief: "x" });
  (gateway as unknown as { headless: { release(t: string): boolean } }).headless.release(token);
  await sleep(IDLE_MS * 1.5);
  assert.equal(stops(), 0);
  adapter.letGo();
  await until(() => stops() > 0, "the shutdown once the worker is idle", 5000);
});

test("an open card keeps the gateway up until it is answered", async () => {
  const { gateway, stops } = await idleRig();
  const { pending_card } = (await gateway.handleTool(conductor, "rule_set", { text: "x", scope: "all", kind: "instruction" })) as { pending_card: string };
  await sleep(IDLE_MS * 1.5);
  assert.equal(stops(), 0);
  await gateway.answerCard(pending_card, { optionId: "reject" });
  await until(() => stops() > 0, "the shutdown after the card", 5000);
});

test("an attached bridge or an open GUI keeps the gateway up", async () => {
  const { gateway, stops } = await idleRig();
  const { token } = gateway.registerConductor();
  const unsubscribe = await gateway.subscribe(() => {});
  await sleep(IDLE_MS * 1.5);
  assert.equal(stops(), 0);
  unsubscribe();
  assert.equal(stops(), 0, "the bridge is still attached");
  const headless = (gateway as unknown as { headless: { release(t: string): boolean } }).headless;
  headless.release(token);
  await until(() => stops() > 0, "the shutdown after both left", 5000);
});

test("without idleMinutes the gateway never asks", async () => {
  const { gateway, stops } = await idleRig({ idleMinutes: 0 });
  await sleep(300);
  assert.equal(stops(), 0);
  assert.ok(gateway);
});
