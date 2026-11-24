/**
 * Shared helpers for hosted-mode tests: plain HTTP requests that may set any Host and Origin,
 * server settings without a file, and a gateway with both listeners on free ports.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from "jose";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../../src/adapters/adapter.js";
import { Gateway } from "../../src/gateway.js";
import { LocalTokenAuth, type AuthProvider } from "../../src/providers/auth.js";
import { LocalProcessRunner } from "../../src/providers/runner.js";
import { MemoryStorage } from "../../src/providers/storage.js";
import type { ServerSettings } from "../../src/server/settings.js";

/** One request to 127.0.0.1, with the headers exactly as given: `fetch` will not let a caller set Host. */
export function raw(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * Settings for a gateway at http://tacet.test on any free port. The address-derived fields
 * (origin, host, hosts, basePath, secure) follow `publicUrl` unless they are given too.
 */
export function settingsFor(overrides: Partial<ServerSettings> = {}): ServerSettings {
  const publicUrl = (overrides.publicUrl ?? "http://tacet.test").replace(/\/+$/, "");
  const address = new URL(publicUrl);
  return {
    publicUrl,
    origin: address.origin,
    host: address.host,
    basePath: address.pathname === "/" ? "" : address.pathname.replace(/\/+$/, ""),
    secure: address.protocol === "https:",
    bind: "127.0.0.1",
    port: 0,
    hosts: [address.host],
    allowedOrigins: [],
    frameAncestors: [],
    issuers: [],
    serverKeyHashes: [],
    sessionSecret: new Uint8Array(randomBytes(32)),
    secretEnv: [],
    standardMcp: {},
    standardRules: [],
    mcpSources: "all",
    ...overrides,
  };
}

class Session implements AgentSession {
  readonly sessionId = "s1";
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  constructor(readonly options: StartSessionOptions) {}
  prompt() {
    return new Promise<{ stopReason: string }>(() => {});
  }
  async cancel() {}
  async close() {}
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

/** Accepts only the token `good`, as Uma. */
const goodOnly: AuthProvider = {
  async authenticate({ token }) {
    const uma = { userId: "u1", tenantId: "t", name: "Uma" };
    return token === "good" ? uma : null;
  },
};

/**
 * A hosted gateway on a temporary git repository, with a stand-in agent that never answers.
 * `port` is the public listener's; `gateway.url` is the loopback one, where `localToken` works.
 */
export async function startHosted(options: { settings?: Partial<ServerSettings>; publicAuth?: AuthProvider }): Promise<{
  gateway: Gateway;
  port: number;
  localToken: string;
  close(): Promise<void>;
}> {
  const root = mkdtempSync(join(tmpdir(), "tacet-hosted-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.ts"), "export const app = 1;\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");

  const auth = new LocalTokenAuth();
  const adapter: AgentAdapter = { start: async (o) => new Session(o) };
  const gateway = new Gateway({
    auth,
    publicAuth: options.publicAuth ?? goodOnly,
    server: settingsFor(options.settings),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles: [{ name: "alpha", agent: "alpha", command: "x" }],
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
  });
  const close = async () => {
    try {
      await gateway.shutdown();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  };
  try {
    await gateway.listen();
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
  return { gateway, port: gateway.publicPort!, localToken: auth.token, close };
}

/** The secret `fakeIssuer().sign` uses for an `HS*` algorithm, which no site key set should ever accept. */
const FAKE_HMAC_SECRET = new TextEncoder().encode("fake-issuer-hmac-secret-not-a-site-key");

/**
 * A sign-in service on 127.0.0.1: a discovery document at `/.well-known/openid-configuration`,
 * its keys at `/jwks`, and a redirect sign-in that needs no user: `/authorize` sends the browser
 * straight back with `?code=<code>&state=<state>`, and `/token` trades the code (checking the PKCE
 * verifier and the redirect address) for an `id_token` carrying the nonce. `nextUser` sets the
 * claims of the next `id_token`; `tamper` breaks the state or the nonce of the next round trip.
 * `routes` maps a path to its handler, so more endpoints can be added.
 */
export async function fakeIssuer(): Promise<{
  issuer: string;
  sign(claims: Record<string, unknown>, options?: { expiresIn?: number; alg?: string; kid?: string }): Promise<string>;
  rotate(): Promise<void>;
  setDown(down: boolean): void;
  nextUser(claims: Record<string, unknown>): void;
  tamper(what: "state" | "nonce"): void;
  close(): Promise<void>;
}> {
  let key: { kid: string; privateKey: CryptoKey; jwk: JWK };
  let generation = 0;
  const newKey = async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
    const kid = `key-${++generation}`;
    key = { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, use: "sig" } };
  };
  await newKey();

  let down = false;
  const json = (res: ServerResponse, body: unknown) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  let user: Record<string, unknown> = { sub: "u0" };
  let tampered: "state" | "nonce" | undefined;
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; nonce: string; claims: Record<string, unknown>; tamperNonce: boolean }>();
  const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => void>([
    [
      "/.well-known/openid-configuration",
      (_req, res) =>
        json(res, {
          issuer,
          jwks_uri: `${issuer}/jwks`,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          id_token_signing_alg_values_supported: ["RS256"],
        }),
    ],
    ["/jwks", (_req, res) => json(res, { keys: [key.jwk] })],
    [
      "/authorize",
      (req, res) => {
        const query = new URL(req.url ?? "/", issuer).searchParams;
        const redirectUri = query.get("redirect_uri");
        const ok = query.get("response_type") === "code" && query.get("code_challenge_method") === "S256" && query.get("client_id") && query.get("code_challenge") && query.get("nonce");
        if (!redirectUri || !ok) return void res.writeHead(400).end();
        const code = randomBytes(16).toString("hex");
        codes.set(code, { clientId: query.get("client_id")!, redirectUri, challenge: query.get("code_challenge")!, nonce: query.get("nonce")!, claims: user, tamperNonce: tampered === "nonce" });
        const back = new URL(redirectUri);
        back.searchParams.set("code", code);
        back.searchParams.set("state", tampered === "state" ? `${query.get("state")}-changed` : (query.get("state") ?? ""));
        tampered = undefined;
        res.writeHead(302, { location: back.href }).end();
      },
    ],
    [
      "/token",
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          const grant = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
          if (!grant || form.get("grant_type") !== "authorization_code" || form.get("redirect_uri") !== grant.redirectUri || challenge !== grant.challenge) {
            res.writeHead(400, { "content-type": "application/json" });
            return void res.end(JSON.stringify({ error: "invalid_grant" }));
          }
          const now = Math.floor(Date.now() / 1000);
          const claims = { iss: issuer, aud: grant.clientId, iat: now, exp: now + 300, ...grant.claims, nonce: grant.tamperNonce ? `${grant.nonce}-changed` : grant.nonce };
          void new SignJWT(claims)
            .setProtectedHeader({ alg: "RS256", kid: key.kid, typ: "JWT" })
            .sign(key.privateKey)
            .then((idToken) => json(res, { access_token: "fake-access-token", token_type: "Bearer", expires_in: 300, id_token: idToken }));
        });
      },
    ],
  ]);
  const server = createServer((req, res) => {
    const route = routes.get(new URL(req.url ?? "/", issuer).pathname);
    if (down) res.writeHead(503).end();
    else if (route) route(req, res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    async sign(claims, options = {}) {
      const alg = options.alg ?? "RS256";
      const now = Math.floor(Date.now() / 1000);
      const body = { iss: issuer, iat: now, exp: now + (options.expiresIn ?? 300), ...claims };
      const header = { alg, kid: options.kid ?? key.kid, typ: "JWT" };
      return new SignJWT(body).setProtectedHeader(header).sign(alg.startsWith("HS") ? FAKE_HMAC_SECRET : key.privateKey);
    },
    rotate: newKey,
    setDown(value) {
      down = value;
    },
    nextUser(claims) {
      user = claims;
    },
    tamper(what) {
      tampered = what;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
