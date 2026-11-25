/**
 * Optional check that a token from AWS Emulator's Cognito is accepted by HostedAuth.
 * Skipped unless TACET_AWS_EMULATOR=1; see "Running the optional check" in docs/hosted-mode.md.
 * Cognito is driven through the AWS CLI, so no SDK dependency is needed.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { after, before, describe, test } from "node:test";
import { decodeJwt } from "jose";
import { HostedAuth } from "../../src/providers/hosted-auth.js";

const run = promisify(execFile);
const skip = process.env.TACET_AWS_EMULATOR === "1" ? false : "set TACET_AWS_EMULATOR=1 to run against AWS Emulator";

const EMULATOR_ACCOUNT = "000000000000";
// Obviously-example values; the pool lives only in the emulator. No commas, so --auth-parameters stays simple.
const PASSWORD = "Example-Passw0rd!";
const GROUP = "tacet";
const MEMBER = "tacet-check-member";
const OUTSIDER = "tacet-check-outsider";

/** The emulator's address, checked to be this machine before any `aws` call is made. */
let endpoint = "";

/**
 * Runs `aws <args>` against the emulator and returns trimmed stdout. The endpoint is passed on every call, so a
 * service-specific override or a profile setting cannot send one elsewhere. Errors carry the CLI's stderr, never the arguments' output.
 */
async function aws(...args: string[]): Promise<string> {
  if (!endpoint) throw new Error("aws was called before the emulator's address was checked. Nothing was created.");
  try {
    const { stdout } = await run("aws", ["--endpoint-url", endpoint, ...args], { maxBuffer: 4 * 1024 * 1024 });
    return stdout.trim();
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === "ENOENT") throw new Error("TACET_AWS_EMULATOR=1 is set but the `aws` command was not found. Install the AWS CLI (see reports/AWS mock setup guide.md).");
    throw new Error(`aws ${args.slice(0, 2).join(" ")} failed: ${(e.stderr ?? e.message).trim()}`);
  }
}

/** Reads the issuer from a pool's discovery document on the emulator's own address. */
async function discoveredIssuer(address: string): Promise<string> {
  let response: Response;
  try { response = await fetch(address); } catch (error) {
    throw new Error(`Could not fetch the pool's discovery document at ${address}: ${(error as Error).message}. If this is a certificate error, start Node with NODE_EXTRA_CA_CERTS pointing at the emulator's ca.pem.`, { cause: error });
  }
  if (!response.ok) throw new Error(`The pool's discovery document at ${address} answered ${response.status}.`);
  const issuer = ((await response.json()) as { issuer?: unknown }).issuer;
  if (typeof issuer !== "string" || !issuer) throw new Error(`The pool's discovery document at ${address} has no issuer.`);
  return issuer;
}

describe("AWS Emulator Cognito", () => {
  let poolId = "";
  let clientId = "";
  let memberToken = "";
  let outsiderToken = "";
  let hosted: HostedAuth;

  before(async () => {
    if (skip) return;
    const raw = process.env.AWS_ENDPOINT_URL;
    if (!raw) throw new Error("TACET_AWS_EMULATOR=1 is set but AWS_ENDPOINT_URL is not. Point the shell at the emulator first (docs/hosted-mode.md, Running the optional check). Nothing was created.");
    const address = raw.replace(/\/+$/, "");
    let host: string;
    try { host = new URL(address).hostname; } catch { throw new Error(`AWS_ENDPOINT_URL is not a valid address (${raw}). Nothing was created.`); }
    if (host !== "127.0.0.1" && host !== "localhost") throw new Error(`AWS_ENDPOINT_URL points at ${host}, not at this machine. This check only runs against the emulator. Nothing was created.`);
    endpoint = address;
    let account: string;
    try {
      account = await aws("sts", "get-caller-identity", "--query", "Account", "--output", "text");
    } catch (error) {
      if ((error as Error).message.includes("command was not found")) throw error;
      throw new Error(`${(error as Error).message}\nIs the emulator running at ${endpoint}? Nothing was created.`);
    }
    if (account !== EMULATOR_ACCOUNT) throw new Error(`The AWS account is "${account}", not the emulator's ${EMULATOR_ACCOUNT}. This may be real AWS. Nothing was created.`);

    poolId = await aws("cognito-idp", "create-user-pool", "--pool-name", `tacet-check-${randomBytes(4).toString("hex")}`, "--query", "UserPool.Id", "--output", "text");
    clientId = await aws("cognito-idp", "create-user-pool-client", "--user-pool-id", poolId, "--client-name", "tacet-check",
      "--explicit-auth-flows", "ALLOW_ADMIN_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH", "--query", "UserPoolClient.ClientId", "--output", "text");
    await aws("cognito-idp", "create-group", "--user-pool-id", poolId, "--group-name", GROUP);
    for (const username of [MEMBER, OUTSIDER]) {
      await aws("cognito-idp", "admin-create-user", "--user-pool-id", poolId, "--username", username, "--message-action", "SUPPRESS");
      await aws("cognito-idp", "admin-set-user-password", "--user-pool-id", poolId, "--username", username, "--password", PASSWORD, "--permanent");
    }
    await aws("cognito-idp", "admin-add-user-to-group", "--user-pool-id", poolId, "--username", MEMBER, "--group-name", GROUP);
    const idToken = (username: string) => aws("cognito-idp", "admin-initiate-auth", "--user-pool-id", poolId, "--client-id", clientId,
      "--auth-flow", "ADMIN_USER_PASSWORD_AUTH", "--auth-parameters", `USERNAME=${username},PASSWORD=${PASSWORD}`,
      "--query", "AuthenticationResult.IdToken", "--output", "text");
    memberToken = await idToken(MEMBER);
    outsiderToken = await idToken(OUTSIDER);

    // The emulator names its issuer https://cognito-idp.<region>.localhost:<port>/<pool>. That host is outside its
    // certificate (and Node reaches it on ::1 first), so discovery against the issuer fails. Its discovery document is also served on the
    // endpoint itself, and names the issuer its tokens carry. Take the issuer from there, check the token against it
    // exactly, and fetch keys from the endpoint through jwksUri.
    const poolAddress = `${endpoint}/${poolId}`;
    const issuer = await discoveredIssuer(`${poolAddress}/.well-known/openid-configuration`);
    const jwksUri = `${poolAddress}/.well-known/jwks.json`;
    const actual = decodeJwt(memberToken).iss;
    if (actual !== issuer) throw new Error(`The token's issuer differs from the one in the pool's discovery document.\n  expected: ${issuer}\n  actual:   ${String(actual)}`);

    hosted = new HostedAuth({
      issuers: [{ issuer, jwksUri, audience: clientId, require: [{ claim: "cognito:groups", contains: [GROUP] }] }],
      sessionSecret: randomBytes(32),
      publicUrl: "http://tacet.test",
    });
  });

  after(async () => {
    if (skip || !poolId) return;
    try { await aws("cognito-idp", "delete-user-pool", "--user-pool-id", poolId); } catch { /* best effort */ }
  });

  const invalidHint = "HostedAuth answered invalid. If the key fetch failed, start Node with NODE_EXTRA_CA_CERTS pointing at the emulator's ca.pem; otherwise compare the issuer, audience and signing keys.";

  test("a token from the emulator's Cognito is accepted", { skip }, async () => {
    const verdict = await hosted.check(memberToken);
    assert.equal(verdict.ok, true, !verdict.ok && verdict.reason === "invalid" ? invalidHint : `HostedAuth answered ${JSON.stringify(verdict)}`);
    assert.equal(verdict.ok && verdict.source, "site");
  });

  test("a user outside the group is not allowed", { skip }, async () => {
    const verdict = await hosted.check(outsiderToken);
    assert.deepEqual(verdict, { ok: false, reason: "not_allowed" }, !verdict.ok && verdict.reason === "invalid" ? invalidHint : `HostedAuth answered ${JSON.stringify(verdict)}`);
  });
});
