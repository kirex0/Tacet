import { randomBytes, timingSafeEqual } from "node:crypto";

export interface Principal {
  userId: string;
  tenantId: string;
  /** A display name, when the sign-in service gives one. */
  name?: string;
}

/** Identifies the caller of an API request. Local and cloud deployments plug in different ones. */
export interface AuthProvider {
  authenticate(credentials: { token?: string }): Promise<Principal | null>;
  /**
   * The token a browser session should hold after following a sign-in link.
   * Only local providers implement this; hosted ones sign users in their own way.
   */
  sessionToken?(): string;
}

/** Local default: one random token per install, one implicit user. */
export class LocalTokenAuth implements AuthProvider {
  readonly token: string;

  constructor(token: string = randomBytes(24).toString("hex")) {
    this.token = token;
  }

  sessionToken(): string {
    return this.token;
  }

  async authenticate(credentials: { token?: string }): Promise<Principal | null> {
    const given = Buffer.from(credentials.token ?? "");
    const expected = Buffer.from(this.token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return { userId: "local", tenantId: "local" };
  }
}
