/**
 * Hosted mode's sign-in provider. It accepts two kinds of token: a site token, signed by a
 * configured sign-in service and checked against that service's published keys, and a Tacet
 * token, signed by this server with the session secret.
 *
 * All signature, issuer, audience and time checks are done by `jose`, which is loaded on first
 * use so that local mode never loads it. `check` never throws and never reports or logs a
 * token's contents: every failure is one of two plain reasons.
 */
import type * as Jose from "jose";
import type { ClaimRule, IssuerSettings } from "../server/settings.js";
import type { AuthProvider, Principal } from "./auth.js";

export type Verdict =
  | { ok: true; principal: Principal; expiresAt: number; source: "site" | "tacet" }
  | { ok: false; reason: "invalid" | "not_allowed" };

/** Only asymmetric algorithms: a site's keys are public, so a shared-secret algorithm is never right. */
const SITE_ALGORITHMS: Jose.JWSAlgorithm[] = ["RS256", "RS384", "RS512", "ES256", "ES384", "PS256", "EdDSA"];
const TACET_ALGORITHM = "HS256";
const TACET_AUDIENCE = "tacet";
const CLOCK_ALLOWANCE_SECONDS = 60;
const FETCH_TIMEOUT_MS = 5000;
/** After a token names a key the cached set lacks, the set is fetched again at most this often. */
const UNKNOWN_KEY_REFETCH_MS = 5000;
/** Far larger than any real token; longer input is refused before it is parsed. */
const MAX_TOKEN_LENGTH = 64 * 1024;

const INVALID: Verdict = Object.freeze({ ok: false, reason: "invalid" });
const NOT_ALLOWED: Verdict = Object.freeze({ ok: false, reason: "not_allowed" });

let jose: Promise<typeof Jose> | undefined;
const loadJose = () => (jose ??= import("jose"));

interface KeySet {
  get: Jose.RemoteJWKSet;
  lastForcedFetch: number;
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** Every rule passes: `equals` wants a text claim in the list, `contains` a list claim sharing a text with it. */
function claimsPass(payload: Jose.JWTPayload, rules: ClaimRule[]): boolean {
  return rules.every((rule) => {
    const value = payload[rule.claim];
    if (rule.equals) return typeof value === "string" && rule.equals.includes(value);
    if (rule.contains) return Array.isArray(value) && value.some((item) => typeof item === "string" && rule.contains!.includes(item));
    return false;
  });
}

/** https, or http only for this machine, as the settings file allows for an issuer. */
function isKeyAddress(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost"));
}

export class HostedAuth implements AuthProvider {
  private readonly issuers: IssuerSettings[];
  private readonly owners?: string[];
  private readonly sessionSecret: Uint8Array;
  private readonly publicUrl: string;
  private readonly now: () => number;
  /** One key set per issuer, created on first use; a failed discovery is forgotten so it is tried again. */
  private readonly keySets = new Map<string, Promise<KeySet>>();

  constructor(options: { issuers: IssuerSettings[]; owners?: string[]; sessionSecret: Uint8Array; publicUrl: string; now?: () => number }) {
    this.issuers = options.issuers;
    if (options.owners) this.owners = options.owners;
    this.sessionSecret = options.sessionSecret;
    this.publicUrl = options.publicUrl;
    this.now = options.now ?? Date.now;
  }

  /** Who a token signs in, or why it does not. `expiresAt` is in milliseconds since the epoch. */
  async check(token: string | undefined): Promise<Verdict> {
    try {
      if (!isText(token) || token.length > MAX_TOKEN_LENGTH) return INVALID;
      const { decodeJwt } = await loadJose();
      const iss = decodeJwt(token).iss;   // unverified: it only picks the verifier
      if (iss === this.publicUrl) return await this.checkTacet(token);
      const issuer = this.issuers.find((entry) => entry.issuer === iss);
      return issuer ? await this.checkSite(token, issuer) : INVALID;
    } catch {
      return INVALID;
    }
  }

  async authenticate(credentials: { token?: string }): Promise<Principal | null> {
    const verdict = await this.check(credentials.token);
    return verdict.ok ? verdict.principal : null;
  }

  /** A Tacet token for `principal`. Refuses a user who is not an owner when owners are listed. */
  async mint(principal: Principal, ttlSeconds: number): Promise<{ token: string; expiresAt: number }> {
    if (!isText(principal.userId) || !isText(principal.tenantId)) throw new Error("cannot mint a token: the user id and tenant id must be non-empty");
    if (!this.isOwner(principal.userId)) throw new Error("cannot mint a token: the user is not an owner of this gateway");
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) throw new Error("cannot mint a token: the lifetime must be a positive number of seconds");
    const { SignJWT } = await loadJose();
    const issuedAt = Math.floor(this.now() / 1000);
    const expires = issuedAt + Math.ceil(ttlSeconds);
    const claims: Jose.JWTPayload = { tid: principal.tenantId, ...(principal.name !== undefined ? { name: principal.name } : {}) };
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: TACET_ALGORITHM, typ: "JWT" })
      .setIssuer(this.publicUrl)
      .setAudience(TACET_AUDIENCE)
      .setSubject(principal.userId)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expires)
      .sign(this.sessionSecret);
    return { token, expiresAt: expires * 1000 };
  }

  private isOwner(userId: string): boolean {
    return !this.owners || this.owners.includes(userId);
  }

  private async checkTacet(token: string): Promise<Verdict> {
    const { jwtVerify } = await loadJose();
    const { payload } = await jwtVerify(token, this.sessionSecret, {
      algorithms: [TACET_ALGORITHM],
      issuer: this.publicUrl,
      audience: TACET_AUDIENCE,
      requiredClaims: ["exp", "sub", "tid"],
      currentDate: new Date(this.now()),
    });
    if (!isText(payload.sub) || !isText(payload.tid) || typeof payload.exp !== "number") return INVALID;
    if (!this.isOwner(payload.sub)) return NOT_ALLOWED;
    const principal: Principal = { userId: payload.sub, tenantId: payload.tid, ...(typeof payload.name === "string" ? { name: payload.name } : {}) };
    return { ok: true, principal, expiresAt: payload.exp * 1000, source: "tacet" };
  }

  private async checkSite(token: string, issuer: IssuerSettings): Promise<Verdict> {
    const { jwtVerify, errors } = await loadJose();
    const audienceClaim = issuer.audienceClaim ?? "aud";
    const options: Jose.JWTVerifyOptions = {
      algorithms: SITE_ALGORITHMS,
      issuer: issuer.issuer,
      clockTolerance: CLOCK_ALLOWANCE_SECONDS,
      requiredClaims: ["exp"],
      currentDate: new Date(this.now()),
      ...(audienceClaim === "aud" ? { audience: issuer.audience } : {}),
    };
    const keys = await this.keySet(issuer);
    let payload: Jose.JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, keys.get, options));
    } catch (error) {
      // A key the cached set lacks may be a new one after rotation: fetch again, but not often.
      if (!(error instanceof errors.JWKSNoMatchingKey) || Date.now() - keys.lastForcedFetch < UNKNOWN_KEY_REFETCH_MS) throw error;
      keys.lastForcedFetch = Date.now();
      await keys.get.reload();
      ({ payload } = await jwtVerify(token, keys.get, options));
    }
    if (audienceClaim !== "aud" && payload[audienceClaim] !== issuer.audience) return INVALID;
    const userId = payload[issuer.userClaim ?? "sub"];
    if (!isText(userId) || typeof payload.exp !== "number") return INVALID;
    if (issuer.allowAnyUser !== true && !claimsPass(payload, issuer.require ?? [])) return NOT_ALLOWED;
    if (!this.isOwner(userId)) return NOT_ALLOWED;
    const name = payload[issuer.nameClaim ?? "name"];
    const principal: Principal = { userId, tenantId: issuer.issuer, ...(typeof name === "string" ? { name } : {}) };
    return { ok: true, principal, expiresAt: payload.exp * 1000, source: "site" };
  }

  private keySet(issuer: IssuerSettings): Promise<KeySet> {
    let found = this.keySets.get(issuer.issuer);
    if (!found) {
      found = this.createKeySet(issuer);
      this.keySets.set(issuer.issuer, found);
      found.catch(() => this.keySets.delete(issuer.issuer));
    }
    return found;
  }

  private async createKeySet(issuer: IssuerSettings): Promise<KeySet> {
    const { createRemoteJWKSet } = await loadJose();
    const address = new URL(issuer.jwksUri ?? (await this.discoverKeys(issuer.issuer)));
    // Unknown keys are refetched by `checkSite`, so the library's own refetch is turned off.
    const get = createRemoteJWKSet(address, { timeoutDuration: FETCH_TIMEOUT_MS, cooldownDuration: Infinity });
    return { get, lastForcedFetch: 0 };
  }

  /** The `jwks_uri` from the issuer's discovery document, which must name the same issuer. */
  private async discoverKeys(issuer: string): Promise<string> {
    const response = await fetch(`${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`, {
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (response.status !== 200) throw new Error("the sign-in service's discovery document could not be fetched");
    const document = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown };
    if (document.issuer !== issuer || !isText(document.jwks_uri) || !isKeyAddress(new URL(document.jwks_uri))) {
      throw new Error("the sign-in service's discovery document does not name its issuer and keys");
    }
    return document.jwks_uri;
  }
}
