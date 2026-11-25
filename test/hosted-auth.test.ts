import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomBytes } from "node:crypto";
import { HostedAuth } from "../src/providers/hosted-auth.js";
import type { IssuerSettings } from "../src/server/settings.js";
import { fakeIssuer } from "./fixtures/hosted.js";

const PUBLIC_URL = "http://tacet.test";
const ok = { sub: "u1", aud: "app", name: "Uma", "cognito:groups": ["tacet"] };

let idp: Awaited<ReturnType<typeof fakeIssuer>>;
let auth: HostedAuth;
let clock = 0;   // milliseconds added to the real time by `now()`
const secret = new Uint8Array(randomBytes(32));

function make(issuer: Partial<IssuerSettings> = {}, options: { owners?: string[]; sessionSecret?: Uint8Array } = {}): HostedAuth {
  return new HostedAuth({
    issuers: [{ issuer: idp.issuer, audience: "app", require: [{ claim: "cognito:groups", contains: ["tacet"] }], ...issuer }],
    sessionSecret: options.sessionSecret ?? secret,
    publicUrl: PUBLIC_URL,
    now: () => Date.now() + clock,
    ...(options.owners ? { owners: options.owners } : {}),
  });
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function unsignedNoneToken(claims: Record<string, unknown>, iss = idp.issuer): string {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({ iss, iat: now, exp: now + 300, ...claims })}.`;
}

before(async () => {
  idp = await fakeIssuer();
  auth = make();
});
after(() => idp.close());

test("a good site token gives the user", async () => {
  const v = await auth.check(await idp.sign(ok));
  assert.equal(v.ok, true);
  assert.deepEqual(v.ok && v.principal, { userId: "u1", tenantId: idp.issuer, name: "Uma" });
  assert.equal(v.ok && v.source, "site");
  assert.deepEqual(await auth.authenticate({ token: await idp.sign(ok) }), { userId: "u1", tenantId: idp.issuer, name: "Uma" });
});

for (const [name, claims, opts] of [
  ["wrong audience", { ...ok, aud: "other" }, {}],
  ["expired", ok, { expiresIn: -120 }],
  ["wrong issuer", { ...ok, iss: "https://elsewhere.example" }, {}],
  ["a symmetric algorithm", ok, { alg: "HS256" }],
  ["no user claim", { ...ok, sub: undefined }, {}],
] as const) {
  test(`${name} is invalid`, async () => assert.deepEqual(await auth.check(await idp.sign(claims, opts)), { ok: false, reason: "invalid" }));
}

test("an issuer differing only by a trailing slash is invalid", async () => {
  assert.deepEqual(await auth.check(await idp.sign({ ...ok, iss: `${idp.issuer}/` })), { ok: false, reason: "invalid" });
});

test("a key the service does not publish is invalid", async () => {
  // Its own instance: the shared one keeps its one refetch for the rotation test.
  assert.deepEqual(await make().check(await idp.sign(ok, { kid: "nobody" })), { ok: false, reason: "invalid" });
});

test("an audience list containing the audience passes", async () => {
  assert.equal((await auth.check(await idp.sign({ ...ok, aud: ["other", "app"] }))).ok, true);
});

test("a token inside the clock allowance passes", async () => {
  assert.equal((await auth.check(await idp.sign(ok, { expiresIn: -30 }))).ok, true);
});

test("a user outside the required group is not allowed", async () => {
  assert.deepEqual(await auth.check(await idp.sign({ ...ok, "cognito:groups": ["other"] })), { ok: false, reason: "not_allowed" });
  assert.deepEqual(await auth.check(await idp.sign({ ...ok, "cognito:groups": "tacet" })), { ok: false, reason: "not_allowed" });
  assert.equal(await auth.authenticate({ token: await idp.sign({ ...ok, "cognito:groups": ["other"] }) }), null);
});

test("an equals rule needs a text claim in the list", async () => {
  const a = make({ require: [{ claim: "role", equals: ["dev", "lead"] }] });
  assert.equal((await a.check(await idp.sign({ ...ok, role: "lead" }))).ok, true);
  assert.deepEqual(await a.check(await idp.sign({ ...ok, role: "guest" })), { ok: false, reason: "not_allowed" });
  assert.deepEqual(await a.check(await idp.sign({ ...ok, role: ["dev"] })), { ok: false, reason: "not_allowed" });
  assert.deepEqual(await a.check(await idp.sign(ok)), { ok: false, reason: "not_allowed" });
});

test("every rule must pass", async () => {
  const a = make({ require: [{ claim: "cognito:groups", contains: ["tacet"] }, { claim: "role", equals: ["dev"] }] });
  assert.deepEqual(await a.check(await idp.sign(ok)), { ok: false, reason: "not_allowed" });
  assert.equal((await a.check(await idp.sign({ ...ok, role: "dev" }))).ok, true);
});

test("allowAnyUser skips the required claims", async () => {
  const a = make({ require: [{ claim: "cognito:groups", contains: ["tacet"] }], allowAnyUser: true });
  assert.equal((await a.check(await idp.sign({ ...ok, "cognito:groups": [] }))).ok, true);
});

test("user and name claims can be renamed", async () => {
  const a = make({ userClaim: "username", nameClaim: "nickname" });
  const v = await a.check(await idp.sign({ ...ok, username: "uma1", nickname: 7 }));
  assert.deepEqual(v.ok && v.principal, { userId: "uma1", tenantId: idp.issuer });
});

test("client_id can stand in for the audience", async () => {
  const a = make({ audienceClaim: "client_id" });
  assert.equal((await a.check(await idp.sign({ ...ok, aud: undefined, client_id: "app" }))).ok, true);
  assert.deepEqual(await a.check(await idp.sign({ ...ok, aud: "app", client_id: "other" })), { ok: false, reason: "invalid" });
});

test("an explicit key address is used without discovery", async () => {
  const a = make({ jwksUri: `${idp.issuer}/jwks` });
  assert.equal((await a.check(await idp.sign(ok))).ok, true);
});

test("a rotated key is picked up", async () => {
  await idp.rotate();
  assert.equal((await auth.check(await idp.sign(ok))).ok, true);
});

test("an owner list refuses everyone else, for both kinds of token", async () => {
  const a = make({}, { owners: ["u2"] });
  assert.deepEqual(await a.check(await idp.sign(ok)), { ok: false, reason: "not_allowed" });
  await assert.rejects(a.mint({ userId: "u1", tenantId: "t" }, 60));
  const forOwner = await a.mint({ userId: "u2", tenantId: "t" }, 60);
  assert.equal((await a.check(forOwner.token)).ok, true);
  // A Tacet token minted before the owner list was set is refused under it.
  const { token } = await auth.mint({ userId: "u1", tenantId: "t" }, 60);
  assert.deepEqual(await a.check(token), { ok: false, reason: "not_allowed" });
  assert.equal((await make({}, { owners: ["u1"] }).check(await idp.sign(ok))).ok, true);
});

test("a minted token round-trips and expires", async () => {
  const minted = await auth.mint({ userId: "u9", tenantId: "t", name: "Nine" }, 60);
  const v = await auth.check(minted.token);
  assert.deepEqual(v.ok && [v.principal, v.source], [{ userId: "u9", tenantId: "t", name: "Nine" }, "tacet"]);
  assert.ok(Math.abs(minted.expiresAt - (Date.now() + 60_000)) < 2000);
  assert.equal(v.ok && v.expiresAt, minted.expiresAt);
  clock = 200_000;
  try {
    assert.deepEqual(await auth.check(minted.token), { ok: false, reason: "invalid" });
  } finally {
    clock = 0;
  }
});

test("a Tacet token signed with another secret is invalid", async () => {
  const { token } = await make({}, { sessionSecret: new Uint8Array(randomBytes(32)) }).mint({ userId: "u1", tenantId: "t" }, 60);
  assert.deepEqual(await auth.check(token), { ok: false, reason: "invalid" });
});

test("junk is invalid, never an error", async () => {
  for (const junk of ["", "x", "a.b.c", "x".repeat(100_000), unsignedNoneToken(ok), unsignedNoneToken({ sub: "u1", aud: "tacet", tid: "t" }, PUBLIC_URL)]) {
    assert.deepEqual(await auth.check(junk), { ok: false, reason: "invalid" });
  }
  assert.deepEqual(await auth.check(undefined), { ok: false, reason: "invalid" });
  assert.equal(await auth.authenticate({}), null);
});

test("an unreachable sign-in service refuses quickly and recovers", async () => {
  const fresh = make();                       // no cached keys
  idp.setDown(true);
  const started = Date.now();
  try {
    assert.equal((await fresh.check(await idp.sign(ok))).ok, false);
    assert.ok(Date.now() - started < 6000);
  } finally {
    idp.setDown(false);
  }
  assert.equal((await fresh.check(await idp.sign(ok))).ok, true);
});
