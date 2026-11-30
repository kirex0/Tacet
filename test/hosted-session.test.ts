/** Passes and the session cookie: a site's server vouches for a user, a one-time address becomes a cookie. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import { after, before, test } from "node:test";
import type { Gateway } from "../src/gateway.js";
import { HostedAuth } from "../src/providers/hosted-auth.js";
import { BEARER_SECONDS, SESSION_SECONDS, sessionCookie } from "../src/server/session.js";
import type { ServerSettings } from "../src/server/settings.js";
import { raw, settingsFor, startHosted } from "./fixtures/hosted.js";

const h = { host: "tacet.test" };
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const server = { ...h, authorization: "Bearer server-key" };

async function start(overrides: Partial<ServerSettings> = {}) {
  const settings = settingsFor({ serverKeyHashes: [sha256("server-key")], sessionSecret: new Uint8Array(randomBytes(32)), ...overrides });
  const auth = new HostedAuth({ issuers: [], sessionSecret: settings.sessionSecret, publicUrl: settings.publicUrl, ...(settings.owners ? { owners: settings.owners } : {}) });
  const started = await startHosted({ settings, publicAuth: auth });
  return { ...started, settings };
}

let gateway: Gateway;
let port: number;
let close: () => Promise<void>;
let localToken: string;

before(async () => {
  ({ gateway, port, close, localToken } = await start());
});
after(async () => {
  await close();
});

const buy = async (userId = "u1") => JSON.parse((await raw(port, "POST", "/v1/passes", server, JSON.stringify({ userId, name: "Uma" }))).body).result as { token: string; expiresAt: number; url: string };
const passCode = async () => /([a-f0-9]{32})$/.exec((await buy()).url)![1]!;

test("a server key buys a pass for a user", async () => {
  const r = await raw(port, "POST", "/v1/passes", server, '{"userId":"u1","name":"Uma"}');
  const { token, url, expiresAt } = JSON.parse(r.body).result;
  assert.equal(r.status, 200);
  assert.match(url, /^http:\/\/tacet\.test\/auth\/[a-f0-9]{32}$/);
  assert.ok(Math.abs(expiresAt - (Date.now() + BEARER_SECONDS * 1000)) < 5000);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, authorization: `Bearer ${token}` })).status, 200);
  assert.equal(r.body.includes("server-key"), false);
});

test("a wrong server key, a browser, and a missing user are refused", async () => {
  assert.equal((await raw(port, "POST", "/v1/passes", { ...h, authorization: "Bearer nope" }, '{"userId":"u1"}')).status, 401);
  assert.equal((await raw(port, "POST", "/v1/passes", h, '{"userId":"u1"}')).status, 401);
  assert.equal((await raw(port, "POST", "/v1/passes", { ...h, authorization: `Bearer ${localToken}` }, '{"userId":"u1"}')).status, 401);
  assert.equal((await raw(port, "POST", "/v1/passes", { ...server, origin: "http://tacet.test" }, '{"userId":"u1"}')).status, 403);
  assert.equal((await raw(port, "POST", "/v1/passes", server, "{}")).status, 400);
  assert.equal((await raw(port, "POST", "/v1/passes", server, '{"userId":5}')).status, 400);
  assert.equal((await raw(port, "POST", "/v1/passes", server, '{"userId":"u1","name":5}')).status, 400);
  assert.equal((await raw(port, "POST", "/v1/passes", server, "not json")).status, 400);
});

test("the one-time address sets the cookie once", async () => {
  const code = await passCode();
  const first = await raw(port, "GET", `/auth/${code}`, h);
  assert.equal(first.status, 302);
  assert.equal(first.headers.location, "/");
  assert.equal(first.headers["cache-control"], "no-store");
  const cookie = String(first.headers["set-cookie"]);
  assert.match(cookie, /^tacet_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=28800$/);
  assert.equal(SESSION_SECONDS, 28800);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, cookie: cookie.split(";")[0]! })).status, 200);
  const again = await raw(port, "GET", `/auth/${code}`, h);
  assert.equal(again.status, 403);
  assert.equal(again.body, "This sign-in link has expired or was already used.");
  assert.equal(again.headers["set-cookie"], undefined);
});

test("two requests for one pass: exactly one wins", async () => {
  const code = await passCode();
  const both = await Promise.all([raw(port, "GET", `/auth/${code}`, h), raw(port, "GET", `/auth/${code}`, h)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [302, 403]);
});

test("a pass expires after 60 seconds", async (t) => {
  const code = gateway.issuePass({ userId: "u1", tenantId: "t" });
  const real = Date.now();
  t.mock.method(Date, "now", () => real + 61_000);
  assert.equal((await raw(port, "GET", `/auth/${code}`, h)).status, 403);
});

test("an unknown or malformed code is refused", async () => {
  assert.equal((await raw(port, "GET", `/auth/${"0".repeat(32)}`, h)).status, 403);
  // A malformed code is not the pass route at all: it gets the same static answer as the GUI's own page
  // (the app shell, or 503 while the GUI is not built), and no cookie.
  const short = await raw(port, "GET", "/auth/short", h);
  const shell = await raw(port, "GET", "/", h);
  assert.equal(short.status, shell.status);
  assert.ok(short.status === 200 || short.status === 503, `/auth/short gave ${short.status}`);
  assert.equal(short.body, shell.body);
  assert.equal(short.headers["set-cookie"], undefined);
});

test("a local sign-in code and a pass do not redeem each other", async () => {
  const local = /([a-f0-9]{32})$/.exec(gateway.loginLink())![1]!;
  assert.equal((await raw(port, "GET", `/auth/${local}`, h)).status, 403);
  assert.ok(gateway.redeemLoginCode(local), "the public listener did not consume the local code");

  const pass = await passCode();
  assert.equal(gateway.redeemLoginCode(pass), undefined);
  assert.equal((await raw(port, "GET", `/auth/${pass}`, h)).status, 302);
  assert.equal(gateway.redeemPass(local), undefined);
});

test("the cookie is Secure and scoped under an https base path", () => {
  const s = settingsFor({ publicUrl: "https://example.com/tacet", basePath: "/tacet", secure: true });
  assert.match(sessionCookie(s, "t", 60), /; Path=\/tacet; Max-Age=60; Secure$/);
  assert.equal(sessionCookie(settingsFor(), "t", 60), "tacet_session=t; HttpOnly; SameSite=Lax; Path=/; Max-Age=60");
});

test("ending the session clears the cookie", async () => {
  const { token } = await buy();
  const r = await raw(port, "POST", "/v1/session/end", { ...h, cookie: `tacet_session=${token}`, origin: "http://tacet.test" }, "{}");
  assert.equal(r.status, 200);
  assert.match(String(r.headers["set-cookie"]), /^tacet_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0$/);
  assert.equal((await raw(port, "POST", "/v1/session/end", { ...h, origin: "https://evil.test" }, "{}")).status, 403);
});

test("a pass for someone who is not an owner is refused", async () => {
  const other = await start({ owners: ["u2"] });
  try {
    assert.equal((await raw(other.port, "POST", "/v1/passes", server, '{"userId":"u1"}')).status, 403);
    assert.equal((await raw(other.port, "POST", "/v1/passes", server, '{"userId":"u2"}')).status, 200);
  } finally {
    await other.close();
  }
});

test("every spelling of a sign-in path reaches the same route or none", async () => {
  const code = await passCode();
  for (const path of ["/v1/passes/", "/v1//passes", "/v1/passes//"]) {
    const r = await raw(port, "POST", path, server, '{"userId":"u1"}');
    assert.equal(r.status, 200, path);
    assert.match(JSON.parse(r.body).result.url, /\/auth\/[a-f0-9]{32}$/);
  }
  for (const path of ["/v1/session/end/", "/v1//session//end"]) {
    assert.match(String((await raw(port, "POST", path, h, "{}")).headers["set-cookie"]), /Max-Age=0/, path);
  }
  // Spellings that name no route are never handled as one.
  for (const path of ["/v1/passes/x", "/v1/pass%65s", "/v1/session", "/v1/session/end/x"]) {
    const r = await raw(port, "POST", path, server, '{"userId":"u1"}');
    assert.ok(r.status === 401 || r.status === 404, `${path} gave ${r.status}`);
  }
  // A target starting "//" is refused before any route is read.
  assert.equal((await raw(port, "POST", "//v1/passes", server, '{"userId":"u1"}')).status, 400);
  assert.notEqual((await raw(port, "GET", "/v1/passes", server)).status, 200);
  const spelled = await raw(port, "GET", `/auth//${code}/`, h);
  assert.equal(spelled.status, 302);
  assert.equal((await raw(port, "GET", `/auth/${code}`, h)).status, 403);
});

test("a base path moves the routes, the redirect and the cookie", async () => {
  const based = await start({ publicUrl: "http://tacet.test/tacet" });
  try {
    const { url } = JSON.parse((await raw(based.port, "POST", "/tacet/v1/passes", server, '{"userId":"u1"}')).body).result;
    assert.match(url, /^http:\/\/tacet\.test\/tacet\/auth\/[a-f0-9]{32}$/);
    const r = await raw(based.port, "GET", new URL(url).pathname, h);
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, "/tacet/");
    assert.match(String(r.headers["set-cookie"]), /; Path=\/tacet; Max-Age=28800$/);
  } finally {
    await based.close();
  }
});

test("another provider does not get these routes", async () => {
  const plain = await startHosted({ settings: { serverKeyHashes: [sha256("server-key")] } });
  try {
    assert.equal((await raw(plain.port, "POST", "/v1/passes", server, '{"userId":"u1"}')).status, 401);
    const auth = await raw(plain.port, "GET", `/auth/${"a".repeat(32)}`, h);
    // The static fallback, not a sign-in: the app shell when the GUI is built, 503 when it is not.
    assert.ok(auth.status === 200 || auth.status === 503, `fell through to ${auth.status}`);
    assert.equal(auth.headers.location, undefined);
    assert.equal(auth.headers["set-cookie"], undefined);
  } finally {
    await plain.close();
  }
});

/** An event stream: what it has received so far, when the server ended it, and how to drop it. */
function stream(listenerPort: number, headers: Record<string, string>) {
  let data = "";
  let endedAt: number | undefined;
  let drop = () => {};
  const ended = new Promise<number>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: listenerPort, method: "GET", path: "/v1/events", headers }, (res) => {
      assert.equal(res.statusCode, 200);
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (data += chunk));
      res.on("end", () => resolve((endedAt = Date.now())));
    });
    req.on("error", reject);
    req.end();
    drop = () => req.destroy();
  });
  ended.catch(() => {});
  return { ended, drop: () => drop(), get data() { return data; }, get endedAt() { return endedAt; } };
}
const until = async (what: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!what() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(what());
};
const within = <T>(promise: Promise<T>, ms: number, what: string) =>
  Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out: ${what}`)), ms).unref())]);

test("an event stream on the public listener ends when its token expires; one on loopback does not", async () => {
  const { token, expiresAt } = await (gateway.publicAuth as HostedAuth).mint({ userId: "u1", tenantId: "t" }, 2);
  const hosted = stream(port, { ...h, authorization: `Bearer ${token}` });
  const local = stream(Number(new URL(gateway.url).port), { host: new URL(gateway.url).host, authorization: `Bearer ${localToken}` });
  try {
    await until(() => hosted.data.includes("event: ready") && local.data.includes("event: ready"));
    (gateway as any).emit({ type: "chat.message", from: "conductor", text: "before expiry" });
    await until(() => hosted.data.includes("before expiry"));

    const endedAt = await within(hosted.ended, 6000, "the server ending the stream after its token expired");
    assert.ok(endedAt >= expiresAt - 50, "the stream ended before its token expired");
    (gateway as any).emit({ type: "chat.message", from: "conductor", text: "after expiry" });
    await until(() => local.data.includes("after expiry"));
    assert.equal(hosted.data.includes("after expiry"), false);
    assert.equal(local.endedAt, undefined, "the loopback stream was closed");
  } finally {
    hosted.drop();
    local.drop();
  }
});

test("the page for a spent sign-in link may be framed only by the sites named", async () => {
  const spent = await raw(port, "GET", `/auth/${"0".repeat(32)}`, h);
  assert.equal(spent.status, 403);
  assert.equal(spent.headers["content-security-policy"], "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
  const framed = await start({ frameAncestors: ["https://portal.example"] });
  try {
    const r = await raw(framed.port, "GET", `/auth/${"0".repeat(32)}`, h);
    assert.match(String(r.headers["content-security-policy"]), /frame-ancestors https:\/\/portal\.example$/);
  } finally {
    await framed.close();
  }
});
