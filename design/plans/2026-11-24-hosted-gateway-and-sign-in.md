# Hosted Gateway and Sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a Tacet gateway run in an opt-in hosted mode that people reach over a network and sign in to through a website's own login, with owners, a secrets provider and company standards, while local mode stays exactly as it is.

**Architecture:** Hosted mode is switched on only by a server settings file outside the repository. It adds a second, public HTTP listener beside today's loopback one; the loopback listener keeps serving agents and same-machine `tacet` commands unchanged. The public listener runs a fixed request pipeline (health, host, base path, origin, credentials) in front of the existing `/v1` routes and authenticates with a new `HostedAuth` provider that accepts a sign-in service's tokens and Tacet's own.

**Tech Stack:** Node >= 22.13, TypeScript, `node:http`, `node:test` run through `tsx`, `jose` (already in the lockfile as a transitive dependency), one certified OpenID Connect client library for the redirect sign-in.

**Spec:** `design/2026-11-24-open-front-end-and-site-sign-in.md`. Read it with this plan.

**Scope:** This is plan 1 of 2 for the spec. It covers the server side: spec "Order of work" steps 1, 3, 4, 5, 8 and 9, the server half of step 2, and a hosted-mode guide. Plan 2 covers the GUI: the client module, serving under a base path, token mode, embedding and the API reference (steps 2, 6, 7 and the rest of 10). After this plan the GUI works in hosted mode only when `publicUrl` has no path and the user signs in by pass or redirect.

## Global Constraints

- Node 22.13 or later. Tests use `node:test`; run one file with `node --import tsx --test test/<name>.test.ts`.
- `npm test` names every test file explicitly in `package.json`. Add each new test file to that list in the task that creates it.
- Local mode must not change: `npm test` and `npm run typecheck` pass after every task with no existing test edited, except where a task says so.
- New runtime dependencies are limited to `jose` and one OpenID Connect client library. Both are imported with dynamic `import()` from hosted-only code, so local mode never loads them.
- Hosted mode comes only from the server settings file. Nothing in `.tacet/config.json` may enable it or loosen a check.
- Secrets never appear in the settings file, in logs, in events, in error messages or in API responses.
- No hand-written token signature checking and no hand-written redirect sign-in protocol.
- Tests must run on Windows and Linux: no POSIX-only calls, temporary folders through `mkdtempSync(join(tmpdir(), ...))`.
- Commit messages are one plain sentence in the repository's style, for example "Add server settings for hosted mode".
- The checkout has no `node_modules`. Run `npm ci` before the first task.

## Review Focus

1. **The sign-in service cannot be reached.** A request with a site token is refused with 401 within 5 seconds, the gateway keeps serving, and the next request succeeds once the service is back. Pinned in Task 3.
2. **Junk in the `Authorization` header.** Random text, three dot-separated junk parts, a token with `alg: none`, and a 100 KB value all get 401, never 500. Pinned in Task 3.
3. **Base path edges.** With base path `/tacet`: `/tacet` and `/tacet/` reach the GUI, `/tacetx/v1/state` is 404, and `publicUrl` written with a trailing slash behaves the same. Pinned in Tasks 1 and 2.
4. **The public port is taken.** `listen()` rejects with a message naming the port, no listener is left open, and no running-gateway record is written. Pinned in Tasks 2 and 9.
5. **The settings file is missing or broken.** The gateway refuses to start and names the file; it never falls back to local mode. Pinned in Tasks 1 and 9.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/server/settings.ts` (new) | Read and validate the server settings file; produce `ServerSettings` |
| `src/server/http.ts` | Add `startPublicServer`; `startToolServer` unchanged |
| `src/server/api.ts` | `createApi` gains an access mode; the public request pipeline; `route` receives the principal |
| `src/server/session.ts` (new) | Passes, the session cookie, session end |
| `src/server/login.ts` (new) | Redirect sign-in routes |
| `src/providers/auth.ts` | `Principal.name` |
| `src/providers/hosted-auth.ts` (new) | `HostedAuth`: site tokens, Tacet tokens, required claims, owners |
| `src/providers/secrets.ts` (new) | `SecretsProvider`, `EnvSecrets` |
| `src/mcp/registry.ts`, `src/mcp/upstream.ts` | Company source, allowed sources, `personalSecrets`, secrets through the provider |
| `src/rules/store.ts` | Fixed company rules |
| `src/core/types.ts` | `Actor`, three event types, `Rule.source`, `McpServerInfo` additions |
| `src/gateway.ts` | Hosted options, two listeners, `authenticate(token, via)`, passes, actors |
| `src/settings.ts`, `src/cli.ts`, `src/commands/background.ts` | `--server-config`, wiring, `publicUrl` in the running record |
| `test/fixtures/hosted.ts` (new) | Shared helpers: raw HTTP requests, a hosted gateway, a stand-in sign-in service |
| `HOSTED.md` (new), `README.md` | Hosted-mode guide; security notes for both modes |

---

### Task 1: Server settings

**Files:**
- Create: `src/server/settings.ts`
- Test: `test/server-settings.test.ts`
- Modify: `package.json` (test list)

**Interfaces:**
- Consumes: `validateMcpEntry` from `src/mcp/registry.ts`; `parseScope` from `src/rules/store.ts`.
- Produces:

```ts
export interface ClaimRule { claim: string; equals?: string[]; contains?: string[] }
export interface IssuerSettings {
  issuer: string; audience: string;
  audienceClaim?: "aud" | "client_id";   // default "aud"
  jwksUri?: string;                      // default: from the issuer's discovery document
  userClaim?: string;                    // default "sub"
  nameClaim?: string;                    // default "name"
  require?: ClaimRule[]; allowAnyUser?: boolean;
}
export interface StandardRule { text: string; scope: string; kind: "instruction" | "routing"; agent?: string; model?: string }
export type McpSources = "all" | "company-and-project" | "company-only";
export interface ServerSettings {
  publicUrl: string;   // no trailing slash
  origin: string;      // "https://example.com"
  host: string;        // as a browser sends Host: "example.com" or "example.com:8443"
  basePath: string;    // "" or "/tacet"
  secure: boolean;     // publicUrl is https
  bind: string;        // default "127.0.0.1"
  port?: number;
  hosts: string[];     // host plus additionalHosts, lower case
  allowedOrigins: string[]; frameAncestors: string[];
  signInUrl?: string; owners?: string[];
  issuers: IssuerSettings[]; serverKeyHashes: string[];
  login?: { issuer: IssuerSettings; clientId: string; clientSecret?: string; scopes: string[] };
  sessionSecret: Uint8Array;
  standardMcp: Record<string, unknown>; standardRules: StandardRule[]; mcpSources: McpSources;
}
export function loadServerSettings(file: string, env?: NodeJS.ProcessEnv): ServerSettings;
```

The file's own keys: `publicUrl`, `bind`, `port`, `additionalHosts`, `allowedOrigins`, `frameAncestors`, `signInUrl`, `owners`, `auth: { issuers, serverKeys, login: { issuer, clientId, clientSecretEnv, clientSecretFile, scopes } }`, `sessionSecretEnv`, `sessionSecretFile`, `standard: { mcp, rules }`, `policy: { mcpSources }`.

Validation rules, each a separate problem line:

- Unknown top-level key: rejected. This is what catches a secret written inline as `sessionSecret`.
- `publicUrl`: required, `http:` or `https:`, no query or fragment. A trailing slash is removed.
- Exactly one of `sessionSecretEnv` and `sessionSecretFile`; the value read must be at least 32 characters. `login.clientSecretEnv`/`clientSecretFile`: at most one.
- `allowedOrigins`, `frameAncestors`: each entry is scheme, host and optional port only.
- An issuer's `issuer` is `https:`, or `http:` only for `127.0.0.1` or `localhost`. Same rule for `jwksUri`.
- An issuer needs a non-empty `require`, or `allowAnyUser: true`. Each `ClaimRule` has exactly one of `equals` and `contains`, a non-empty list of strings.
- `auth.serverKeys`: each is 64 lower-case hex characters (a SHA-256).
- `login.issuer` must equal the `issuer` of one entry in `auth.issuers`. `scopes` defaults to `["openid", "profile", "email"]`.
- No issuers and no server keys: problem "nobody could sign in".
- `standard.mcp`: each entry checked with `validateMcpEntry`; its problem text is reported as is.
- `standard.rules`: `scope` defaults to `"all"` and goes through `parseScope`; `kind` defaults to `"instruction"`; `"lesson"` is rejected.
- `policy.mcpSources`: one of the three values, default `"all"`.

On any problem, throw `Error` whose message is `could not use server settings <file>:` followed by one line per problem. A missing or unparseable file is one problem.

- [ ] **Step 1: Write the failing tests** in `test/server-settings.test.ts`. A helper `write(obj)` writes a settings file to a temporary folder and returns its path; `good` is a minimal valid object with one issuer.

```ts
test("a minimal file resolves the public address", () => {
  const s = loadServerSettings(write({ ...good, publicUrl: "https://Example.com:8443/tacet/" }), env);
  assert.equal(s.publicUrl, "https://example.com:8443/tacet");
  assert.equal(s.origin, "https://example.com:8443");
  assert.equal(s.host, "example.com:8443");
  assert.equal(s.basePath, "/tacet");
  assert.equal(s.secure, true);
  assert.equal(s.bind, "127.0.0.1");
  assert.equal(s.mcpSources, "all");
});
test("a public address with no path has an empty base path", () => {
  assert.equal(loadServerSettings(write({ ...good, publicUrl: "http://127.0.0.1:4747" }), env).basePath, "");
});
test("a missing file is refused and named", () => {
  assert.throws(() => loadServerSettings(join(dir, "absent.json"), env), /could not use server settings .*absent\.json/);
});
test("a secret written in the file is refused", () => {
  assert.throws(() => loadServerSettings(write({ ...good, sessionSecret: "x".repeat(40) }), env), /sessionSecret/);
});
test("a short session secret is refused", () => {
  assert.throws(() => loadServerSettings(write(good), { TACET_SESSION_SECRET: "short" }), /at least 32/);
});
test("an issuer with no required claims is refused unless it allows any user", () => {
  const bare = { issuer: "https://id.example", audience: "app" };
  assert.throws(() => loadServerSettings(write({ ...good, auth: { issuers: [bare] } }), env), /require/);
  assert.doesNotThrow(() => loadServerSettings(write({ ...good, auth: { issuers: [{ ...bare, allowAnyUser: true }] } }), env));
});
test("every problem is reported at once", () => {
  assert.throws(
    () => loadServerSettings(write({ ...good, publicUrl: "ftp://x", policy: { mcpSources: "none" } }), env),
    (e: Error) => /publicUrl/.test(e.message) && /mcpSources/.test(e.message),
  );
});
test("standard rules get their defaults and reject lessons", () => {
  const s = loadServerSettings(write({ ...good, standard: { rules: [{ text: "Use the design system" }] } }), env);
  assert.deepEqual(s.standardRules, [{ text: "Use the design system", scope: "all", kind: "instruction" }]);
  assert.throws(() => loadServerSettings(write({ ...good, standard: { rules: [{ text: "x", kind: "lesson" }] } }), env), /lesson/);
});
test("a bad standard MCP entry is reported with the registry's own message", () => {
  assert.throws(() => loadServerSettings(write({ ...good, standard: { mcp: { db: {} } } }), env), /db: description is required/);
});
```

- [ ] **Step 2: Run** `node --import tsx --test test/server-settings.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `loadServerSettings`** in `src/server/settings.ts` with the interfaces and rules above.
- [ ] **Step 4: Run the test file.** Expected: PASS. Add it to the `test` script in `package.json`.
- [ ] **Step 5: Commit** `src/server/settings.ts`, the test and `package.json`: "Add server settings for hosted mode".

---

### Task 2: The public listener and its request pipeline

**Files:**
- Modify: `src/server/http.ts`, `src/server/api.ts`, `src/gateway.ts` (options at 115-174, `listen` at 492-530, `authenticate` at 540-542, `shutdown` at 1407)
- Create: `test/fixtures/hosted.ts`
- Test: `test/hosted-http.test.ts`

**Interfaces:**
- Consumes: `ServerSettings` (Task 1).
- Produces:

```ts
// src/server/http.ts
export function startPublicServer(routes: RouteHandler, options: { bind: string; port: number }): Promise<{ url: string; port: number; close(): Promise<void> }>;

// src/server/api.ts
export type ApiAccess = { kind: "local" } | { kind: "public"; settings: ServerSettings };
export function createApi(gateway: Gateway, staticDir: string, access?: ApiAccess): RouteHandler; // default { kind: "local" }
export const SESSION_COOKIE = "tacet_session";

// src/gateway.ts
interface GatewayOptions { server?: ServerSettings; publicAuth?: AuthProvider }  // constructor throws if server is set without publicAuth
authenticate(token: string | undefined, via?: "local" | "public"): Promise<Principal | null>;  // default "local"
get publicUrl(): string | undefined;
get publicAuth(): AuthProvider | undefined;

// test/fixtures/hosted.ts
export function raw(port: number, method: string, path: string, headers?: Record<string, string>, body?: string): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>;
export function settingsFor(overrides?: Partial<ServerSettings>): ServerSettings;  // publicUrl http://tacet.test, basePath "", port 0, 32-byte secret
export function startHosted(options: { settings?: Partial<ServerSettings>; publicAuth?: AuthProvider }): Promise<{ gateway: Gateway; port: number; localToken: string; close(): Promise<void> }>;
```

`raw` uses `node:http` `request` to `127.0.0.1:<port>` so tests can set `Host` and `Origin` freely. `startHosted` builds a `Gateway` with `MemoryStorage`, a stub adapter and a temporary git repository, as `test/files-api.test.ts:57-80` does. Its default `publicAuth` accepts the token `good` as `{ userId: "u1", tenantId: "t", name: "Uma" }`.

`startPublicServer` serves only `routes`: no `/internal` paths. A taken port rejects with `Error("port <n> is already in use")`; there is no fallback.

In hosted mode `listen()` starts the loopback listener exactly as now but on any free port, with `createApi(this, guiDir)`; then the public one on `settings.bind` and `settings.port ?? options.port ?? 4747` with `createApi(this, guiDir, { kind: "public", settings })`. `gateway.url` stays the loopback address. If the public listener fails to start, the loopback one is closed before the error is rethrown. `shutdown` closes both.

The public pipeline, in this order:

1. `GET <basePath>/healthz`: 200, `text/plain`, body `ok`. Before every other check.
2. `Host`, lower-cased, must be in `settings.hosts`: else 403 `unexpected Host header`.
3. The path must be `basePath` or start with `basePath + "/"`: else 404. The prefix is then removed.
4. `Origin`, if present, must equal `settings.origin` or be in `settings.allowedOrigins`: else 403 `cross-origin requests are not accepted`. For an allowed origin every response carries `access-control-allow-origin: <that origin>`, `vary: Origin` and `access-control-expose-headers: x-tacet-truncated`, and never `access-control-allow-credentials`. An `OPTIONS` request from one is answered 204 with `access-control-allow-methods: GET, POST, PUT, DELETE`, `access-control-allow-headers: authorization, content-type, last-event-id`, `access-control-max-age: 600`.
5. `GET /v1/meta`, no sign-in: `{ ok: true, result: { api: 1, mode: "hosted", signIn: { tokens: boolean, passes: boolean, login: boolean, signInUrl?: string }, frameAncestors: string[] } }`. In local mode the same route returns `{ api: 1, mode: "local" }` and needs no sign-in either.
6. `/v1/*` credentials: a bearer header if present, else the `tacet_session` cookie. A cookie is honoured only when `Origin` is absent or equals `settings.origin`, and for methods other than `GET` and `HEAD` only when `Origin` is present and equal: else 403.
7. `gateway.authenticate(token, "public")`; `null` gives 401 `not signed in`.
8. `POST /v1/login-link` and `POST /v1/shutdown`: 403 `only available on this machine`.
9. The existing `route`, now `route(gateway, req, res, url, principal)`.

The GUI's `content-security-policy` on the public listener ends `frame-ancestors 'none'` when `settings.frameAncestors` is empty, else `frame-ancestors` followed by the list.

- [ ] **Step 1: Write `test/fixtures/hosted.ts`** with the three helpers.
- [ ] **Step 2: Write the failing tests** in `test/hosted-http.test.ts`. `h` is `{ host: "tacet.test" }`; `auth` is `{ authorization: "Bearer good" }`.

```ts
test("health answers without a host or a sign-in", async () => {
  const r = await raw(port, "GET", "/healthz", { host: "10.0.0.7" });
  assert.equal(r.status, 200); assert.equal(r.body, "ok");
});
test("an unexpected Host is refused", async () => {
  assert.equal((await raw(port, "GET", "/v1/state", { host: "evil.test", ...auth })).status, 403);
});
test("a signed-in request reaches the API", async () => {
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...auth })).status, 200);
});
test("no credentials is 401 and the local token is not accepted here", async () => {
  assert.equal((await raw(port, "GET", "/v1/state", h)).status, 401);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, authorization: `Bearer ${localToken}` })).status, 401);
});
test("the internal endpoints are not on the public listener", async () => {
  assert.equal((await raw(port, "POST", "/internal/tool", { ...h, ...auth }, "{}")).status, 404);
});
test("machine-only routes are refused in public and served on loopback", async () => {
  assert.equal((await raw(port, "POST", "/v1/shutdown", { ...h, ...auth }, "{}")).status, 403);
  const local = new URL(gateway.url);
  assert.equal((await raw(Number(local.port), "POST", "/v1/login-link", { host: local.host, authorization: `Bearer ${localToken}` }, "{}")).status, 200);
});
test("an allowed origin gets headers naming it and no credentials header", async () => {
  const r = await raw(port, "GET", "/v1/state", { ...h, ...auth, origin: "https://app.example" });
  assert.equal(r.headers["access-control-allow-origin"], "https://app.example");
  assert.equal(r.headers["access-control-allow-credentials"], undefined);
  assert.equal((await raw(port, "OPTIONS", "/v1/state", { ...h, origin: "https://app.example" })).status, 204);
});
test("an origin that is not listed is refused", async () => {
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...auth, origin: "https://other.example" })).status, 403);
});
test("a cookie is not honoured for a write without the gateway's own Origin", async () => {
  const cookie = { cookie: "tacet_session=good" };
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...cookie })).status, 200);
  assert.equal((await raw(port, "POST", "/v1/chat/messages", { ...h, ...cookie }, '{"text":"hi"}')).status, 403);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, ...cookie, origin: "https://app.example" })).status, 403);
});
test("meta says how to sign in and needs no sign-in", async () => {
  const r = JSON.parse((await raw(port, "GET", "/v1/meta", h)).body);
  assert.equal(r.result.mode, "hosted"); assert.equal(r.result.api, 1);
});
test("under a base path only that path is served", async () => {
  // second gateway with settingsFor({ publicUrl: "http://tacet.test/tacet", basePath: "/tacet" })
  assert.equal((await raw(p2, "GET", "/tacet/v1/state", { ...h, ...auth })).status, 200);
  assert.equal((await raw(p2, "GET", "/v1/state", { ...h, ...auth })).status, 404);
  assert.equal((await raw(p2, "GET", "/tacetx/v1/state", { ...h, ...auth })).status, 404);
  assert.equal((await raw(p2, "GET", "/tacet/healthz", { host: "x" })).status, 200);
  assert.notEqual((await raw(p2, "GET", "/tacet", h)).status, 404);
  assert.notEqual((await raw(p2, "GET", "/tacet/", h)).status, 404);
});
test("the GUI may be framed only by the sites named", async () => {
  // gateway with frameAncestors ["https://site.example"]
  assert.match(String((await raw(p3, "GET", "/", h)).headers["content-security-policy"]), /frame-ancestors https:\/\/site\.example$/);
});
test("a taken public port fails the start and leaves nothing listening", async () => {
  await assert.rejects(startHosted({ settings: { port } }), /port \d+ is already in use/);
});
```

Also add to `test/m3.test.ts`, which already exercises the local API: a case that `GET /v1/meta` with no token returns `mode: "local"`.

- [ ] **Step 3: Run** the new file. Expected: FAIL.
- [ ] **Step 4: Implement** `startPublicServer`, the `ApiAccess` branch in `createApi`, and the gateway changes. The local branch of `createApi` keeps its current code path untouched apart from `/v1/meta`.
- [ ] **Step 5: Run** the new file, then `npm test` and `npm run typecheck`. Expected: PASS. Add the file to the test list.
- [ ] **Step 6: Commit**: "Add a public listener with its own checks for hosted mode".

---

### Task 3: Hosted sign-in provider

**Files:**
- Create: `src/providers/hosted-auth.ts`
- Modify: `src/providers/auth.ts` (add `name?: string` to `Principal`), `package.json` (add `jose` to `dependencies`), `test/fixtures/hosted.ts`
- Test: `test/hosted-auth.test.ts`

**Interfaces:**
- Consumes: `IssuerSettings`, `ClaimRule` (Task 1).
- Produces:

```ts
export type Verdict =
  | { ok: true; principal: Principal; expiresAt: number; source: "site" | "tacet" }
  | { ok: false; reason: "invalid" | "not_allowed" };
export class HostedAuth implements AuthProvider {
  constructor(options: { issuers: IssuerSettings[]; owners?: string[]; sessionSecret: Uint8Array; publicUrl: string; now?: () => number });
  check(token: string | undefined): Promise<Verdict>;
  authenticate(credentials: { token?: string }): Promise<Principal | null>;   // check().ok ? principal : null
  mint(principal: Principal, ttlSeconds: number): Promise<{ token: string; expiresAt: number }>;  // rejects for a non-owner
}

// test/fixtures/hosted.ts
export function fakeIssuer(): Promise<{
  issuer: string;                       // http://127.0.0.1:<port>
  sign(claims: Record<string, unknown>, options?: { expiresIn?: number; alg?: string; kid?: string }): Promise<string>;
  rotate(): Promise<void>;              // new key, old one withdrawn
  setDown(down: boolean): void;         // refuse every request while true
  authorize?: never;
  close(): Promise<void>;
}>;
```

`fakeIssuer` serves `/.well-known/openid-configuration` and `/jwks` with a key from `jose.generateKeyPair("RS256")`, and by default signs `iss`, `iat`, `exp`.

Rules:

- **Site tokens:** verified with `jose` (`createRemoteJWKSet`, `jwtVerify`). Keys come from `jwksUri`, or from `jwks_uri` in `<issuer>/.well-known/openid-configuration`. Key fetch timeout 5 seconds. Algorithms accepted: `RS256`, `RS384`, `RS512`, `ES256`, `ES384`, `PS256`, `EdDSA`. `iss` must equal `issuer` exactly. The claim named by `audienceClaim` must equal `audience` (for `aud`, a list containing it also passes). Clock allowance 60 seconds.
- **Tacet tokens:** `HS256` with `sessionSecret`, `iss` = `publicUrl`, `aud` = `"tacet"`, `sub` = user id, `name`, `tid` = tenant id.
- **Which verifier:** decide by the unverified `iss`: `publicUrl` means a Tacet token, a configured issuer means that issuer, anything else is `invalid`.
- **Principal:** `userId` from `userClaim`, `name` from `nameClaim` when it is a string, `tenantId` = the issuer for site tokens and `tid` for Tacet tokens.
- **Required claims:** every `ClaimRule` must pass. `equals`: the claim is a string in the list. `contains`: the claim is a list sharing at least one string with the list. Failure is `not_allowed`. Skipped only when `allowAnyUser` is true.
- **Owners:** when `owners` is set, a `userId` not in it is `not_allowed`, for both kinds of token.
- `check` never throws. Any error, including an unreachable service, is `invalid`.

- [ ] **Step 1: Add `fakeIssuer`** to the fixtures.
- [ ] **Step 2: Write the failing tests.** `auth` is built with one issuer: `audience: "app"`, `require: [{ claim: "cognito:groups", contains: ["tacet"] }]`. `ok` is `{ sub: "u1", aud: "app", name: "Uma", "cognito:groups": ["tacet"] }`.

```ts
test("a good site token gives the user", async () => {
  const v = await auth.check(await idp.sign(ok));
  assert.equal(v.ok, true);
  assert.deepEqual(v.ok && v.principal, { userId: "u1", tenantId: idp.issuer, name: "Uma" });
});
for (const [name, claims, opts] of [
  ["wrong audience", { ...ok, aud: "other" }, {}],
  ["expired", ok, { expiresIn: -120 }],
  ["wrong issuer", { ...ok, iss: "https://elsewhere.example" }, {}],
] as const) test(`${name} is invalid`, async () => assert.deepEqual(await auth.check(await idp.sign(claims, opts)), { ok: false, reason: "invalid" }));
test("a token inside the clock allowance passes", async () => {
  assert.equal((await auth.check(await idp.sign(ok, { expiresIn: -30 }))).ok, true);
});
test("a user outside the required group is not allowed", async () => {
  assert.deepEqual(await auth.check(await idp.sign({ ...ok, "cognito:groups": ["other"] })), { ok: false, reason: "not_allowed" });
});
test("client_id can stand in for the audience", async () => {
  const a = make({ audienceClaim: "client_id" });
  assert.equal((await a.check(await idp.sign({ ...ok, aud: undefined, client_id: "app" }))).ok, true);
});
test("a rotated key is picked up", async () => {
  await idp.rotate();
  assert.equal((await auth.check(await idp.sign(ok))).ok, true);
});
test("an owner list refuses everyone else, for both kinds of token", async () => {
  const a = make({}, { owners: ["u2"] });
  assert.deepEqual(await a.check(await idp.sign(ok)), { ok: false, reason: "not_allowed" });
  await assert.rejects(a.mint({ userId: "u1", tenantId: "t" }, 60));
});
test("a minted token round-trips and expires", async () => {
  const { token } = await auth.mint({ userId: "u9", tenantId: "t", name: "Nine" }, 60);
  const v = await auth.check(token);
  assert.deepEqual(v.ok && [v.principal, v.source], [{ userId: "u9", tenantId: "t", name: "Nine" }, "tacet"]);
  // with now() advanced 200 seconds: invalid
});
test("junk is invalid, never an error", async () => {
  for (const junk of ["", "x", "a.b.c", "x".repeat(100_000), unsignedNoneToken(ok)]) assert.deepEqual(await auth.check(junk), { ok: false, reason: "invalid" });
});
test("an unreachable sign-in service refuses quickly and recovers", async () => {
  const fresh = make();                       // no cached keys
  idp.setDown(true);
  const started = Date.now();
  assert.equal((await fresh.check(await idp.sign(ok))).ok, false);
  assert.ok(Date.now() - started < 6000);
  idp.setDown(false);
  assert.equal((await fresh.check(await idp.sign(ok))).ok, true);
});
```

- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement `HostedAuth`**, importing `jose` dynamically on first use.
- [ ] **Step 5: Run** the file, `npm test`, `npm run typecheck`. Expected: PASS. Add the file to the test list.
- [ ] **Step 6: Commit**: "Check a sign-in service's tokens and Tacet's own in hosted mode".

---

### Task 4: Passes and the session cookie

**Files:**
- Create: `src/server/session.ts`
- Modify: `src/gateway.ts` (`loginCodes` at 376 and the two methods at 545-558), `src/server/api.ts` (public branch calls the session routes after step 4 of the pipeline)
- Test: `test/hosted-session.test.ts`

**Interfaces:**
- Consumes: `HostedAuth.mint`, `HostedAuth.check` (Task 3); `SESSION_COOKIE`, the pipeline (Task 2).
- Produces:

```ts
// src/gateway.ts
issuePass(principal: Principal): string;                  // a 32-hex code, valid 60 seconds, usable once
redeemPass(code: string): Principal | undefined;
// src/server/session.ts
export const SESSION_SECONDS = 8 * 60 * 60;
export const BEARER_SECONDS = 60 * 60;
export function sessionCookie(settings: ServerSettings, token: string, maxAge: number): string;  // the Set-Cookie value
export function handleSession(gateway: Gateway, auth: HostedAuth, settings: ServerSettings, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
```

The public branch of `createApi` offers these routes only when `gateway.publicAuth` is a `HostedAuth`; with any other provider they fall through to 404. The tests here start the gateway with a real `HostedAuth` built from `settingsFor()` and `fakeIssuer()`.

`loginCodes` becomes `Map<string, { expires: number; principal?: Principal }>`. Local sign-in links keep their five minutes and carry no principal, so `redeemLoginCode` behaves as now.

Routes handled by `handleSession` (paths after the base path is removed):

- `POST /v1/passes`. The bearer value is hashed with SHA-256 and compared, in constant time, with each of `settings.serverKeyHashes`; no match is 401. `Origin` present is 403: this route is for servers. Body `{ userId: string, name?: string }`; a missing `userId` is 400. A user who is not an owner is 403. Answer: `{ ok: true, result: { token, expiresAt, url } }` where `token` is `mint(principal, BEARER_SECONDS)` and `url` is `<publicUrl>/auth/<code>`.
- `GET /auth/<32 hex>`. `redeemPass`; failure is 403 with the text "This sign-in link has expired or was already used." Success: 302 to `<basePath>/`, `cache-control: no-store`, and `Set-Cookie` from `sessionCookie` with a token minted for `SESSION_SECONDS`.
- `POST /v1/session/end`. 200, and `Set-Cookie` with `Max-Age=0`.

`sessionCookie` writes `tacet_session=<token>; HttpOnly; SameSite=Lax; Path=<basePath or "/">; Max-Age=<n>`, plus `; Secure` when `settings.secure`.

- [ ] **Step 1: Write the failing tests.** The gateway is started with `serverKeyHashes: [sha256("server-key")]`.

```ts
test("a server key buys a pass for a user", async () => {
  const r = await raw(port, "POST", "/v1/passes", { ...h, authorization: "Bearer server-key" }, '{"userId":"u1","name":"Uma"}');
  const { token, url } = JSON.parse(r.body).result;
  assert.equal(r.status, 200);
  assert.match(url, /^http:\/\/tacet\.test\/auth\/[a-f0-9]{32}$/);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, authorization: `Bearer ${token}` })).status, 200);
});
test("a wrong server key, a browser, and a missing user are refused", async () => {
  assert.equal((await raw(port, "POST", "/v1/passes", { ...h, authorization: "Bearer nope" }, '{"userId":"u1"}')).status, 401);
  assert.equal((await raw(port, "POST", "/v1/passes", { ...h, authorization: "Bearer server-key", origin: "http://tacet.test" }, '{"userId":"u1"}')).status, 403);
  assert.equal((await raw(port, "POST", "/v1/passes", { ...h, authorization: "Bearer server-key" }, "{}")).status, 400);
});
test("the one-time address sets the cookie once", async () => {
  const code = passCode();
  const first = await raw(port, "GET", `/auth/${code}`, h);
  assert.equal(first.status, 302);
  const cookie = String(first.headers["set-cookie"]);
  assert.match(cookie, /^tacet_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=28800$/);
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, cookie: cookie.split(";")[0]! })).status, 200);
  assert.equal((await raw(port, "GET", `/auth/${code}`, h)).status, 403);
});
test("two requests for one pass: exactly one wins", async () => {
  const code = passCode();
  const both = await Promise.all([raw(port, "GET", `/auth/${code}`, h), raw(port, "GET", `/auth/${code}`, h)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [302, 403]);
});
test("the cookie is Secure and scoped under an https base path", () => {
  const s = settingsFor({ publicUrl: "https://example.com/tacet", basePath: "/tacet", secure: true });
  assert.match(sessionCookie(s, "t", 60), /; Path=\/tacet; Max-Age=60; Secure$/);
});
test("ending the session clears the cookie", async () => {
  const r = await raw(port, "POST", "/v1/session/end", { ...h, cookie: `tacet_session=${token}`, origin: "http://tacet.test" }, "{}");
  assert.match(String(r.headers["set-cookie"]), /Max-Age=0/);
});
test("a pass for someone who is not an owner is refused", async () => {
  // gateway with owners ["u2"]
  assert.equal((await raw(p2, "POST", "/v1/passes", { ...h, authorization: "Bearer server-key" }, '{"userId":"u1"}')).status, 403);
});
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** `issuePass`, `redeemPass`, `sessionCookie`, `handleSession`, and the call from `createApi`.
- [ ] **Step 4: Run** the file, `npm test`, `npm run typecheck`. Expected: PASS. Add the file to the test list.
- [ ] **Step 5: Commit**: "Let a site's server vouch for a user with a one-time pass".

---

### Task 5: Redirect sign-in

**Files:**
- Create: `src/server/login.ts`
- Modify: `src/server/api.ts` (public branch), `package.json` (the OpenID Connect client library), `test/fixtures/hosted.ts`
- Test: `test/hosted-login.test.ts`

**Interfaces:**
- Consumes: `HostedAuth.check`, `HostedAuth.mint` (Task 3); `sessionCookie`, `SESSION_SECONDS` (Task 4); `settings.login` (Task 1).
- Produces:

```ts
export function handleLogin(auth: HostedAuth, settings: ServerSettings, req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<boolean>;
// test fixture: fakeIssuer() additionally serves an authorize endpoint that redirects straight back
// with ?code=<code>&state=<state>, and a token endpoint that returns an id_token carrying the nonce.
// idp.nextUser(claims) sets the claims of the next id_token; idp.tamper("state" | "nonce") breaks the next round trip.
```

Library: use `openid-client` (certified, same author as `jose`) for discovery, the authorisation address, PKCE, and the code exchange. Confirm its current API from the README of the installed version. The stand-in service is plain `http` on loopback, so the library's switch that allows non-HTTPS issuers must be on only when the issuer's host is `127.0.0.1` or `localhost`.

Routes (after the base path is removed), both only when `settings.login` exists, else they fall through to 404:

- `GET /auth/login`. 302 to the sign-in service with `response_type=code`, the configured scopes, `redirect_uri=<publicUrl>/auth/callback`, a state, a nonce and a PKCE challenge. The state, nonce and verifier go into a cookie `tacet_login`, itself a Tacet-signed token (`HS256`, `sessionSecret`, 10 minutes): `HttpOnly; SameSite=Lax; Path=<basePath>/auth; Max-Age=600`, plus `Secure` when `settings.secure`.
- `GET /auth/callback`. Reads and verifies `tacet_login`, exchanges the code, then passes the returned `id_token` to `auth.check`. `ok`: set the session cookie with a token minted for `SESSION_SECONDS`, clear `tacet_login`, 302 to `<basePath>/`. `not_allowed`: 403 "You are signed in, but you are not allowed to use this Tacet." Anything else: 403 "Sign-in did not complete. Try again."
- Both answers carry `content-security-policy: frame-ancestors 'none'` and `cache-control: no-store`.

`/v1/meta` reports `login: true` and, when `settings.signInUrl` is unset, `signInUrl: "<publicUrl>/auth/login"`.

- [ ] **Step 1: Extend `fakeIssuer`** with the authorize and token endpoints.
- [ ] **Step 2: Write the failing tests.** `follow(res)` requests the `location` of a 302 and returns the next response, carrying cookies forward in a small jar.

```ts
test("the round trip ends signed in", async () => {
  idp.nextUser({ sub: "u1", name: "Uma", "cognito:groups": ["tacet"] });
  const start = await raw(port, "GET", "/auth/login", h);
  assert.equal(start.status, 302);
  assert.match(String(start.headers["set-cookie"]), /^tacet_login=.*; HttpOnly; SameSite=Lax; Path=\/auth; Max-Age=600$/);
  const back = await follow(start);            // the stand-in redirects to /auth/callback
  const done = await raw(port, "GET", back.path, { ...h, cookie: jar() });
  assert.equal(done.status, 302); assert.equal(done.headers.location, "/");
  assert.equal((await raw(port, "GET", "/v1/state", { ...h, cookie: jar() })).status, 200);
});
test("a callback with a state that does not match is refused", async () => { idp.tamper("state"); /* ... */ assert.equal(done.status, 403); });
test("a token with the wrong nonce is refused", async () => { idp.tamper("nonce"); /* ... */ assert.equal(done.status, 403); });
test("a callback with no login cookie is refused", async () => {
  assert.equal((await raw(port, "GET", "/auth/callback?code=x&state=y", h)).status, 403);
});
test("a user who fails the required claims is told so", async () => {
  idp.nextUser({ sub: "u3", "cognito:groups": ["other"] });
  /* ... */ assert.equal(done.status, 403); assert.match(done.body, /not allowed/);
});
test("the sign-in pages refuse to be framed", async () => {
  assert.match(String((await raw(port, "GET", "/auth/login", h)).headers["content-security-policy"]), /frame-ancestors 'none'/);
});
test("without login settings the routes do not exist", async () => {
  assert.equal((await raw(plainPort, "GET", "/auth/login", h)).status, 404);
});
```

- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement `handleLogin`** and call it from the public branch of `createApi`.
- [ ] **Step 5: Run** the file, `npm test`, `npm run typecheck`. Expected: PASS. Add the file to the test list.
- [ ] **Step 6: Commit**: "Send signed-out users to the sign-in service and back".

---

### Task 6: Secrets through a provider

**Files:**
- Create: `src/providers/secrets.ts`
- Modify: `src/mcp/upstream.ts` (`McpHubOptions` at 455-467, `begin` at 582-598), `src/gateway.ts` (options; `McpHub` construction at 476-483; the three `adapter.start` calls at 1634, 1666, 2748), `src/core/types.ts` (`AgentProfile`)
- Test: `test/secrets.test.ts`

**Interfaces:**
- Produces:

```ts
// src/providers/secrets.ts
export interface SecretsProvider {
  /** Called once before the gateway listens. */
  load?(): Promise<void>;
  /** One secret by name, or undefined. Synchronous: values are in memory after load. */
  get(name: string): string | undefined;
}
export class EnvSecrets implements SecretsProvider { constructor(env?: NodeJS.ProcessEnv); get(name: string): string | undefined }

// src/gateway.ts
interface GatewayOptions { secrets?: SecretsProvider }   // default new EnvSecrets()
// src/mcp/upstream.ts
interface McpHubOptions { secrets?: SecretsProvider }    // replaces `env`
// src/core/types.ts
interface AgentProfile { /** Names of secrets passed to the agent as environment variables. */ secrets?: string[] }
```

`McpHub.begin` builds the map it gives `expandLaunch` by asking the provider for each name in `envReferences(config)`; `expandLaunch` and `missingEnv` keep their signatures. Before each `adapter.start`, the gateway gives the adapter a copy of the profile whose `env` is `{ ...profile.env, ...<each name in profile.secrets that the provider has> }`. `listen()` awaits `secrets.load?.()` before `this.mcp.load()`.

- [ ] **Step 1: Write the failing tests.**

```ts
test("the environment provider reads the environment it was given", () => {
  assert.equal(new EnvSecrets({ A: "1" }).get("A"), "1");
  assert.equal(new EnvSecrets({}).get("A"), undefined);
});
test("an MCP entry is filled from the provider, not from process.env", async () => {
  // gateway with secrets { get: (n) => (n === "DB_URL" ? "postgres://x" : undefined) } and a user MCP entry
  // using the mock MCP server fixture with env { URL: "${env:DB_URL}" }; DB_URL is not in process.env
  assert.equal(statusOf("db"), "ready");
});
test("a value the provider does not have reads as not set", async () => {
  assert.deepEqual(infoOf("jira"), { status: "unavailable", reason: "JIRA_TOKEN is not set" });
});
test("an agent profile is started with the secrets it names", async () => {
  // profile { name: "alpha", secrets: ["AGENT_KEY", "ABSENT"], env: { KEEP: "1" } }
  assert.deepEqual(sessions.at(-1)!.options.profile.env, { KEEP: "1", AGENT_KEY: "k" });
});
test("load is awaited before servers are read", async () => { /* a provider whose get() throws until load() resolved */ });
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Update the existing callers that pass `env` to `McpHub` in tests to pass `secrets: new EnvSecrets(env)`; this is the one permitted edit to existing tests.
- [ ] **Step 4: Run** the file, `npm test`, `npm run typecheck`. Expected: PASS. Add the file to the test list.
- [ ] **Step 5: Commit**: "Read MCP and agent secrets through a provider".

---

### Task 7: Who did what

**Files:**
- Modify: `src/core/types.ts` (event union at 360-390), `src/gateway.ts` (the methods listed below), `src/server/api.ts` (`route` passes the actor), `src/server/session.ts`, `src/server/login.ts`
- Test: `test/actor.test.ts`

**Interfaces:**
- Consumes: `route(..., principal)` (Task 2); pass and login routes (Tasks 4, 5).
- Produces:

```ts
export interface Actor { userId: string; name?: string }
// `actor?: Actor` is added to these existing events:
//   chat.message, chat.cleared, card.resolved, question.answered, rule.changed, models.changed, schedule.changed, schedule.run
// New events:
//   { type: "worker.message"; workerId: string; text: string; actor?: Actor }
//   { type: "worker.stop_requested"; workerId: string; now: boolean; actor?: Actor }
//   { type: "session.started"; method: "pass" | "login"; actor: Actor }
// Gateway methods gain a last optional parameter `actor?: Actor`:
//   chat, clearConversation, interruptConductor, answerCard, addRule, removeRule, setModels,
//   removeSchedule, setSchedulePaused, runScheduleNow, sendToWorker (after `from`)
// stopWorker(workerId, options: { now?: boolean; actor?: Actor })
noteSignIn(actor: Actor, method: "pass" | "login"): void;
```

Rules:

- `question.answered` keeps `by: "human" | "conductor"` untouched. `actor` is set only when `by` is `"human"`.
- `worker.message` is emitted by `sendToWorker` only when `from` is `"human"`. `worker.stop_requested` is emitted by `stopWorker` only when `options.actor` is given, which the API always does.
- `route` builds the actor from the principal: `{ userId, name }`, leaving `name` out when absent. On the loopback listener that is `{ userId: "local" }`.
- `session.started` is emitted when a pass is issued (`method: "pass"`, the user the pass is for) and when the redirect sign-in completes (`method: "login"`). A site token used directly has no sign-in moment and emits nothing.
- Events caused by the conductor, a worker or a timer carry no `actor`.

- [ ] **Step 1: Write the failing tests.** `events()` reads the whole log through `gateway.subscribe`.

```ts
test("a chat message through the API names its sender", async () => {
  await raw(port, "POST", "/v1/chat/messages", { ...h, ...auth, "content-type": "application/json" }, '{"text":"hello"}');
  assert.deepEqual((await events()).find((e) => e.type === "chat.message")?.actor, { userId: "u1", name: "Uma" });
});
test("the conductor's own messages name nobody", async () => { /* a chat.message with from "conductor" has no actor */ });
test("a message to a worker and a stop request are recorded", async () => {
  await api("POST", `/v1/workers/${id}/messages`, { text: "go on" });
  await api("POST", `/v1/workers/${id}/stop`, { now: true });
  const log = await events();
  const said = log.find((e) => e.type === "worker.message")!;
  assert.deepEqual([said.workerId, said.text, said.actor], [id, "go on", { userId: "u1", name: "Uma" }]);
  const stop = log.find((e) => e.type === "worker.stop_requested")!;
  assert.deepEqual([stop.workerId, stop.now, stop.actor?.userId], [id, true, "u1"]);
});
test("rule, model and schedule changes name who made them", async () => { /* one API call each; each event's actor.userId is "u1" */ });
test("answering a card names the person and keeps the old by field", async () => {
  const answered = (await events()).find((e) => e.type === "question.answered")!;
  assert.equal(answered.by, "human"); assert.equal(answered.actor?.userId, "u1");
});
test("issuing a pass records a sign-in for that user", async () => {
  const started = (await events()).find((e) => e.type === "session.started")!;
  assert.deepEqual([started.method, started.actor], ["pass", { userId: "u7" }]);
});
test("the local listener records the local user", async () => { /* chat through gateway.url with the local token: actor is { userId: "local" } */ });
test("both front ends ignore event types they do not know", () => {
  // gui: reduce(initial, { type: "event", event: { type: "worker.message", ... } }) returns a state deepEqual to initial apart from seq bookkeeping
  // tui: the same event through the terminal UI's event handler does not throw
});
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** If either front end does throw or misrender on an unknown type, fix its default branch in this task.
- [ ] **Step 4: Run** the file, `npm test`, `npm run typecheck`. Expected: PASS. Add the file to the test list.
- [ ] **Step 5: Commit**: "Record who made each change that comes through the API".

---

### Task 8: Company standards

**Files:**
- Modify: `src/mcp/registry.ts` (`McpServerConfig`, `FIELDS`, `McpSource`, `McpDeclaration`, `loadMcpDeclarations` at 131-158), `src/mcp/upstream.ts` (`load` at 492-501, `list` at 525-542, `statusOf`), `src/rules/store.ts`, `src/core/types.ts` (`Rule`, `McpServerInfo`), `src/gateway.ts` (options, construction at 468 and 476, `removeRule`)
- Test: `test/company-standards.test.ts`

**Interfaces:**
- Consumes: `ServerSettings.standardMcp`, `standardRules`, `mcpSources` (Task 1); `SecretsProvider` (Task 6).
- Produces:

```ts
// src/mcp/registry.ts
export type McpSource = "company" | "project" | "user";
interface McpServerConfig { /** Names from this entry's ${env:...} references that must come from the person, never a shared value. */ personalSecrets?: string[] }
interface McpDeclaration { /** Set when the entry may not run, whatever its own validity. */ blocked?: "overridden" | "not_allowed" }
export function loadMcpDeclarations(project: unknown, userFile: string, company?: { entries: Record<string, unknown>; sources: McpSources }): McpDeclarations;
// src/core/types.ts
interface McpServerInfo { source: McpSource; personalSecrets?: string[] }
interface Rule { /** Set on rules the deployer fixed. */ source?: "company" }
// src/rules/store.ts
class RuleStore { constructor(file: string, fixed?: Array<Omit<Rule, "id" | "createdAt" | "source">>) }
// src/gateway.ts
interface GatewayOptions { standardMcp?: Record<string, unknown>; mcpSources?: McpSources; standardRules?: StandardRule[] }
```

MCP rules:

- `personalSecrets` is validated as a list of strings, each of which must appear in the entry's `envReferences`. It is not part of `approvalHash`.
- Company entries are read last and are always approved. Because a name can now be declared in several places, `loadMcpDeclarations` returns every declaration, not one per name: a project or user entry whose name a company entry has is kept with `blocked: "overridden"`.
- `sources: "company-and-project"` marks every user entry `blocked: "not_allowed"`; `"company-only"` marks every project and user entry so.
- A blocked declaration is listed with status `unavailable` and one of these reasons, never started, and never raises an approval card:
  - `overridden`: `the company's server of the same name is used instead`
  - `not_allowed`: `this deployment only runs MCP servers the company set up`
- `McpHub.slots` stays keyed by name and holds the declaration that runs; blocked declarations are kept beside it for `list()`. `list()` returns the running or runnable declaration first, then the blocked ones, and includes `personalSecrets` when set.

Rule rules:

- Fixed rules get ids `company-1`, `company-2`, ... in file order, `createdAt` of the gateway's start, and `source: "company"`.
- `list()` returns fixed rules first, then the file's. `matching()` covers both. Only the file's rules are ever written to the file.
- `remove()` of a fixed rule throws `Error("this rule is set by the company and cannot be removed here")`. The API reports it as 403.

- [ ] **Step 1: Write the failing tests.**

```ts
test("a company server starts with no approval card", async () => {
  // standardMcp { db: mockServer }, project mcp { other: mockServer } not approved
  assert.equal(infoOf("db").status, "ready"); assert.equal(infoOf("db").source, "company");
  assert.deepEqual(openCards().map((c) => c.title), ['Allow the MCP server "other" from this project?']);
});
test("a project or personal entry cannot take a company server's name", () => {
  const { declarations } = loadMcpDeclarations({ db: entry }, userFileWith({ db: entry }), { entries: { db: entry }, sources: "all" });
  assert.deepEqual(declarations.map((d) => [d.source, d.blocked]), [["company", undefined], ["project", "overridden"], ["user", "overridden"]]);
});
for (const [sources, blocked] of [["all", []], ["company-and-project", ["user"]], ["company-only", ["project", "user"]]] as const)
  test(`sources "${sources}" blocks ${blocked.join(" and ") || "nothing"}`, () => {
    const { declarations } = loadMcpDeclarations({ p: entry }, userFileWith({ u: entry }), { entries: { c: entry }, sources });
    assert.deepEqual(declarations.filter((d) => d.blocked === "not_allowed").map((d) => d.source), blocked);
  });
test("a blocked server is listed with its reason and raises no card", async () => {
  // company-only, project mcp { p: mockServer }
  assert.deepEqual(infoOf("p"), { status: "unavailable", reason: "this deployment only runs MCP servers the company set up" });
  assert.deepEqual(openCards(), []);
});
test("personal secrets must be ones the entry reads, and are listed", () => {
  assert.match(problemOf({ ...entry, env: { T: "${env:JIRA_TOKEN}" }, personalSecrets: ["OTHER"] }), /personalSecrets/);
  assert.deepEqual(infoOf("jira").personalSecrets, ["JIRA_TOKEN"]);
});
test("marking a secret personal does not ask for approval again", () => {
  assert.equal(approvalHash({ ...entry, personalSecrets: ["JIRA_TOKEN"] }), approvalHash(entry));
});
test("a company server with a shared key and one with a personal key sit side by side", async () => {
  // secrets provider has DB_KEY but not JIRA_TOKEN
  assert.equal(infoOf("db").status, "ready");
  assert.deepEqual([infoOf("jira").status, infoOf("jira").reason], ["unavailable", "JIRA_TOKEN is not set"]);
});
test("company rules reach workers and cannot be removed", async () => {
  // standardRules [{ text: "Use the design system", scope: "all", kind: "instruction" }]
  assert.equal(gateway.listRules()[0]?.source, "company");
  assert.match(sessions.at(-1)!.promptText, /Use the design system/);
  const r = await raw(port, "DELETE", "/v1/rules/company-1", { ...h, ...auth });
  assert.equal(r.status, 403);
  assert.equal(JSON.parse(readFileSync(rulesFile, "utf8")).rules.some((x: Rule) => x.source === "company"), false);
});
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Check every reader of `McpSource` and of `loadMcpDeclarations`' result (`tacet mcp list`, `tacet doctor`, the GUI's MCP listing) still type-checks and shows the new source and reasons.
- [ ] **Step 4: Run** the file, the existing `test/mcp-registry.test.ts`, then `npm test` and `npm run typecheck`. Expected: PASS. Add the file to the test list.
- [ ] **Step 5: Commit**: "Let a deployment fix its MCP servers and rules for everyone".

---

### Task 9: Hosted mode from the command line

**Files:**
- Modify: `src/settings.ts` (`Flags`, `parseFlags` at 95-118, `createGateway` at 151 on), `src/cli.ts` (`serve` at 156-172, `open`, the terminal UI branch, `register` at 47-50), `src/commands/background.ts` (`Running`)
- Test: `test/hosted-cli.test.ts`

**Interfaces:**
- Consumes: `loadServerSettings` (Task 1), `HostedAuth` (Task 3), `EnvSecrets` (Task 6), the gateway options of Tasks 2, 6 and 8.
- Produces:

```ts
interface Flags { serverConfig?: string }                 // --server-config <file>
export function serverConfigPath(flags: Flags, env?: NodeJS.ProcessEnv): string | undefined;  // the flag, else TACET_SERVER_CONFIG
export function createGateway(flags: Flags, options?: { hosted?: boolean }): { gateway: Gateway; settings: Resolved; token: string; server?: ServerSettings };
interface Running { publicUrl?: string }
```

Behaviour:

- `tacet serve` and `tacet start` call `createGateway(flags, { hosted: true })`. When `serverConfigPath` gives a file, it is loaded and the gateway gets `server`, `publicAuth: new HostedAuth(...)`, `standardMcp`, `mcpSources`, `standardRules`. A settings error is printed as is and the command exits 1 before anything listens.
- `tacet start` passes `--server-config` on to the background process it spawns.
- The terminal UI calls `createGateway(flags)` and so stays local. If `serverConfigPath` gives a file it prints once: `tacet: server settings are ignored by the terminal UI; use "tacet serve" for hosted mode.`
- In hosted mode `tacet serve` prints `Tacet gateway listening on <publicUrl> (hosted)` and does not print a one-time sign-in link. The running record gets `publicUrl`; `tacet open` prints it instead of opening a local sign-in link.
- `tacet status`, `tacet stop` and the "already running" guard work as now, because they use the loopback address and the local token in the record.

- [ ] **Step 1: Write the failing tests.** They drive `createGateway` and `findRunning` in-process, as `test/background.test.ts` does.

```ts
test("the flag wins over the variable, and neither means local", () => {
  assert.equal(serverConfigPath({ serverConfig: "a.json" }, { TACET_SERVER_CONFIG: "b.json" }), "a.json");
  assert.equal(serverConfigPath({}, { TACET_SERVER_CONFIG: "b.json" }), "b.json");
  assert.equal(serverConfigPath({}, {}), undefined);
});
test("--server-config is parsed", () => {
  assert.deepEqual(parseFlags(["serve", "--server-config", "x.json"]), { flags: { serverConfig: "x.json" }, rest: ["serve"] });
});
test("a hosted gateway is found and stopped by the same-machine commands", async () => {
  const { gateway, token, server } = createGateway({ cwd: repo, serverConfig: file }, { hosted: true });
  await gateway.listen();
  const withdraw = announce(repo, { pid: process.pid, url: gateway.url, publicUrl: server!.publicUrl, token, startedAt: new Date().toISOString(), background: false });
  const running = await findRunning(repo);
  assert.equal(running?.publicUrl, "http://tacet.test");
  assert.equal(new URL(running!.url).hostname, "127.0.0.1");
  withdraw(); await gateway.shutdown();
});
test("broken server settings stop the start and leave no record", async () => {
  assert.throws(() => createGateway({ cwd: repo, serverConfig: join(repo, "absent.json") }, { hosted: true }), /could not use server settings/);
  assert.equal(existsSync(stateFile(repo)), false);
});
test("the terminal UI's gateway stays local even when settings are named", () => {
  const { server, gateway } = createGateway({ cwd: repo, serverConfig: file, memory: true });
  assert.equal(server, undefined); assert.equal(gateway.publicUrl, undefined);
});
test("a taken public port leaves no record", async () => { /* listen() rejects; stateFile(repo) does not exist */ });
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file, `npm test`, `npm run typecheck`. Expected: PASS. Add the file to the test list.
- [ ] **Step 5: Try it by hand.** Write a settings file with `publicUrl: "http://127.0.0.1:4747"`, one server key and `sessionSecretEnv`, run `npx tsx src/cli.ts serve --server-config <file>`, request a pass with `curl`, open the returned address in a browser and confirm the GUI loads signed in. Then `npx tsx src/cli.ts status` and `stop` from a second terminal.
- [ ] **Step 6: Commit**: "Start hosted mode from tacet serve with a server settings file".

---

### Task 10: Hosted-mode guide and security notes

**Files:**
- Create: `HOSTED.md`
- Modify: `README.md` (the "Security notes" section near the end; one line under the command table for `--server-config`), `CHANGELOG.md`, `package.json` (`files`)
- Test: the README example test already in the suite must still pass.

**Content `HOSTED.md` must carry:**

- What hosted mode is, that it is off unless a settings file is named, and that the terminal UI is always local.
- The full settings reference from Task 1, one row per key, with defaults.
- One worked settings file for each sign-in method: a Cognito user pool as issuer with `require: [{ "claim": "cognito:groups", "contains": ["tacet"] }]`; a site server using passes, with the `curl` call that requests one and how to produce a server key hash; the redirect sign-in.
- Testing against AWS Emulator's Cognito: the issuer is the emulator's own address plus the pool id, and the gateway needs `NODE_EXTRA_CA_CERTS` set to the emulator's `ca.pem`. State that this follows the emulator's issue tracker at v1.0.589 and has not been run.
- Owners; company standards with one shared-key server and one personal-key server; the three `mcpSources` values.
- The security notes, copied in substance from the spec's anti-goals: anyone allowed on a gateway can run commands on its machine with its logins and tokens; a shared gateway is for a team that trusts its members; people with their own credentials get a gateway each; sessions cannot be ended early; put it behind HTTPS.
- What is not here yet: the GUI under a base path, embedding, the front door.

- [ ] **Step 1: Write `HOSTED.md`.**
- [ ] **Step 2: Update `README.md`:** the security notes describe both modes in four to six bullets and link to `HOSTED.md`. Keep every existing example block unchanged so the README example test passes.
- [ ] **Step 3: Add `HOSTED.md` to `files` in `package.json` and an entry to `CHANGELOG.md`.**
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**: "Document hosted mode and its security notes".

---

### Task 11: Check token verification against AWS Emulator's Cognito (optional, Linux)

This task confirms an assumption the spec could not: that AWS Emulator's Cognito issues tokens `HostedAuth` accepts. It needs the emulator running as in `reports/AWS mock setup guide.md`. Skip it where no emulator is available; nothing else depends on it.

**Files:**
- Create: `test/cloud/cognito-emulator.test.ts`
- Modify: `package.json` (`devDependencies`: `@aws-sdk/client-cognito-identity-provider`; script `"test:cloud": "node --import tsx --test test/cloud/*.test.ts"`). Do not add the file to `npm test`.

**Interfaces:**
- Consumes: `HostedAuth` (Task 3).

The test is skipped unless `TACET_AWS_EMULATOR` is `1`. It reads the endpoint from `AWS_ENDPOINT_URL`, and Node must have been started with `NODE_EXTRA_CA_CERTS` pointing at the emulator's `ca.pem`.

- [ ] **Step 1: Write the test.**

```ts
const skip = process.env.TACET_AWS_EMULATOR === "1" ? false : "set TACET_AWS_EMULATOR=1";
test("a token from the emulator's Cognito is accepted", { skip }, async () => {
  // With the SDK client: CreateUserPool, CreateUserPoolClient (ALLOW_ADMIN_USER_PASSWORD_AUTH), CreateGroup "tacet",
  // AdminCreateUser, AdminSetUserPassword (Permanent: true), AdminAddUserToGroup, AdminInitiateAuth (ADMIN_USER_PASSWORD_AUTH).
  const idToken = auth.AuthenticationResult!.IdToken!;
  const issuer = `${process.env.AWS_ENDPOINT_URL}/${poolId}`;
  const hosted = new HostedAuth({
    issuers: [{ issuer, audience: clientId, require: [{ claim: "cognito:groups", contains: ["tacet"] }] }],
    sessionSecret: randomBytes(32), publicUrl: "http://tacet.test",
  });
  const verdict = await hosted.check(idToken);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.ok && verdict.source, "site");
});
test("a user outside the group is not allowed", { skip }, async () => {
  // a second user, not added to the group
  assert.deepEqual(await hosted.check(otherIdToken), { ok: false, reason: "not_allowed" });
});
```

- [ ] **Step 2: Run** `TACET_AWS_EMULATOR=1 npm run test:cloud` in a shell set up for the emulator. Expected: PASS.
- [ ] **Step 3: If it fails,** do not change `HostedAuth` to suit the emulator. Record what differed (the issuer value, the key address, a claim) in the "Testing against AWS Emulator's Cognito" part of `HOSTED.md`, and adjust only the test's settings if the difference is a setting.
- [ ] **Step 4: Commit**: "Add an optional check of sign-in against the AWS mock".
