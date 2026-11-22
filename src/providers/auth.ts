import { randomBytes, timingSafeEqual } from "node:crypto";

export interface Principal {
  userId: string;
  tenantId: string;
}

/** Identifies the caller of an API request. Local and cloud deployments plug in different ones. */
export interface AuthProvider {
  authenticate(credentials: { token?: string }): Promise<Principal | null>;
}

/** Local default: one random token per install, one implicit user. */
export class LocalTokenAuth implements AuthProvider {
  readonly token: string;

  constructor(token: string = randomBytes(24).toString("hex")) {
    this.token = token;
  }

  async authenticate(credentials: { token?: string }): Promise<Principal | null> {
    const given = Buffer.from(credentials.token ?? "");
    const expected = Buffer.from(this.token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return { userId: "local", tenantId: "local" };
  }
}
