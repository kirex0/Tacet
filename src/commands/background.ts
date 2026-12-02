import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mkdirLocal } from "../git/local-dir.js";

/** What a running gateway leaves on disk so other `tacet` commands in the same project can find it. */
export interface Running {
  pid: number;
  url: string;
  /** Hosted mode only: the address people outside this machine use. `url` stays the loopback address. */
  publicUrl?: string;
  /** The local session token. It sits beside the database it protects, readable by the same user only. */
  token: string;
  startedAt: string;
  background: boolean;
  /** Whether the gateway has its own conductor. A record without it is from before headless mode: native. */
  mode?: "native" | "headless";
  /** Headless only: the idle shutdown it was started with, so a second bridge can say when its own differs. */
  idleMinutes?: number;
}

export const stateFile = (projectRoot: string) => join(projectRoot, ".tacet", "local", "gateway.json");
export const logFile = (projectRoot: string) => join(projectRoot, ".tacet", "local", "gateway.log");

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

async function call(running: Running, method: "GET" | "POST", path: string): Promise<unknown> {
  const response = await fetch(`${running.url}/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${running.token}`, "content-type": "application/json" },
    body: method === "POST" ? "{}" : undefined,
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`the gateway answered ${response.status}`);
  return ((await response.json()) as { result: unknown }).result;
}

/** The gateway already serving this project, if there is one. A file left by a crashed gateway is removed. */
export async function findRunning(projectRoot: string): Promise<Running | undefined> {
  const file = stateFile(projectRoot);
  if (!existsSync(file)) return undefined;
  try {
    const running = JSON.parse(readFileSync(file, "utf8")) as Running;
    if (alive(running.pid)) {
      await call(running, "GET", "/state");
      return running;
    }
  } catch {
    // unreadable, or nothing answers at that address
  }
  rmSync(file, { force: true });
  return undefined;
}

/** Called by a gateway once it is listening. Returns the function that withdraws the record on exit. */
export function announce(projectRoot: string, running: Running): () => void {
  const file = stateFile(projectRoot);
  mkdirLocal(dirname(file));
  writeFileSync(file, `${JSON.stringify(running, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return () => {
    try {
      if ((JSON.parse(readFileSync(file, "utf8")) as Running).pid === running.pid) rmSync(file, { force: true });
    } catch {
      // already gone
    }
  };
}

export const signInLink = async (running: Running): Promise<string> => ((await call(running, "POST", "/login-link")) as { url: string }).url;

export type Ensured = { ok: true; running: Running; started: boolean } | { ok: false; reason: string };

/** The end of the gateway's log, for saying why it did not start. */
function logTail(projectRoot: string): string {
  try {
    return readFileSync(logFile(projectRoot), "utf8").trim().split("\n").slice(-12).join("\n");
  } catch {
    return "";
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Makes sure a gateway is serving this project, starting a detached one when none is. It never writes to stdout and never
 * asks for a sign-in link, so a stdio MCP bridge can use it. `extraFlags` follow the flags every background start has.
 */
export async function ensureBackground(projectRoot: string, extraFlags: string[]): Promise<Ensured> {
  const existing = await findRunning(projectRoot);
  if (existing) return { ok: true, running: existing, started: false };
  const log = logFile(projectRoot);
  mkdirLocal(dirname(log));

  // Only one starter at a time. Two gateways that both pass "is one running?" before either has announced would share one database.
  const lock = join(dirname(log), "gateway.lock");
  for (let waited = 0; ; waited += 200) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    try {
      // A starter that died holding the lock must not block everyone after it.
      if (Date.now() - statSync(lock).mtimeMs > 60_000) rmSync(lock, { force: true });
    } catch {
      // released in the meantime
    }
    const winner = await findRunning(projectRoot).catch(() => undefined);
    if (winner) return { ok: true, running: winner, started: false };
    if (waited >= 50_000) return { ok: false, reason: `another start has held ${lock} for too long; remove the file if no tacet process is starting` };
    await pause(200);
  }
  try {
    const again = await findRunning(projectRoot);
    if (again) return { ok: true, running: again, started: false };
    return await spawnGateway(projectRoot, log, extraFlags);
  } finally {
    rmSync(lock, { force: true });
  }
}

async function spawnGateway(projectRoot: string, log: string, extraFlags: string[]): Promise<Ensured> {
  const out = openSync(log, "a");
  // The same Node, the same loader flags and the same entry point as this process, so a checkout and an install both work.
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, "serve", "--detached", "--cwd", projectRoot, ...extraFlags], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  closeSync(out);

  let exited: number | null | undefined;
  child.once("exit", (code) => (exited = code));
  for (let waited = 0; waited < 45_000; waited += 250) {
    await pause(250);
    if (exited !== undefined) break;
    const running = await findRunning(projectRoot).catch(() => undefined);
    if (running && running.pid === child.pid) return { ok: true, running, started: true };
  }
  // A child that lost a race to another starter exits non-zero while the winner comes up. Look once more.
  if (exited !== 0 && exited !== undefined) {
    const winner = await findRunning(projectRoot).catch(() => undefined);
    if (winner) return { ok: true, running: winner, started: false };
  }
  return { ok: false, reason: `the background gateway did not start${exited !== undefined ? ` (it exited with code ${exited})` : " within 45 seconds"}. The end of its log:\n${logTail(projectRoot)}` };
}

/** Starts a gateway that outlives this terminal. Resolves once it is listening. */
export async function startBackground(projectRoot: string, passThrough: string[]): Promise<number> {
  const existing = await findRunning(projectRoot);
  if (existing) {
    console.log(`Tacet is already running for this project at ${existing.url} (pid ${existing.pid}).`);
    if (existing.publicUrl) console.log(`It is hosted at ${existing.publicUrl}.`);
    else console.log(`Sign in: ${await signInLink(existing)}`);
    return 0;
  }
  const result = await ensureBackground(projectRoot, passThrough);
  if (!result.ok) {
    console.error(`tacet: ${result.reason}`);
    return 1;
  }
  const { running } = result;
  console.log(`Tacet is running in the background at ${running.publicUrl ? `${running.publicUrl} (hosted)` : running.url} (pid ${running.pid}).`);
  // Hosted mode signs people in at its public address; no local link is made.
  if (!running.publicUrl) console.log(`Sign in: ${await signInLink(running)}`);
  console.log(`\nIt keeps working after you close this terminal. Stop it with: tacet stop\nLog: ${logFile(projectRoot)}`);
  return 0;
}

/** Asks the running gateway to close its agent sessions and exit, and waits until it has. */
export async function stopBackground(projectRoot: string): Promise<number> {
  const running = await findRunning(projectRoot);
  if (!running) {
    console.log("Tacet is not running for this project.");
    return 0;
  }
  await call(running, "POST", "/shutdown").catch(() => {});
  for (let waited = 0; waited < 20_000 && alive(running.pid); waited += 200) await new Promise((resolve) => setTimeout(resolve, 200));
  if (alive(running.pid)) {
    // It did not close in time. Workers are stored as they go, so nothing they reported is lost.
    try {
      process.kill(running.pid);
    } catch {
      // gone in the meantime
    }
  }
  rmSync(stateFile(projectRoot), { force: true });
  console.log("Tacet stopped. Workers are suspended, not lost: they are picked up again the next time it starts.");
  return 0;
}
