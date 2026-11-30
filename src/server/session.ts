/**
 * Hosted mode's sign-in routes on the public listener: a site's server buys a pass for a user with its
 * server key, the pass's one-time address turns into a session cookie, and the cookie can be cleared.
 * They are matched on the path's segments with empty ones dropped, the way `routeOf` reads /v1 paths,
 * so `/v1/passes/` and `/v1//passes` are the same route as `/v1/passes`.
 * Neither a server key nor a token is ever logged or put in an answer other than the token minted for the caller.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Gateway } from "../gateway.js";
import type { Principal } from "../providers/auth.js";
import type { HostedAuth } from "../providers/hosted-auth.js";
import { bearerFrom, SESSION_COOKIE } from "./credentials.js";
import { readJson, sendJson } from "./http.js";
import type { ServerSettings } from "./settings.js";

/** How long a browser's session cookie lasts. */
export const SESSION_SECONDS = 8 * 60 * 60;
/** How long the bearer token handed to a site's server lasts. */
export const BEARER_SECONDS = 60 * 60;

const CODE = /^[a-f0-9]{32}$/;
const MAX_FIELD = 256;

/** The `Set-Cookie` value for a session token. A `maxAge` of 0 clears the cookie. */
export function sessionCookie(settings: ServerSettings, token: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=${settings.basePath || "/"}; Max-Age=${maxAge}${settings.secure ? "; Secure" : ""}`;
}

/** The content-security-policy of the public listener's pages: only the sites in frameAncestors may frame them. */
export function pagePolicy(settings: Pick<ServerSettings, "frameAncestors">): string {
  const ancestors = settings.frameAncestors.length > 0 ? settings.frameAncestors.join(" ") : "'none'";
  return `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors ${ancestors}`;
}

/** Whether `key` is one of the server keys, by comparing hashes in constant time against every one, so neither the key nor which one matched shows in the timing. */
function isServerKey(settings: ServerSettings, key: string): boolean {
  const given = createHash("sha256").update(key).digest();
  let match = 0;
  for (const hash of settings.serverKeyHashes) {
    const wanted = Buffer.from(hash, "hex");
    match |= wanted.length === given.length && timingSafeEqual(wanted, given) ? 1 : 0;
  }
  return match === 1;
}

const fail = (res: ServerResponse, status: number, error: string) => sendJson(res, status, { ok: false, error });

/**
 * Answers the sign-in routes and returns true, or returns false for any other request.
 * `path` is the request's path with the base path removed. Origin has already been checked.
 */
export async function handleSession(
  gateway: Gateway,
  auth: HostedAuth,
  settings: ServerSettings,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
): Promise<boolean> {
  const method = req.method ?? "GET";
  const parts = path.split("/").filter(Boolean);

  if (method === "POST" && parts.length === 2 && parts[0] === "v1" && parts[1] === "passes") {
    await buyPass(gateway, auth, settings, req, res);
    return true;
  }

  if (method === "POST" && parts.length === 3 && parts[0] === "v1" && parts[1] === "session" && parts[2] === "end") {
    sendJson(res, 200, { ok: true, result: {} }, { "set-cookie": sessionCookie(settings, "", 0) });
    return true;
  }

  if (method === "GET" && parts.length === 2 && parts[0] === "auth" && CODE.test(parts[1]!)) {
    const principal = gateway.redeemPass(parts[1]!);
    let cookie: string | undefined;
    if (principal) {
      try {
        cookie = sessionCookie(settings, (await auth.mint(principal, SESSION_SECONDS)).token, SESSION_SECONDS);
      } catch {
        cookie = undefined;   // the user stopped being an owner since the pass was bought
      }
    }
    if (!cookie) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-security-policy": pagePolicy(settings) });
      res.end("This sign-in link has expired or was already used.");
      return true;
    }
    res.writeHead(302, { location: `${settings.basePath}/`, "cache-control": "no-store", "referrer-policy": "no-referrer", "set-cookie": cookie });
    res.end();
    return true;
  }

  return false;
}

async function buyPass(gateway: Gateway, auth: HostedAuth, settings: ServerSettings, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const key = bearerFrom(req);
  if (key === undefined || !isServerKey(settings, key)) return fail(res, 401, "not signed in");
  if (req.headers.origin !== undefined) return fail(res, 403, "this route is for servers, not browsers");

  let body: Record<string, unknown>;
  try {
    body = await readJson(req);
  } catch {
    return fail(res, 400, "the request body must be a JSON object");
  }
  const { userId, name } = body;
  if (typeof userId !== "string" || !userId.trim() || userId.length > MAX_FIELD) return fail(res, 400, '"userId" must be a non-empty string');
  if (name !== undefined && (typeof name !== "string" || name.length > MAX_FIELD)) return fail(res, 400, '"name" must be a string');
  if (settings.owners && !settings.owners.includes(userId)) return fail(res, 403, "this user is not an owner of this gateway");

  const principal: Principal = { userId, tenantId: settings.publicUrl, ...(name ? { name } : {}) };
  let minted: { token: string; expiresAt: number };
  try {
    minted = await auth.mint(principal, BEARER_SECONDS);
  } catch {
    return fail(res, 403, "a pass cannot be made for this user");
  }
  const url = `${settings.publicUrl}/auth/${gateway.issuePass(principal)}`;
  gateway.noteSignIn({ userId, ...(name ? { name } : {}) }, "pass");
  sendJson(res, 200, { ok: true, result: { token: minted.token, expiresAt: minted.expiresAt, url } });
}
