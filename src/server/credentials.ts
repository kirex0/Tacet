/** How a request carries its credentials: a bearer header or a cookie. A leaf module, so the listeners' parts share it without importing each other. */
import type { IncomingMessage } from "node:http";

/** The session cookie of the public listener. It holds a Tacet token, never the site's. */
export const SESSION_COOKIE = "tacet_session";

/** The token in an `Authorization: Bearer` header, if there is one. */
export const bearerFrom = (req: IncomingMessage): string | undefined => /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];

/** The value of the cookie named `wanted`, if the request carries it. */
export function cookieFrom(req: IncomingMessage, wanted: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === wanted) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}
