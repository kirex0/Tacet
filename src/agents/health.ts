/** Why an agent stopped being usable, read from the error it failed with. */
export type FailureKind = "login" | "limit" | "crash";

const LOGIN = /authentication required|failed to authenticate|not logged in|needs? a login|oauth|run \/login|re-?authenticate|unauthori[sz]ed|\b401\b|invalid api key/i;
const LIMIT = /usage limit|rate limit|quota|\b429\b|too many requests|overloaded|out of credits?|credit balance|(?:insufficient|not enough|no) (?:credits?|funds|balance)\b|credits? (?:is |are )?exhausted|used (?:up )?all (?:of )?your credits|payment required|spending limit|hit your limit/i;
const CRASH = /exited with code|could not start|is not installed|failed during startup|connection closed/i;

/**
 * Sorts an agent's failure message into what the human or the conductor can do about it.
 * Login is tested first: an expired login often surfaces as a closed connection, and "log in again" is the useful half.
 * Anything unrecognised is undefined, because one odd error must not take an agent out of rotation.
 */
export function classifyFailure(message: string): FailureKind | undefined {
  if (LOGIN.test(message)) return "login";
  if (LIMIT.test(message)) return "limit";
  if (CRASH.test(message)) return "crash";
  return undefined;
}

/** How long an agent is left alone after each kind of failure. A login has no expiry: it lasts until the human fixes it. */
export const TROUBLE_MS: Record<FailureKind, number | undefined> = {
  login: undefined,
  limit: 15 * 60_000,
  crash: 5 * 60_000,
};

const LONGEST_LIMIT = 4 * 60 * 60_000;

/** How long an agent at its limit is left alone after this many outages with no finished turn between them. */
export function limitWait(outages: number): number {
  return Math.min(LONGEST_LIMIT, TROUBLE_MS.limit! * 2 ** Math.max(0, outages - 1));
}
