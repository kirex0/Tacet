/**
 * How the page decides what its link to the gateway is, with no DOM. An EventSource cannot say why it failed: a gateway
 * that is stopped and a sign-in the gateway no longer honours both look like "error". So when the stream errors the page
 * asks one signed-in route and reads the answer here.
 */

/** What the page shows: the stream is up, trying again, the gateway is not there, or the browser's sign-in is no good. */
export type Link = "live" | "reconnecting" | "down" | "signed-out";

/** What asking the gateway came to: it answered, it refused the sign-in (401), or nothing answered. */
export type Probe = "ok" | "unauthorized" | "unreachable";

export interface Decision {
  link: Link;
  /** The stream is closed for good (the browser does not retry after a refusal) and the gateway is back: open a new one. */
  reopen: boolean;
  /** Ask again after this many milliseconds; null when asking again cannot help. */
  retryMs: number | null;
}

const FIRST_MS = 1000;
const LONGEST_MS = 15_000;

/** A gentle backoff: 1 s, 2 s, 4 s, 8 s, then every 15 s. `attempt` counts from 1. */
export function backoffMs(attempt: number): number {
  return Math.min(LONGEST_MS, FIRST_MS * 2 ** Math.max(0, attempt - 1));
}

/**
 * `attempt` is how many probes in a row have come since the stream last worked, this one included.
 * A single miss is a blip and reads as "reconnecting"; a second says the gateway is not running.
 */
export function decide(probe: Probe, attempt: number, streamClosed: boolean): Decision {
  if (probe === "unauthorized") return { link: "signed-out", reopen: false, retryMs: null };
  if (probe === "unreachable") return { link: attempt >= 2 ? "down" : "reconnecting", reopen: false, retryMs: backoffMs(attempt) };
  // Answering and signed in: the stream comes back by itself, unless the browser gave up on it.
  return { link: "reconnecting", reopen: streamClosed, retryMs: backoffMs(attempt) };
}

/** What a failed request tells the probe. Anything but a 401 is "nothing answered": a proxy's error page is not the gateway. */
export function probeOf(failure: { status?: number } | undefined): Probe {
  return failure === undefined ? "ok" : failure.status === 401 ? "unauthorized" : "unreachable";
}

/** The line the page puts where workers are listed while the gateway is not there. */
export const DOWN_NOTE = "The gateway is not running. What is shown is as of when it stopped.";

/**
 * What to do about it. A gateway makes a new sign-in secret every time it starts, so this page cannot sign itself back in
 * after a restart: it will be told it is not signed in, and needs a new link, from `/ui` in the terminal or `tacet open`.
 */
export const DOWN_HELP = "Start it again with tacet. A restarted gateway needs a new sign-in link: type /ui in the Tacet terminal, or run tacet open in the project.";

/** Said on the "Not signed in" screen when this page had been signed in and then lost the gateway: that is a restart, the only way a local sign-in ends. */
export const RESTARTED_NOTE = "The gateway was restarted, and a restart ends every sign-in. Use a new link to get back in.";

/** True when a "signed-out" answer comes after the page had worked: the gateway was restarted rather than never signed in to. */
export const afterRestart = (link: string, hadSignIn: boolean): boolean => link === "signed-out" && hadSignIn;
