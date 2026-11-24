/**
 * Hosted mode from the command line: the settings file is named by a flag or a variable, and nothing changes without one.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { mcpCommand } from "../src/commands/mcp.js";
import { announce, findRunning, stateFile } from "../src/commands/background.js";
import { createGateway, parseFlags, serverConfigPath } from "../src/settings.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
let repo: string;
let file: string;

before(() => {
  repo = mkdtempSync(join(tmpdir(), "tacet-hosted-cli-"));
  execFileSync("git", ["-C", repo, "init", "-b", "main"]);
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  file = join(repo, "server.json");
  writeFileSync(file, JSON.stringify({ publicUrl: "http://tacet.test", port: 0, sessionSecretEnv: "TACET_TEST_SESSION_SECRET", auth: { serverKeys: ["a".repeat(64)] } }));
  process.env.TACET_TEST_SESSION_SECRET = "s".repeat(40);
});
after(() => {
  delete process.env.TACET_TEST_SESSION_SECRET;
  rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("the flag wins over the variable, and neither means local", () => {
  assert.equal(serverConfigPath({ serverConfig: "a.json" }, { TACET_SERVER_CONFIG: "b.json" }), "a.json");
  assert.equal(serverConfigPath({}, { TACET_SERVER_CONFIG: "b.json" }), "b.json");
  assert.equal(serverConfigPath({}, {}), undefined);
});

test("--server-config is parsed", () => {
  assert.deepEqual(parseFlags(["serve", "--server-config", "x.json"]), { flags: { serverConfig: "x.json" }, rest: ["serve"] });
});

test("a hosted gateway is found by the same-machine commands, through its loopback address", async () => {
  const { gateway, token, server } = createGateway({ cwd: repo, serverConfig: file, memory: true }, { hosted: true });
  assert.ok(server);
  await gateway.listen();
  const withdraw = announce(repo, { pid: process.pid, url: gateway.url, publicUrl: server.publicUrl, token, startedAt: new Date().toISOString(), background: false });
  try {
    const running = await findRunning(repo);
    assert.equal(running?.publicUrl, "http://tacet.test");
    assert.equal(new URL(running!.url).hostname, "127.0.0.1");
    assert.equal(gateway.publicUrl, "http://tacet.test");
    assert.ok(gateway.publicAuth);
  } finally {
    withdraw();
    await gateway.shutdown();
  }
});

test("hosted mode is owner-checked: the sign-in provider is built with the owners", async () => {
  const owned = join(repo, "owned.json");
  writeFileSync(owned, JSON.stringify({ publicUrl: "http://tacet.test", port: 0, owners: ["ann"], sessionSecretEnv: "TACET_TEST_SESSION_SECRET", auth: { serverKeys: ["a".repeat(64)] } }));
  const { gateway, server } = createGateway({ cwd: repo, serverConfig: owned, memory: true }, { hosted: true });
  assert.deepEqual(server?.owners, ["ann"]);
  assert.deepEqual((gateway.publicAuth as unknown as { owners?: string[] }).owners, ["ann"]);
  await gateway.shutdown();
});

test("broken server settings stop the start and leave no record", async () => {
  assert.throws(() => createGateway({ cwd: repo, serverConfig: join(repo, "absent.json") }, { hosted: true }), /could not use server settings/);
  assert.equal(existsSync(stateFile(repo)), false);
});

test("the terminal UI's gateway stays local even when settings are named", async () => {
  const { server, gateway } = createGateway({ cwd: repo, serverConfig: file, memory: true });
  assert.equal(server, undefined);
  assert.equal(gateway.publicUrl, undefined);
  return gateway.shutdown();
});

test("without a settings file a hosted-capable start is local", async () => {
  const { server, gateway } = createGateway({ cwd: repo, memory: true }, { hosted: true });
  assert.equal(server, undefined);
  assert.equal(gateway.publicUrl, undefined);
  return gateway.shutdown();
});

test("a taken public port stops tacet serve and leaves no record", async () => {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const port = (blocker.address() as { port: number }).port;
  const taken = join(repo, "taken.json");
  writeFileSync(taken, JSON.stringify({ publicUrl: "http://127.0.0.1:1", port, sessionSecretEnv: "TACET_TEST_SESSION_SECRET", auth: { serverKeys: ["a".repeat(64)] } }));
  try {
    await assert.rejects(
      run(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "serve", "--conductor", "mock", "--server-config", taken, "--cwd", repo], { windowsHide: true, env: process.env, timeout: 60_000 }),
      (error: { code?: number; stdout?: string; stderr?: string }) => {
        assert.notEqual(error.code, 0);
        assert.doesNotMatch(`${error.stdout}${error.stderr}`, /Open this one-time sign-in link/);
        return true;
      },
    );
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
  assert.equal(existsSync(stateFile(repo)), false);
});

test("a settings error on the command line is printed and exits 1", async () => {
  await assert.rejects(
    run(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "serve", "--conductor", "mock", "--server-config", join(repo, "absent.json"), "--cwd", repo], { windowsHide: true, env: process.env, timeout: 60_000 }),
    (error: { code?: number; stderr?: string }) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr ?? "", /could not use server settings/);
      return true;
    },
  );
});

test("tacet mcp list shows the company's servers only when the company layer is passed", async () => {
  const entries = { corp: { command: process.execPath, args: ["server.js"], description: "the company's server" } };
  const base = { projectRoot: repo, project: undefined, userFile: join(repo, "no-user.json"), approvalsFile: join(repo, "no-approvals.json") };
  const lines: string[] = [];
  await mcpCommand(["list"], { ...base, company: { entries, sources: "all" }, out: (line) => lines.push(line) });
  assert.match(lines.join("\n"), /corp\s.*company/i);
  const local: string[] = [];
  await mcpCommand(["list"], { ...base, out: (line) => local.push(line) });
  assert.doesNotMatch(local.join("\n"), /corp/);
});
