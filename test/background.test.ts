/**
 * `tacet start` leaves a gateway running that other commands can find, refuse to double up on, and stop cleanly.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { findRunning, stateFile, type Running } from "../src/commands/background.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
let repo: string;

/** Runs the command line the way a checkout does, and returns what it printed and how it exited. */
async function tacet(...args: string[]): Promise<{ code: number; out: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args, "--cwd", repo], { windowsHide: true });
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-bg-"));
  execFileSync("git", ["-C", repo, "init", "-b", "main"]);
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
});
after(async () => {
  await tacet("stop");
  await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("start leaves a gateway running, a second one is refused, and stop closes it", async () => {
  const started = await tacet("start", "--conductor", "mock", "--port", "0");
  assert.equal(started.code, 0, started.out);
  assert.match(started.out, /Tacet is running in the background at http:\/\/127\.0\.0\.1:\d+ \(pid \d+\)\./);
  assert.match(started.out, /Sign in: http:\/\/127\.0\.0\.1:\d+\/auth\/[a-f0-9]+/);

  const running = (await findRunning(repo))!;
  assert.equal(running.background, true);
  const state = await fetch(`${running.url}/v1/state`, { headers: { authorization: `Bearer ${running.token}` } });
  assert.equal(state.status, 200);
  assert.equal((await fetch(`${running.url}/v1/state`)).status, 401, "the gateway still wants the token");

  const again = await tacet("start", "--conductor", "mock");
  assert.match(again.out, new RegExp(`already running for this project at ${running.url.replace(/[.]/g, "\\.")} \\(pid ${running.pid}\\)`));
  const second = await tacet("serve", "--conductor", "mock", "--port", "0");
  assert.equal(second.code, 1);
  assert.match(second.out, /already running for this project.*\n.*"tacet open".*"tacet stop"/);
  assert.match((await tacet("status")).out, new RegExp(`^Running at ${running.url.replace(/[.]/g, "\\.")} \\(pid ${running.pid}, in the background\\)\\.`));

  const stopped = await tacet("stop");
  assert.match(stopped.out, /Tacet stopped\. Workers are suspended, not lost/);
  assert.equal(existsSync(stateFile(repo)), false);
  await assert.rejects(fetch(`${running.url}/v1/state`, { signal: AbortSignal.timeout(2000) }), "nothing answers any more");
  assert.match((await tacet("status")).out, /^Not running\./);
  assert.match((await tacet("stop")).out, /Tacet is not running for this project\./);
});

test("a record left behind by a gateway that died is cleared, not believed", async () => {
  const file = stateFile(repo);
  mkdirSync(dirname(file), { recursive: true });
  const dead: Running = { pid: 2 ** 22 + 12345, url: "http://127.0.0.1:9", token: "x", startedAt: new Date().toISOString(), background: true };
  writeFileSync(file, JSON.stringify(dead));
  assert.equal(await findRunning(repo), undefined);
  assert.equal(existsSync(file), false);

  // Same for a live process id that is not a gateway: this test's own.
  writeFileSync(file, JSON.stringify({ ...dead, pid: process.pid }));
  assert.equal(await findRunning(repo), undefined);
  assert.equal(existsSync(file), false);
  assert.equal(readFileSync(join(repo, ".gitignore"), "utf8"), ".tacet/\n");
});
