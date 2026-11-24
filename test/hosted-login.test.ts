/** Redirect sign-in: a signed-out user is sent to the sign-in service and comes back signed in. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request, type IncomingHttpHeaders } from "node:http";
import { after, before, test } from "node:test";
import { SignJWT } from "jose";
import { HostedAuth } from "../src/providers/hosted-auth.js";
import type { IssuerSettings, ServerSettings } from "../src/server/settings.js";
import { fakeIssuer, raw, settingsFor, startHosted } from "./fixtures/hosted.js";

const h = { host: "tacet.test" };
const CLIENT_ID = "tacet-client";
type Answer = { status: number; headers: IncomingHttpHeaders; body: string };

let idp: Awaited<ReturnType<typeof fakeIssuer>>;
const closers: Array<() => Promise<void>> = [];

function issuerFor(overrides: Partial<IssuerSettings> = {}): IssuerSettings {
  return { issuer: idp.issuer, audience: CLIENT_ID, require: [{ claim: "cognito:groups", contains: ["tacet"] }], ...overrides };
}

async function start(overrides: Partial<ServerSettings> = {}, withLogin = true) {
  const issuer = issuerFor();
  const settings = settingsFor({
    issuers: [issuer],
    ...(withLogin ? { login: { issuer, clientId: CLIENT_ID, scopes: ["openid", "email"] } } : {}),
    ...overrides,
  });
  const auth = new HostedAuth({ issuers: settings.issuers, sessionSecret: settings.sessionSecret, publicUrl: settings.publicUrl, ...(settings.owners ? { owners: settings.owners } : {}) });
  const started = await startHosted({ settings, publicAuth: auth });
  closers.push(started.close);
  return { ...started, settings };
}

let port: number;
let plainPort: number;
let settings: ServerSettings;

before(async () => {
  idp = await fakeIssuer();
  ({ port, settings } = await start());
  ({ port: plainPort } = await start({}, false));
});
after(async () => {
  for (const close of closers) await close();
  await idp.close();
});

/** Cookies set by Tacet's answers, carried forward; a cookie with Max-Age=0 is dropped. */
const cookies = new Map<string, string>();
function keep(answer: Answer): void {
  const set = answer.headers["set-cookie"] ?? [];
  for (const line of set) {
    const [pair] = line.split(";");
    const [name, ...rest] = pair!.split("=");
    if (/; Max-Age=0(;|$)/.test(line)) cookies.delete(name!);
    else cookies.set(name!, rest.join("="));
  }
}
const jar = () => [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");

/** Requests any absolute address, as a browser following a redirect would. */
function get(address: string): Promise<Answer> {
  const url = new URL(address);
  return new Promise((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, method: "GET", path: url.pathname + url.search }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

/** Follows a 302 to the sign-in service; the answer's `path` is where the service sends the browser back to on Tacet. */
async function follow(res: Answer): Promise<Answer & { path: string; location: URL }> {
  keep(res);
  assert.equal(res.status, 302);
  const next = await get(res.headers.location!);
  assert.equal(next.status, 302);
  const location = new URL(next.headers.location!);
  return { ...next, path: location.pathname + location.search, location };
}

/** One whole round trip from `/auth/login`: the callback's answer. */
async function roundTrip(on = port, loginPath = "/auth/login"): Promise<Answer> {
  cookies.clear();
  const start = await raw(on, "GET", loginPath, h);
  const back = await follow(start);
  const done = await raw(on, "GET", back.path, { ...h, cookie: jar() });
  keep(done);
  return done;
}

test("the round trip ends signed in", async () => {
  cookies.clear();
  idp.nextUser({ sub: "u1", name: "Uma", "cognito:groups": ["tacet"] });
  const start = await raw(port, "GET", "/auth/login", h);
  assert.equal(start.status, 302);
  assert.match(String(start.headers["set-cookie"]), /^tacet_login=.*; HttpOnly; SameSite=Lax; Path=\/auth; Max-Age=600$/);
  const back = await follow(start);            // the stand-in redirects to /auth/callback
  assert.equal(back.location.origin, "http://tacet.test");
  assert.equal(back.location.pathname, "/auth/callback");
  const done = await raw(port, "GET", back.path, { ...h, cookie: jar() });
  assert.equal(done.status, 302); assert.equal(done.headers.location, "/");
  assert.equal(done.headers["cache-control"], "no-store");
  const set = done.headers["set-cookie"]!;
  assert.ok(set.some((line) => /^tacet_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=28800$/.test(line)));
  assert.ok(set.some((line) => /^tacet_login=; HttpOnly; SameSite=Lax; Path=\/auth; Max-Age=0$/.test(line)));
  keep(done);
  assert.equal(cookies.has("tacet_login"), false);
  const state = await raw(port, "GET", "/v1/state", { ...h, cookie: jar() });
  assert.equal(state.status, 200);
});

test("the address sent to the sign-in service asks for a code with PKCE, a state, a nonce and the scopes", async () => {
  const start = await raw(port, "GET", "/auth/login", h);
  const to = new URL(start.headers.location!);
  assert.equal(to.origin + to.pathname, `${idp.issuer}/authorize`);
  const q = to.searchParams;
  assert.equal(q.get("response_type"), "code");
  assert.equal(q.get("client_id"), CLIENT_ID);
  assert.equal(q.get("scope"), "openid email");
  assert.equal(q.get("redirect_uri"), "http://tacet.test/auth/callback");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.match(q.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
  assert.ok((q.get("state") ?? "").length >= 16);
  assert.ok((q.get("nonce") ?? "").length >= 16);
  // The login cookie is signed, not a readable copy of the state.
  assert.equal(String(start.headers["set-cookie"]).includes(q.get("state")!), false);
  // Every login starts a new round trip.
  const again = new URL((await raw(port, "GET", "/auth/login", h)).headers.location!).searchParams;
  assert.notEqual(again.get("state"), q.get("state"));
  assert.notEqual(again.get("nonce"), q.get("nonce"));
  assert.notEqual(again.get("code_challenge"), q.get("code_challenge"));
});

test("a callback with a state that does not match is refused", async () => {
  idp.nextUser({ sub: "u1", "cognito:groups": ["tacet"] });
  idp.tamper("state");
  const done = await roundTrip();
  assert.equal(done.status, 403);
  assert.equal(done.body, "Sign-in did not complete. Try again.");
  assert.equal(cookies.has("tacet_session"), false);
});

test("a token with the wrong nonce is refused", async () => {
  idp.nextUser({ sub: "u1", "cognito:groups": ["tacet"] });
  idp.tamper("nonce");
  const done = await roundTrip();
  assert.equal(done.status, 403);
  assert.equal(done.body, "Sign-in did not complete. Try again.");
  assert.equal(cookies.has("tacet_session"), false);
});

test("a callback with no login cookie is refused", async () => {
  const done = await raw(port, "GET", "/auth/callback?code=x&state=y", h);
  assert.equal(done.status, 403);
  assert.equal(done.body, "Sign-in did not complete. Try again.");
  assert.equal(done.headers["cache-control"], "no-store");
});

test("a login cookie from another round trip, or one not signed by Tacet, is refused", async () => {
  idp.nextUser({ sub: "u1", "cognito:groups": ["tacet"] });
  cookies.clear();
  const first = await raw(port, "GET", "/auth/login", h);
  const firstCookie = String(first.headers["set-cookie"]).split(";")[0]!;
  const back = await follow(await raw(port, "GET", "/auth/login", h));
  assert.equal((await raw(port, "GET", back.path, { ...h, cookie: firstCookie })).status, 403);

  const forged = await new SignJWT({ state: "s", nonce: "n", verifier: "v".repeat(43) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(settings.publicUrl)
    .setAudience("tacet-login")
    .setExpirationTime("10m")
    .sign(new Uint8Array(randomBytes(32)));
  assert.equal((await raw(port, "GET", "/auth/callback?code=x&state=s", { ...h, cookie: `tacet_login=${forged}` })).status, 403);
  assert.equal((await raw(port, "GET", "/auth/callback?code=x&state=s", { ...h, cookie: "tacet_login=%E0%A4%A" })).status, 403);
});

test("the login cookie is not a session, and a session is not a login cookie", async () => {
  const start = await raw(port, "GET", "/auth/login", h);
  const login = String(start.headers["set-cookie"]).split(";")[0]!.slice("tacet_login=".length);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, cookie: `tacet_session=${login}` })).status, 401);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, authorization: `Bearer ${login}` })).status, 401);

  idp.nextUser({ sub: "u1", "cognito:groups": ["tacet"] });
  await roundTrip();
  const session = cookies.get("tacet_session")!;
  const state = new URL(start.headers.location!).searchParams.get("state")!;
  assert.equal((await raw(port, "GET", `/auth/callback?code=x&state=${state}`, { ...h, cookie: `tacet_login=${session}` })).status, 403);
});

test("a code is good for one callback only", async () => {
  idp.nextUser({ sub: "u1", "cognito:groups": ["tacet"] });
  cookies.clear();
  const start = await raw(port, "GET", "/auth/login", h);
  const back = await follow(start);
  const loginCookie = jar();
  assert.equal((await raw(port, "GET", back.path, { ...h, cookie: loginCookie })).status, 302);
  assert.equal((await raw(port, "GET", back.path, { ...h, cookie: loginCookie })).status, 403);
});

test("a user who fails the required claims is told so", async () => {
  idp.nextUser({ sub: "u3", "cognito:groups": ["other"] });
  const done = await roundTrip();
  assert.equal(done.status, 403);
  assert.match(done.body, /not allowed/);
  assert.equal(done.body, "You are signed in, but you are not allowed to use this Tacet.");
  assert.equal(cookies.has("tacet_session"), false);
});

test("the sign-in service's error answer is refused with the plain text", async () => {
  cookies.clear();
  const start = await raw(port, "GET", "/auth/login", h);
  keep(start);
  const state = new URL(start.headers.location!).searchParams.get("state")!;
  const done = await raw(port, "GET", `/auth/callback?error=access_denied&error_description=secret-ish&state=${state}`, { ...h, cookie: jar() });
  assert.equal(done.status, 403);
  assert.equal(done.body, "Sign-in did not complete. Try again.");
});

test("the sign-in pages refuse to be framed", async () => {
  const login = await raw(port, "GET", "/auth/login", h);
  assert.match(String(login.headers["content-security-policy"]), /frame-ancestors 'none'/);
  assert.equal(login.headers["cache-control"], "no-store");
  const callback = await raw(port, "GET", "/auth/callback?code=x&state=y", h);
  assert.match(String(callback.headers["content-security-policy"]), /frame-ancestors 'none'/);
  idp.nextUser({ sub: "u1", "cognito:groups": ["tacet"] });
  const done = await roundTrip();
  assert.equal(done.status, 302);
  assert.match(String(done.headers["content-security-policy"]), /frame-ancestors 'none'/);
});

test("without login settings the routes do not exist", async () => {
  assert.equal((await raw(plainPort, "GET", "/auth/login", h)).status, 404);
  assert.equal((await raw(plainPort, "GET", "/auth/callback?code=x&state=y", h)).status, 404);
  assert.equal((await raw(plainPort, "GET", "/auth//login/", h)).status, 404);
});

test("only GET reaches the sign-in routes", async () => {
  assert.equal((await raw(port, "POST", "/auth/login", { ...h, origin: "http://tacet.test" })).status, 404);
  assert.equal((await raw(port, "POST", "/auth/callback", { ...h, origin: "http://tacet.test" })).status, 404);
});

test("trailing and doubled slashes reach the same routes", async () => {
  for (const spelling of ["/auth/login/", "/auth//login", "/auth/login//"]) {
    const start = await raw(port, "GET", spelling, h);
    assert.equal(start.status, 302, spelling);
    assert.equal(new URL(start.headers.location!).searchParams.get("redirect_uri"), "http://tacet.test/auth/callback", spelling);
  }
  for (const spelling of ["/auth/callback/", "/auth//callback", "/auth//callback//"]) {
    idp.nextUser({ sub: "u1", "cognito:groups": ["tacet"] });
    cookies.clear();
    const back = await follow(await raw(port, "GET", "/auth/login", h));
    const done = await raw(port, "GET", spelling + back.location.search, { ...h, cookie: jar() });
    assert.equal(done.status, 302, spelling);
    assert.equal(done.headers.location, "/", spelling);
  }
  assert.equal((await raw(port, "GET", "/auth/callback/x", h)).status !== 302, true);
  // A target starting "//" is refused before any route is read: it is not a sign-in route.
  assert.equal((await raw(port, "GET", "//auth/login", h)).status, 400);
});

test("a pass's one-time address is still the pass route", async () => {
  const r = await raw(port, "GET", `/auth/${"a".repeat(32)}`, h);
  assert.equal(r.status, 403);
  assert.equal(r.body, "This sign-in link has expired or was already used.");
});

test("/v1/meta reports the redirect sign-in and its address", async () => {
  const meta = JSON.parse((await raw(port, "GET", "/v1/meta", h)).body).result;
  assert.equal(meta.signIn.login, true);
  assert.equal(meta.signIn.signInUrl, "http://tacet.test/auth/login");
  const plain = JSON.parse((await raw(plainPort, "GET", "/v1/meta", h)).body).result;
  assert.equal(plain.signIn.login, false);
  assert.equal("signInUrl" in plain.signIn, false);
});

test("a base path and https shape the cookie, the return address and the redirect address", async () => {
  const { port: basePort } = await start({ publicUrl: "https://tacet.test/team", signInUrl: "https://example.test/sign-in" });
  idp.nextUser({ sub: "u1", "cognito:groups": ["tacet"] });
  cookies.clear();
  const login = await raw(basePort, "GET", "/team/auth/login", h);
  assert.equal(login.status, 302);
  assert.match(String(login.headers["set-cookie"]), /^tacet_login=[^;]+; HttpOnly; SameSite=Lax; Path=\/team\/auth; Max-Age=600; Secure$/);
  assert.equal(new URL(login.headers.location!).searchParams.get("redirect_uri"), "https://tacet.test/team/auth/callback");
  const back = await follow(login);
  assert.equal(back.location.href.startsWith("https://tacet.test/team/auth/callback?"), true);
  const done = await raw(basePort, "GET", back.path, { ...h, cookie: jar() });
  assert.equal(done.status, 302);
  assert.equal(done.headers.location, "/team/");
  assert.ok(done.headers["set-cookie"]!.some((line) => /^tacet_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/team; Max-Age=28800; Secure$/.test(line)));
  assert.equal((await raw(basePort, "GET", "/auth/login", h)).status !== 302, true);
  const meta = JSON.parse((await raw(basePort, "GET", "/team/v1/meta", h)).body).result;
  assert.equal(meta.signIn.signInUrl, "https://example.test/sign-in");
});

test("a sign-in service over plain http is used only on this machine", async () => {
  const remote: IssuerSettings = { issuer: "http://sign-in.example.invalid", audience: CLIENT_ID, allowAnyUser: true };
  const { port: remotePort } = await start({ issuers: [remote], login: { issuer: remote, clientId: CLIENT_ID, scopes: ["openid"] } });
  // Every request the sign-in library makes goes through fetch: none may be sent to the plain-http service.
  const real = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const address = input instanceof Request ? input.url : String(input);
    if (new URL(address).hostname === "sign-in.example.invalid") sent.push(address);
    return real(input, init);
  }) as typeof fetch;
  let r: Answer;
  try {
    r = await raw(remotePort, "GET", "/auth/login", h);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(sent, [], "a request was sent to a sign-in service over plain http that is not on this machine");
  assert.equal(r.status, 503);
  assert.equal(r.body, "Sign-in did not complete. Try again.");
  assert.equal(r.headers["set-cookie"], undefined);
});

test("a valid token that is refused gets 403, junk and no token get 401", async () => {
  const bearer = (token: string) => raw(port, "GET", "/v1/state", { ...h, authorization: `Bearer ${token}` });
  const good = await bearer(await idp.sign({ sub: "u1", aud: CLIENT_ID, "cognito:groups": ["tacet"] }));
  assert.equal(good.status, 200);
  const outside = await bearer(await idp.sign({ sub: "u1", aud: CLIENT_ID, "cognito:groups": ["other"] }));
  assert.equal(outside.status, 403);
  assert.deepEqual(JSON.parse(outside.body), { ok: false, error: "not allowed to use this Tacet" });
  for (const junk of [await bearer("junk"), await bearer(await idp.sign({ sub: "u1", aud: "someone-else", "cognito:groups": ["tacet"] })), await raw(port, "GET", "/v1/state", h)]) {
    assert.equal(junk.status, 401);
    assert.deepEqual(JSON.parse(junk.body), { ok: false, error: "not signed in" });
  }
});

test("a valid token for someone who is not an owner gets 403", async () => {
  const { port: owned } = await start({ owners: ["ann"] });
  const token = await idp.sign({ sub: "u1", aud: CLIENT_ID, "cognito:groups": ["tacet"] });
  const r = await raw(owned, "GET", "/v1/state", { ...h, authorization: `Bearer ${token}` });
  assert.equal(r.status, 403);
  assert.deepEqual(JSON.parse(r.body), { ok: false, error: "not allowed to use this Tacet" });
  const ann = await idp.sign({ sub: "ann", aud: CLIENT_ID, "cognito:groups": ["tacet"] });
  assert.equal((await raw(owned, "GET", "/v1/state", { ...h, authorization: `Bearer ${ann}` })).status, 200);
});

test("a stream opened with a site token just past its expiry, inside the clock allowance, is not closed at once", async () => {
  const token = await idp.sign({ sub: "u1", aud: CLIENT_ID, "cognito:groups": ["tacet"], exp: Math.floor(Date.now() / 1000) - 10 });
  let data = "";
  let ended = false;
  const req = request({ host: "127.0.0.1", port, method: "GET", path: "/v1/events", headers: { ...h, authorization: `Bearer ${token}` } }, (res) => {
    assert.equal(res.statusCode, 200);
    res.setEncoding("utf8");
    res.on("data", (chunk: string) => (data += chunk));
    res.on("end", () => (ended = true));
  });
  req.on("error", () => {});
  req.end();
  try {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.match(data, /event: ready/);
    assert.equal(ended, false);
  } finally {
    req.destroy();
  }
});
