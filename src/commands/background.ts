import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
  mkdirSync(dirname(file), { recursive: true });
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

/** Starts a gateway that outlives this terminal. Resolves once it is listening. */
export async function startBackground(projectRoot: string, passThrough: string[]): Promise<number> {
  const existing = await findRunning(projectRoot);
  if (existing) {
    console.log(`Tacet is already running for this project at ${existing.url} (pid ${existing.pid}).`);
    if (existing.publicUrl) console.log(`It is hosted at ${existing.publicUrl}.`);
    else console.log(`Sign in: ${await signInLink(existing)}`);
    return 0;
  }
  const log = logFile(projectRoot);
  mkdirSync(dirname(log), { recursive: true });
  const out = openSync(log, "a");
  // The same Node, the same loader flags and the same entry point as this process, so a checkout and an install both work.
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, "serve", "--detached", "--cwd", projectRoot, ...passThrough], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
  });
  child.unref();

  let exited: number | null | undefined;
  child.once("exit", (code) => (exited = code));
  for (let waited = 0; waited < 45_000; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (exited !== undefined) break;
    const running = await findRunning(projectRoot).catch(() => undefined);
    if (running && running.pid === child.pid) {
      console.log(`Tacet is running in the background at ${running.publicUrl ? `${running.publicUrl} (hosted)` : running.url} (pid ${running.pid}).`);
      // Hosted mode signs people in at its public address; no local link is made.
      if (!running.publicUrl) console.log(`Sign in: ${await signInLink(running)}`);
      console.log(`\nIt keeps working after you close this terminal. Stop it with: tacet stop\nLog: ${log}`);
      return 0;
    }
  }
  console.error(`tacet: the background gateway did not start${exited !== undefined ? ` (it exited with code ${exited})` : " within 45 seconds"}. The end of its log:`);
  try {
    console.error(readFileSync(log, "utf8").trim().split("\n").slice(-12).join("\n"));
  } catch {
    // no log was written
  }
  return 1;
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
