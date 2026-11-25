/**
 * Hosted mode's redirect sign-in on the public listener: `GET /auth/login` sends the browser to the
 * sign-in service, and `GET /auth/callback` trades the code it comes back with for an ID token, checks
 * that token with the same provider as every other token, and sets the session cookie.
 *
 * The protocol itself (discovery, the authorisation address, PKCE, the state and nonce checks and the
 * code exchange) is `openid-client`'s; Tacet only keeps the round trip's values in a short-lived cookie
 * that it signs itself, so the gateway holds nothing in memory for it. Both libraries are loaded on
 * first use, so local mode never loads them.
 *
 * Routes are matched on the path's segments with empty ones dropped, as `handleSession` and `routeOf` do.
 * No code, token, state, nonce, verifier or client secret is ever logged or put in an answer.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type * as Jose from "jose";
import type * as OpenIdClient from "openid-client";
import type { Gateway } from "../gateway.js";
import type { HostedAuth } from "../providers/hosted-auth.js";
import { cookieFrom } from "./credentials.js";
import { SESSION_SECONDS, sessionCookie } from "./session.js";
import type { ServerSettings } from "./settings.js";

const LOGIN_COOKIE = "tacet_login";
/** How long a browser has to come back from the sign-in service. */
const LOGIN_SECONDS = 10 * 60;
const LOGIN_ALGORITHM = "HS256";
/** Not the audience of Tacet's session tokens, so neither kind of token is accepted as the other. */
const LOGIN_AUDIENCE = "tacet-login";
const LOGIN_TYPE = "tacet-login+jwt";
/** Seconds the library waits for the sign-in service. */
const SERVICE_TIMEOUT_SECONDS = 10;
const MAX_COOKIE_LENGTH = 4096;

const FAILED = "Sign-in did not complete. Try again.";
const NOT_ALLOWED = "You are signed in, but you are not allowed to use this Tacet.";

let jose: Promise<typeof Jose> | undefined;
let oidc: Promise<typeof OpenIdClient> | undefined;
const loadJose = () => (jose ??= import("jose"));
const loadOidc = () => (oidc ??= import("openid-client"));

type Login = NonNullable<ServerSettings["login"]>;

/** One discovered configuration per login setting; a failed discovery is forgotten so it is tried again. */
const configurations = new WeakMap<Login, Promise<OpenIdClient.Configuration>>();

function configuration(login: Login): Promise<OpenIdClient.Configuration> {
  let found = configurations.get(login);
  if (!found) {
    found = discover(login);
    configurations.set(login, found);
    found.catch(() => configurations.delete(login));
  }
  return found;
}

async function discover(login: Login): Promise<OpenIdClient.Configuration> {
  const client = await loadOidc();
  const server = new URL(login.issuer.issuer);
  // Plain http only for a sign-in service on this machine, as the settings file allows for an issuer.
  const local = server.protocol === "http:" && (server.hostname === "127.0.0.1" || server.hostname === "localhost");
  return client.discovery(server, login.clientId, login.clientSecret, login.clientSecret === undefined ? client.None() : undefined, {
    execute: local ? [client.allowInsecureRequests] : [],
    timeout: SERVICE_TIMEOUT_SECONDS,
  });
}

/** Whether the request is for one of these routes, matched as `handleLogin` matches them. */
export function isLoginRoute(method: string, path: string): boolean {
  return routeName(method, path) !== undefined;
}

function routeName(method: string, path: string): "login" | "callback" | undefined {
  const parts = path.split("/").filter(Boolean);
  if (method !== "GET" || parts.length !== 2 || parts[0] !== "auth") return undefined;
  return parts[1] === "login" || parts[1] === "callback" ? parts[1] : undefined;
}

function loginCookie(settings: ServerSettings, value: string, maxAge: number): string {
  return `${LOGIN_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=${settings.basePath}/auth; Max-Age=${maxAge}${settings.secure ? "; Secure" : ""}`;
}

const HEADERS = { "cache-control": "no-store", "content-security-policy": "frame-ancestors 'none'", "referrer-policy": "no-referrer" };

function page(res: ServerResponse, status: number, text: string, cookies: string[] = []): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...HEADERS, ...(cookies.length > 0 ? { "set-cookie": cookies } : {}) });
  res.end(text);
}

function redirect(res: ServerResponse, location: string, cookies: string[]): void {
  res.writeHead(302, { location, ...HEADERS, "set-cookie": cookies });
  res.end();
}

/**
 * Answers `GET /auth/login` and `GET /auth/callback` and returns true, or returns false for any other request.
 * `path` is the request's path with the base path removed; `url` is the whole request address. Call it only
 * when `settings.login` is set. Origin has already been checked.
 */
export async function handleLogin(gateway: Gateway, auth: HostedAuth, settings: ServerSettings, req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<boolean> {
  const name = routeName(req.method ?? "GET", path);
  const login = settings.login;
  if (!name || !login) return false;
  if (name === "login") await start(settings, login, res);
  else await finish(gateway, auth, settings, login, req, res, url);
  return true;
}

const redirectUri = (settings: ServerSettings) => `${settings.publicUrl}/auth/callback`;

async function start(settings: ServerSettings, login: Login, res: ServerResponse): Promise<void> {
  let location: string;
  let cookie: string;
  try {
    const client = await loadOidc();
    const config = await configuration(login);
    const verifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    location = client.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri(settings),
      scope: login.scopes.join(" "),
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
      nonce,
    }).href;
    const { SignJWT } = await loadJose();
    const issuedAt = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ state, nonce, verifier })
      .setProtectedHeader({ alg: LOGIN_ALGORITHM, typ: LOGIN_TYPE })
      .setIssuer(settings.publicUrl)
      .setAudience(LOGIN_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + LOGIN_SECONDS)
      .sign(settings.sessionSecret);
    cookie = loginCookie(settings, token, LOGIN_SECONDS);
  } catch {
    return page(res, 503, FAILED);   // the sign-in service could not be reached or described itself wrongly
  }
  redirect(res, location, [cookie]);
}

/** The round trip's values from a `tacet_login` cookie this server signed, or undefined. */
async function roundTrip(settings: ServerSettings, req: IncomingMessage): Promise<{ state: string; nonce: string; verifier: string } | undefined> {
  try {
    const token = cookieFrom(req, LOGIN_COOKIE);
    if (!token || token.length > MAX_COOKIE_LENGTH) return undefined;
    const { jwtVerify } = await loadJose();
    const { payload } = await jwtVerify(token, settings.sessionSecret, {
      algorithms: [LOGIN_ALGORITHM],
      typ: LOGIN_TYPE,
      issuer: settings.publicUrl,
      audience: LOGIN_AUDIENCE,
      requiredClaims: ["exp", "state", "nonce", "verifier"],
    });
    const { state, nonce, verifier } = payload;
    if (typeof state !== "string" || typeof nonce !== "string" || typeof verifier !== "string") return undefined;
    return { state, nonce, verifier };
  } catch {
    return undefined;
  }
}

async function finish(gateway: Gateway, auth: HostedAuth, settings: ServerSettings, login: Login, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  // The round trip's cookie is spent whatever happens next.
  const clear = loginCookie(settings, "", 0);
  const values = await roundTrip(settings, req);
  if (!values) return page(res, 403, FAILED, [clear]);

  let idToken: string | undefined;
  try {
    const client = await loadOidc();
    const config = await configuration(login);
    // The address the service sent the browser back to, spelt as it was registered, with the answer's parameters.
    const current = new URL(redirectUri(settings));
    current.search = url.search;
    const tokens = await client.authorizationCodeGrant(config, current, {
      pkceCodeVerifier: values.verifier,
      expectedState: values.state,
      expectedNonce: values.nonce,
      idTokenExpected: true,
    });
    idToken = tokens.id_token;
  } catch {
    idToken = undefined;   // a wrong state or nonce, a refused code, an error answer, or a service that cannot be reached
  }

  // The same verifier and required claims as every other token from this sign-in service.
  const verdict = await auth.check(idToken);
  if (!verdict.ok) return page(res, 403, verdict.reason === "not_allowed" ? NOT_ALLOWED : FAILED, [clear]);
  if (verdict.source !== "site") return page(res, 403, FAILED, [clear]);
  let session: string;
  try {
    session = sessionCookie(settings, (await auth.mint(verdict.principal, SESSION_SECONDS)).token, SESSION_SECONDS);
  } catch {
    return page(res, 403, FAILED, [clear]);
  }
  gateway.noteSignIn({ userId: verdict.principal.userId, ...(verdict.principal.name ? { name: verdict.principal.name } : {}) }, "login");
  redirect(res, `${settings.basePath}/`, [session, clear]);
}
