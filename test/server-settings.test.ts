/** The server settings file for hosted mode: what it accepts and how it complains. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadServerSettings } from "../src/server/settings.js";

const dir = mkdtempSync(join(tmpdir(), "tacet-server-settings-"));
after(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
const write = (obj: unknown): string => {
  const file = join(dir, `settings-${count++}.json`);
  writeFileSync(file, JSON.stringify(obj));
  return file;
};

const env = { TACET_SESSION_SECRET: "s".repeat(40) };
const good = {
  publicUrl: "https://tacet.example.com",
  sessionSecretEnv: "TACET_SESSION_SECRET",
  auth: { issuers: [{ issuer: "https://id.example", audience: "app", require: [{ claim: "hd", equals: ["example.com"] }] }] },
};

test("a minimal file resolves the public address", () => {
  const s = loadServerSettings(write({ ...good, publicUrl: "https://Example.com:8443/tacet/" }), env);
  assert.equal(s.publicUrl, "https://example.com:8443/tacet");
  assert.equal(s.origin, "https://example.com:8443");
  assert.equal(s.host, "example.com:8443");
  assert.equal(s.basePath, "/tacet");
  assert.equal(s.secure, true);
  assert.equal(s.bind, "127.0.0.1");
  assert.equal(s.mcpSources, "all");
  assert.deepEqual(s.hosts, ["example.com:8443"]);
  assert.equal(s.sessionSecret.length, 40);
});

test("a public address with no path has an empty base path", () => {
  assert.equal(loadServerSettings(write({ ...good, publicUrl: "http://127.0.0.1:4747" }), env).basePath, "");
});

test("a missing file is refused and named", () => {
  assert.throws(() => loadServerSettings(join(dir, "absent.json"), env), /could not use server settings .*absent\.json/);
});

test("a file that is not JSON is refused", () => {
  const file = join(dir, "broken.json");
  writeFileSync(file, "{ nope");
  assert.throws(() => loadServerSettings(file, env), /could not use server settings .*broken\.json:\n.*JSON/);
});

test("a secret written in the file is refused", () => {
  assert.throws(() => loadServerSettings(write({ ...good, sessionSecret: "x".repeat(40) }), env), /sessionSecret/);
});

test("a short session secret is refused without repeating it", () => {
  assert.throws(
    () => loadServerSettings(write(good), { TACET_SESSION_SECRET: "short" }),
    (e: Error) => /at least 32/.test(e.message) && !e.message.includes("short\n") && !/: short/.test(e.message),
  );
});

test("exactly one source for the session secret", () => {
  assert.throws(() => loadServerSettings(write({ ...good, sessionSecretEnv: undefined }), env), /sessionSecretEnv or sessionSecretFile/);
  assert.throws(() => loadServerSettings(write({ ...good, sessionSecretFile: "x" }), env), /only one of sessionSecretEnv and sessionSecretFile/);
});

test("the session secret can come from a file", () => {
  writeFileSync(join(dir, "secret.txt"), `${"k".repeat(40)}\n`);
  const s = loadServerSettings(write({ ...good, sessionSecretEnv: undefined, sessionSecretFile: join(dir, "secret.txt") }), {});
  assert.equal(Buffer.from(s.sessionSecret).toString(), "k".repeat(40));
});

test("the public address must be http or https with no query or fragment", () => {
  for (const publicUrl of ["ftp://x", "https://x.example/?a=1", "https://x.example/#top", "nonsense", undefined]) {
    assert.throws(() => loadServerSettings(write({ ...good, publicUrl }), env), /publicUrl/);
  }
});

test("an issuer with no required claims is refused unless it allows any user", () => {
  const bare = { issuer: "https://id.example", audience: "app" };
  assert.throws(() => loadServerSettings(write({ ...good, auth: { issuers: [bare] } }), env), /require/);
  assert.doesNotThrow(() => loadServerSettings(write({ ...good, auth: { issuers: [{ ...bare, allowAnyUser: true }] } }), env));
});

test("a claim rule has exactly one of equals and contains", () => {
  const issuer = (rule: unknown) => ({ ...good, auth: { issuers: [{ issuer: "https://id.example", audience: "app", require: [rule] }] } });
  assert.throws(() => loadServerSettings(write(issuer({ claim: "a", equals: ["x"], contains: ["y"] })), env), /exactly one of equals and contains/);
  assert.throws(() => loadServerSettings(write(issuer({ claim: "a" })), env), /exactly one of equals and contains/);
  assert.throws(() => loadServerSettings(write(issuer({ claim: "a", equals: [] })), env), /non-empty list/);
});

test("issuers must use https, except on this machine", () => {
  const issuer = (url: string) => write({ ...good, auth: { issuers: [{ issuer: url, audience: "app", allowAnyUser: true }] } });
  assert.throws(() => loadServerSettings(issuer("http://id.example"), env), /issuer/);
  assert.doesNotThrow(() => loadServerSettings(issuer("http://127.0.0.1:9000"), env));
  assert.doesNotThrow(() => loadServerSettings(issuer("http://localhost:9000"), env));
});

test("server keys are SHA-256 hex", () => {
  const ok = "a".repeat(64);
  assert.deepEqual(loadServerSettings(write({ ...good, auth: { serverKeys: [ok] } }), env).serverKeyHashes, [ok]);
  assert.throws(() => loadServerSettings(write({ ...good, auth: { serverKeys: ["ABC"] } }), env), /serverKeys/);
});

test("nobody could sign in", () => {
  assert.throws(() => loadServerSettings(write({ ...good, auth: {} }), env), /nobody could sign in/);
});

test("login names one of the issuers and defaults its scopes", () => {
  const login = { issuer: "https://id.example", clientId: "app", clientSecretEnv: "CLIENT_SECRET" };
  const s = loadServerSettings(write({ ...good, auth: { ...good.auth, login } }), { ...env, CLIENT_SECRET: "hush" });
  assert.deepEqual(s.login?.scopes, ["openid", "profile", "email"]);
  assert.equal(s.login?.issuer.audience, "app");
  assert.equal(s.login?.clientSecret, "hush");
  assert.throws(() => loadServerSettings(write({ ...good, auth: { ...good.auth, login: { ...login, issuer: "https://other.example" } } }), env), /login\.issuer/);
  assert.throws(
    () => loadServerSettings(write({ ...good, auth: { ...good.auth, login: { ...login, clientSecretFile: "x" } } }), env),
    /clientSecretEnv and clientSecretFile/,
  );
});

test("login checks an ID token, so the issuer must use aud and the app id as audience", () => {
  const login = { issuer: "https://id.example", clientId: "app" };
  const withIssuer = (extra: object, clientId = "app") =>
    write({ ...good, auth: { issuers: [{ ...good.auth.issuers[0], ...extra }], login: { ...login, clientId } } });
  assert.equal(loadServerSettings(withIssuer({ audienceClaim: "aud" }), env).login?.clientId, "app");
  assert.throws(() => loadServerSettings(withIssuer({ audienceClaim: "client_id" }), env), /the issuer's audienceClaim must be "aud" \(or unset\)/);
  assert.throws(() => loadServerSettings(withIssuer({}, "other"), env), /the issuer's audience must equal auth\.login\.clientId/);
});

test("origins and frame ancestors are scheme, host and port only", () => {
  const s = loadServerSettings(write({ ...good, allowedOrigins: ["https://app.example"], frameAncestors: ["https://portal.example:8443"] }), env);
  assert.deepEqual(s.allowedOrigins, ["https://app.example"]);
  assert.deepEqual(s.frameAncestors, ["https://portal.example:8443"]);
  assert.throws(() => loadServerSettings(write({ ...good, allowedOrigins: ["https://app.example/path"] }), env), /allowedOrigins/);
  assert.throws(() => loadServerSettings(write({ ...good, frameAncestors: ["*"] }), env), /frameAncestors/);
});

test("additional hosts join the public host, in lower case", () => {
  assert.deepEqual(loadServerSettings(write({ ...good, additionalHosts: ["Internal.Example:8080"] }), env).hosts, ["tacet.example.com", "internal.example:8080"]);
});

test("the port is 0 to 65535", () => {
  assert.equal(loadServerSettings(write({ ...good, port: 0 }), env).port, 0);
  assert.equal(loadServerSettings(write({ ...good, port: 65535 }), env).port, 65535);
  for (const port of [-1, 65536, 1.5, "80"]) assert.throws(() => loadServerSettings(write({ ...good, port }), env), /port/);
});

test("every problem is reported at once", () => {
  assert.throws(
    () => loadServerSettings(write({ ...good, publicUrl: "ftp://x", policy: { mcpSources: "none" } }), env),
    (e: Error) => /publicUrl/.test(e.message) && /mcpSources/.test(e.message),
  );
});

test("standard rules get their defaults and reject lessons", () => {
  const s = loadServerSettings(write({ ...good, standard: { rules: [{ text: "Use the design system" }] } }), env);
  assert.deepEqual(s.standardRules, [{ text: "Use the design system", kind: "instruction", when: {} }]);
  assert.throws(() => loadServerSettings(write({ ...good, standard: { rules: [{ text: "x", kind: "lesson" }] } }), env), /lesson/);
  assert.throws(() => loadServerSettings(write({ ...good, standard: { rules: [{ text: "x", scope: "nonsense" }] } }), env), /invalid scope/);
});

test("a company rule may be given with when, title and doc, or with an old scope", () => {
  const rules = [
    { text: "Use Tailwind", title: "UI style", doc: "docs/ui.md", when: { roles: ["reviewer"], paths: ["gui/**"] } },
    { text: "Old form", scope: "tag:ui" },
  ];
  const s = loadServerSettings(write({ ...good, standard: { rules } }), env);
  assert.deepEqual(s.standardRules, [
    { text: "Use Tailwind", title: "UI style", doc: "docs/ui.md", when: { roles: ["reviewer"], paths: ["gui/**"] }, kind: "instruction" },
    { text: "Old form", when: { tags: ["ui"] }, kind: "instruction" },
  ]);
  assert.throws(() => loadServerSettings(write({ ...good, standard: { rules: [{ text: "x", when: { tags: "x" } }] } }), env), /standard\.rules\[0\].*when\.tags/);
});

test("a company rule with an empty agent or model is refused", () => {
  for (const key of ["agent", "model"]) {
    assert.throws(() => loadServerSettings(write({ ...good, standard: { rules: [{ text: "x", kind: "routing", [key]: "" }] } }), env), new RegExp(`standard\\.rules\\[0\\]\\.${key} must be a non-empty string`));
  }
});

test("a bad standard MCP entry is reported with the registry's own message", () => {
  assert.throws(() => loadServerSettings(write({ ...good, standard: { mcp: { db: {} } } }), env), /db: description is required/);
});

test("the MCP policy is one of three values", () => {
  assert.equal(loadServerSettings(write({ ...good, policy: { mcpSources: "company-only" } }), env).mcpSources, "company-only");
});

test("an issuer listed twice is refused", () => {
  const issuer = good.auth.issuers[0];
  assert.throws(() => loadServerSettings(write({ ...good, auth: { issuers: [issuer, { ...issuer, audience: "other" }] } }), env), /auth\.issuers\[1\]\.issuer is the same issuer as auth\.issuers\[0\]/);
});

test("allowAnyUser and a non-empty require list are not given together", () => {
  const both = { ...good.auth.issuers[0], allowAnyUser: true };
  assert.throws(() => loadServerSettings(write({ ...good, auth: { issuers: [both] } }), env), /auth\.issuers\[0\]: give a non-empty require list or allowAnyUser: true, not both/);
  assert.doesNotThrow(() => loadServerSettings(write({ ...good, auth: { issuers: [{ ...both, require: [] }] } }), env));
});

test("a secret's variable name must look like one, and a value typed there is not repeated", () => {
  const typed = "hunter2-is-my-password";
  assert.throws(
    () => loadServerSettings(write({ ...good, sessionSecretEnv: typed }), { ...env, [typed]: "x".repeat(40) }),
    (e: Error) => /sessionSecretEnv must be the name of an environment variable/.test(e.message) && !e.message.includes(typed),
  );
  const login = { issuer: "https://id.example", clientId: "app", clientSecretEnv: "1BAD NAME" };
  assert.throws(
    () => loadServerSettings(write({ ...good, auth: { ...good.auth, issuers: [{ ...good.auth.issuers[0], audience: "app" }], login } }), env),
    (e: Error) => /clientSecretEnv must be the name of an environment variable/.test(e.message) && !e.message.includes("1BAD NAME"),
  );
  assert.equal(loadServerSettings(write({ ...good, sessionSecretEnv: "_Tacet_2" }), { _Tacet_2: "s".repeat(40) }).secretEnv[0], "_Tacet_2");
});

test("every unknown key is reported, one line each, at every level", () => {
  const issuer = { ...good.auth.issuers[0], colour: "red", size: 2 };
  assert.throws(
    () => loadServerSettings(write({ ...good, extra: 1, other: 2, auth: { issuers: [issuer], more: true }, policy: { a: 1, b: 2 } }), env),
    (e: Error) => {
      const lines = e.message.split("\n").slice(1).map((line) => line.trim());
      for (const key of ['"extra"', '"other"', 'auth."more"', 'auth.issuers[0]."colour"', 'auth.issuers[0]."size"', 'policy."a"', 'policy."b"']) {
        assert.equal(lines.filter((line) => line.startsWith(`${key} is not a setting`)).length, 1, key);
      }
      return true;
    },
  );
  assert.throws(() => loadServerSettings(write({ ...good, standard: { rules: [{ text: "x", colour: "red" }] } }), env), /standard\.rules\[0\]\."colour" is not a setting/);
  assert.throws(
    () => loadServerSettings(write({ ...good, auth: { issuers: [{ ...good.auth.issuers[0], require: [{ claim: "hd", equals: ["x"], also: 1 }] }] } }), env),
    /auth\.issuers\[0\]\.require\[0\]\."also" is not a setting/,
  );
  assert.throws(() => loadServerSettings(write({ ...good, auth: { ...good.auth, login: { issuer: "https://id.example", clientId: "app", colour: 1 } } }), env), /auth\.login\."colour" is not a setting/);
});

test("owners are non-empty user ids", () => {
  assert.deepEqual(loadServerSettings(write({ ...good, owners: ["u1", "u2"] }), env).owners, ["u1", "u2"]);
  for (const owners of ["u1", [""], [" "], [1], {}]) assert.throws(() => loadServerSettings(write({ ...good, owners }), env), /owners must be a list of non-empty user ids/);
});

test("bind is a non-empty address", () => {
  assert.equal(loadServerSettings(write({ ...good, bind: "0.0.0.0" }), env).bind, "0.0.0.0");
  for (const bind of ["", " ", 5]) assert.throws(() => loadServerSettings(write({ ...good, bind }), env), /bind must be a non-empty address/);
});
