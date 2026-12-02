/**
 * The public listener of a hosted gateway: health, Host, base path, Origin, credentials and the
 * machine-only routes, checked in that order in front of the /v1 routes.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { raw, settingsFor, startHosted } from "./fixtures/hosted.js";

const h = { host: "tacet.test" };
const auth = { authorization: "Bearer good" };

let gateway: Gateway;
let port: number;
let localToken: string;
let close: () => Promise<void>;

before(async () => {
  ({ gateway, port, localToken, close } = await startHosted({ settings: { allowedOrigins: ["https://app.example"] } }));
});
after(async () => {
  await close();
});

test("health answers without a host or a sign-in", async () => {
  const r = await raw(port, "GET", "/healthz", { host: "10.0.0.7" });
  assert.equal(r.status, 200);
  assert.equal(r.body, "ok");
  assert.match(String(r.headers["content-type"]), /^text\/plain/);
});

test("an unexpected Host is refused", async () => {
  const r = await raw(port, "GET", "/v1/state", { host: "evil.test", ...auth });
  assert.equal(r.status, 403);
  assert.equal(JSON.parse(r.body).error, "unexpected Host header");
  assert.equal((await raw(port, "GET", "/v1/state", { host: "TACET.test", ...auth })).status, 200, "Host is compared in lower case");
});

test("a signed-in request reaches the API", async () => {
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...auth })).status, 200);
});

test("no credentials is 401 and the local token is not accepted here", async () => {
  const none = await raw(port, "GET", "/v1/state", h);
  assert.equal(none.status, 401);
  assert.equal(JSON.parse(none.body).error, "not signed in");
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, authorization: `Bearer ${localToken}` })).status, 401);
});

test("the internal endpoints are not on the public listener", async () => {
  assert.equal((await raw(port, "POST", "/internal/tool", { ...h, ...auth }, "{}")).status, 404);
  for (const path of ["/internal/tool", "/internal", "/internal/", "/internal//tool/", "/internal/anything"]) {
    for (const method of ["GET", "POST"]) {
      const r = await raw(port, method, path, { ...h, ...auth }, method === "POST" ? "{}" : undefined);
      assert.equal(r.status, 404, `${method} ${path}`);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: "not found" }, `${method} ${path}`);
    }
  }
});

test("machine-only routes are refused in public and served on loopback", async () => {
  const shutdown = await raw(port, "POST", "/v1/shutdown", { ...h, ...auth }, "{}");
  assert.equal(shutdown.status, 403);
  assert.equal(JSON.parse(shutdown.body).error, "only available on this machine");
  // Every spelling that reaches the same route is refused: route() drops empty segments.
  for (const name of ["login-link", "shutdown"]) {
    for (const path of [`/v1/${name}`, `/v1/${name}/`, `/v1//${name}`, `/v1//${name}//`]) {
      const r = await raw(port, "POST", path, { ...h, ...auth }, "{}");
      assert.equal(r.status, 403, path);
      assert.equal(JSON.parse(r.body).error, "only available on this machine", path);
    }
  }
  const local = new URL(gateway.url);
  assert.equal((await raw(Number(local.port), "POST", "/v1/login-link", { host: local.host, authorization: `Bearer ${localToken}` }, "{}")).status, 200);
});

test("an allowed origin gets headers naming it and no credentials header", async () => {
  const r = await raw(port, "GET", "/v1/state", { ...h, ...auth, origin: "https://app.example" });
  assert.equal(r.status, 200);
  assert.equal(r.headers["access-control-allow-origin"], "https://app.example");
  assert.equal(r.headers["vary"], "Origin");
  assert.equal(r.headers["access-control-expose-headers"], "x-tacet-truncated");
  assert.equal(r.headers["access-control-allow-credentials"], undefined);
  const refused = await raw(port, "GET", "/v1/state", { ...h, origin: "https://app.example" });
  assert.equal(refused.status, 401);
  assert.equal(refused.headers["access-control-allow-origin"], "https://app.example", "every response to an allowed origin names it");
  const preflight = await raw(port, "OPTIONS", "/v1/state", { ...h, origin: "https://app.example" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers["access-control-allow-methods"], "GET, POST, PUT, DELETE");
  assert.equal(preflight.headers["access-control-allow-headers"], "authorization, content-type, last-event-id");
  assert.equal(preflight.headers["access-control-max-age"], "600");
  assert.equal(preflight.headers["access-control-allow-credentials"], undefined);
});

test("an origin that is not listed is refused", async () => {
  const r = await raw(port, "GET", "/v1/state", { ...h, ...auth, origin: "https://other.example" });
  assert.equal(r.status, 403);
  assert.equal(JSON.parse(r.body).error, "cross-origin requests are not accepted");
  assert.equal(r.headers["access-control-allow-origin"], undefined);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...auth, origin: "http://tacet.test" })).status, 200, "the gateway's own origin is accepted");
});

test("a cookie is not honoured for a write without the gateway's own Origin", async () => {
  const cookie = { cookie: "tacet_session=good" };
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...cookie })).status, 200);
  assert.equal((await raw(port, "POST", "/v1/chat/messages", { ...h, ...cookie }, '{"text":"hi"}')).status, 403);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...cookie, origin: "https://app.example" })).status, 403);
  assert.equal((await raw(port, "PUT", "/v1/appearance", { ...h, ...cookie, origin: "http://tacet.test" }, "{}")).status, 200, "a write from the gateway's own origin is honoured");
});

test("meta says how to sign in and needs no sign-in", async () => {
  const r = JSON.parse((await raw(port, "GET", "/v1/meta", h)).body);
  assert.deepEqual(r, { ok: true, result: { api: 1, mode: "hosted", signIn: { tokens: false, passes: false, login: false }, frameAncestors: [] } });
  // Other spellings are not the open meta route: they need a sign-in like the rest of /v1.
  assert.equal((await raw(port, "GET", "/v1/meta/", h)).status, 401);
  assert.equal((await raw(port, "GET", "/v1//meta", h)).status, 401);
  // A request target that does not start with exactly one "/" is refused before any route is read.
  assert.equal((await raw(port, "POST", "//v1/shutdown", { ...h, ...auth }, "{}")).status, 400);
});

test("a request target must start with exactly one slash on the public listener", async () => {
  for (const target of ["//x/v1/state", "//healthz/v1/state", "//v1/passes", "//v1/state", "http://tacet.test/v1/state", "//healthz"]) {
    for (const method of ["GET", "POST"]) {
      const r = await raw(port, method, target, { ...h, ...auth }, method === "POST" ? "{}" : undefined);
      assert.equal(r.status, 400, `${method} ${target}`);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: "the request target must be a path starting with a single /" }, target);
    }
  }
  // The URL parser reads a backslash as a slash, so a target with one anywhere is refused too.
  for (const target of ["/\\x/v1/state", "/\\\\x/v1/state", "/v1\\shutdown", "/v1\\state"]) {
    for (const method of ["GET", "POST"]) {
      const r = await raw(port, method, target, { ...h, ...auth }, method === "POST" ? "{}" : undefined);
      assert.equal(r.status, 400, `${method} ${target}`);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: "the request target must be a path starting with a single /" }, target);
    }
  }
  // Node's own HTTP parser already refuses a target that starts with a backslash, before Tacet sees it.
  assert.equal((await raw(port, "GET", "\\v1/state", { ...h, ...auth })).status, 400);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...auth })).status, 200);
  // The loopback listener is unchanged: there the same target still reads "x" as a host and serves /v1/state.
  const local = new URL(gateway.url);
  assert.equal((await raw(Number(local.port), "GET", "//x/v1/state", { host: local.host, authorization: `Bearer ${localToken}` })).status, 200);
});

test("under a base path only that path is served", async () => {
  const second = await startHosted({ settings: { publicUrl: "http://tacet.test/tacet", basePath: "/tacet" } });
  try {
    const p2 = second.port;
    assert.equal((await raw(p2, "GET", "/tacet/v1/state", { ...h, ...auth })).status, 200);
    assert.equal((await raw(p2, "GET", "/v1/state", { ...h, ...auth })).status, 404);
    assert.equal((await raw(p2, "GET", "/tacetx/v1/state", { ...h, ...auth })).status, 404);
    for (const name of ["login-link", "shutdown"]) {
      assert.equal((await raw(p2, "POST", `/tacet/v1/${name}/`, { ...h, ...auth }, "{}")).status, 403);
      assert.equal((await raw(p2, "POST", `/tacet//v1/${name}`, { ...h, ...auth }, "{}")).status, 404, "a doubled slash after the base path is not /v1");
    }
    assert.equal((await raw(p2, "GET", "/tacet/healthz", { host: "x" })).status, 200);
    assert.equal((await raw(p2, "GET", "/healthz", { host: "x" })).status, 403, "health is only under the base path");
    assert.equal(JSON.parse((await raw(p2, "GET", "/tacet/v1/meta", h)).body).result.mode, "hosted");
    assert.notEqual((await raw(p2, "GET", "/tacet", h)).status, 404);
    assert.notEqual((await raw(p2, "GET", "/tacet/", h)).status, 404);
  } finally {
    await second.close();
  }
});

test("the GUI may be framed only by the sites named", async () => {
  const third = await startHosted({ settings: { frameAncestors: ["https://site.example"] } });
  try {
    assert.match(String((await raw(third.port, "GET", "/", h)).headers["content-security-policy"]), /frame-ancestors https:\/\/site\.example$/);
  } finally {
    await third.close();
  }
  assert.match(String((await raw(port, "GET", "/", h)).headers["content-security-policy"]), /frame-ancestors 'none'$/);
});

test("a taken public port fails the start and leaves nothing listening", async () => {
  await assert.rejects(startHosted({ settings: { port } }), /port \d+ is already in use/);

  // The same start without the fixture's clean-up: the gateway itself must have closed its loopback listener.
  const project = mkdtempSync(join(tmpdir(), "tacet-hosted-taken-"));
  const taken = new Gateway({
    auth: new LocalTokenAuth(),
    publicAuth: new LocalTokenAuth(),
    server: settingsFor({ port }),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: { start: async () => assert.fail("no agent is started") },
    profiles: [],
    projectRoot: project,
    availableProfiles: [],
  });
  try {
    await assert.rejects(taken.listen(), new RegExp(`^Error: port ${port} is already in use$`));
    assert.throws(() => taken.url, /not listening/);
  } finally {
    await taken.shutdown();
    rmSync(project, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("a gateway with server settings needs a public sign-in provider", () => {
  assert.throws(
    () =>
      new Gateway({
        auth: new LocalTokenAuth(),
        server: settingsFor(),
        storage: new MemoryStorage(),
        runner: new LocalProcessRunner(),
        adapter: { start: async () => assert.fail("no agent is started") },
        profiles: [],
        projectRoot: tmpdir(),
      }),
    /publicAuth/,
  );
});

test("malformed percent-encoding in static path returns 400", async () => {
  const r = await raw(port, "GET", "/%E0%A4%A", h);
  assert.equal(r.status, 400);
  assert.deepEqual(JSON.parse(r.body), { ok: false, error: "malformed URL path" });
});
