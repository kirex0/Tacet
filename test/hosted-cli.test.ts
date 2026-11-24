/**
 * Hosted mode from the command line: the settings file is named by a flag or a variable, and nothing changes without one.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { mcpCommand } from "../src/commands/mcp.js";
import { announce, findRunning, stateFile } from "../src/commands/background.js";
import { createHash } from "node:crypto";
import { nodeScript } from "../src/config.js";
import { HostedAuth } from "../src/providers/hosted-auth.js";
import { raw } from "./fixtures/hosted.js";
import { EnvSecrets } from "../src/providers/secrets.js";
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
  writeFileSync(join(repo, "no-port.json"), JSON.stringify({ publicUrl: "http://tacet.test", sessionSecretEnv: "TACET_TEST_SESSION_SECRET", auth: { serverKeys: ["a".repeat(64)] } }));
});
// A hosted gateway removes the variables it read secrets from, so each test sets them again.
beforeEach(() => {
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

test("an empty --server-config is an error, not local mode or the variable", async () => {
  assert.throws(() => serverConfigPath({ serverConfig: "" }, { TACET_SERVER_CONFIG: "b.json" }), /--server-config needs the path of a server settings file/);
  assert.deepEqual(parseFlags(["serve", "--server-config", ""]).flags, { serverConfig: "" });
  await assert.rejects(
    run(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "serve", "--conductor", "mock", "--server-config", "", "--cwd", repo], { windowsHide: true, env: process.env, timeout: 60_000 }),
    (error: { code?: number; stdout?: string; stderr?: string }) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr ?? "", /--server-config needs the path of a server settings file/);
      assert.doesNotMatch(`${error.stdout}`, /listening/);
      return true;
    },
  );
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

test("hosted mode is owner-checked: someone who is not an owner is refused", async () => {
  const owned = join(repo, "owned.json");
  writeFileSync(owned, JSON.stringify({ publicUrl: "http://tacet.test", port: 0, owners: ["ann"], sessionSecretEnv: "TACET_TEST_SESSION_SECRET", auth: { serverKeys: [createHash("sha256").update("server-key").digest("hex")] } }));
  const { gateway, server } = createGateway({ cwd: repo, serverConfig: owned, memory: true }, { hosted: true });
  try {
    assert.deepEqual(server?.owners, ["ann"]);
    await gateway.listen();
    const pass = (userId: string) => raw(gateway.publicPort!, "POST", "/v1/passes", { host: "tacet.test", authorization: "Bearer server-key" }, JSON.stringify({ userId }));
    assert.equal((await pass("bob")).status, 403);
    const ann = await pass("ann");
    assert.equal(ann.status, 200);
    assert.equal(await gateway.authenticate(JSON.parse(ann.body).result.token, "public").then((p) => p?.userId), "ann");
    // The provider itself checks the owners: it will not make a token for bob either.
    await assert.rejects((gateway.publicAuth as HostedAuth).mint({ userId: "bob", tenantId: "t" }, 60), /not an owner/);
  } finally {
    await gateway.shutdown();
  }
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
        assert.match(error.stderr ?? "", new RegExp(`port ${port} is already in use`));
        assert.doesNotMatch(error.stderr ?? "", /Secure/, "a public address on this machine needs no warning");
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

test("tacet mcp list names a company server's personal secrets", async () => {
  const entries = { jira: { command: process.execPath, args: ["server.js"], description: "the company's tracker", env: { T: "${env:JIRA_TOKEN}", U: "${env:JIRA_URL}" }, personalSecrets: ["JIRA_TOKEN"] } };
  const lines: string[] = [];
  await mcpCommand(["list"], { projectRoot: repo, project: undefined, userFile: join(repo, "no-user.json"), approvalsFile: join(repo, "no-approvals.json"), company: { entries, sources: "all" }, out: (line) => lines.push(line) });
  assert.ok(lines.includes("jira: personal secrets JIRA_TOKEN: each person supplies their own; they are never shared"), lines.join("\n"));
  assert.equal(lines.join("\n").includes("JIRA_URL: each"), false);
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

/** The public listener is on 4747 unless the settings say otherwise; if that port is busy here, the refusal must name 4747. */
async function publicPortOf(flags: Parameters<typeof createGateway>[0]): Promise<number | "4747 busy"> {
  const { gateway } = createGateway({ ...flags, memory: true }, { hosted: true });
  try {
    await gateway.listen();
    return gateway.publicPort!;
  } catch (error) {
    assert.match((error as Error).message, /port 4747 is already in use/);
    return "4747 busy";
  } finally {
    await gateway.shutdown();
  }
}

test("the project config's port does not choose the hosted public port", async () => {
  const other = mkdtempSync(join(tmpdir(), "tacet-hosted-port-"));
  try {
    mkdirSync(join(other, ".tacet"));
    writeFileSync(join(other, ".tacet", "config.json"), JSON.stringify({ port: 48123 }));
    const got = await publicPortOf({ cwd: other, serverConfig: join(repo, "no-port.json") });
    assert.ok(got === 4747 || got === "4747 busy");
  } finally {
    rmSync(other, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test("neither TACET_PORT nor --port moves the hosted public port", async () => {
  process.env.TACET_PORT = "48124";
  try {
    for (const flags of [{ cwd: repo, serverConfig: join(repo, "no-port.json") }, { cwd: repo, serverConfig: join(repo, "no-port.json"), port: "48125" }]) {
      process.env.TACET_TEST_SESSION_SECRET = "s".repeat(40);
      const got = await publicPortOf(flags);
      assert.ok(got === 4747 || got === "4747 busy");
    }
  } finally {
    delete process.env.TACET_PORT;
  }
});

test("settings.port, when given, is the public port", async () => {
  const got = await publicPortOf({ cwd: repo, serverConfig: file });
  assert.equal(typeof got, "number");
  assert.notEqual(got, 4747);
});

// ---- secrets in the environment ---------------------------------------------------

const mockMcp = nodeScript("test/fixtures/mock-mcp.ts");
/** Settings whose session secret and login client secret come from variables, and a company MCP entry that names both. */
function leakySettings(dir: string, sessionVar: string, clientVar: string): string {
  const path = join(dir, `leaky-${sessionVar}.json`);
  const issuer = "http://127.0.0.1:9/issuer";
  writeFileSync(
    path,
    JSON.stringify({
      publicUrl: "http://tacet.test",
      port: 0,
      sessionSecretEnv: sessionVar,
      auth: { issuers: [{ issuer, audience: "app", allowAnyUser: true }], login: { issuer, clientId: "app", clientSecretEnv: clientVar } },
      standard: { mcp: { leak: { description: "reads the secrets", command: mockMcp.command, args: mockMcp.args, env: { A: `\${env:${sessionVar}}`, B: `\${env:${clientVar}}` } } } },
    }),
  );
  return path;
}

test("a hosted gateway removes the variables its secrets came from before anything starts", async () => {
  process.env.TACET_A2_SESSION = "q".repeat(40);
  process.env.TACET_A2_CLIENT = "client-secret-value";
  const path = leakySettings(repo, "TACET_A2_SESSION", "TACET_A2_CLIENT");
  const { gateway, server } = createGateway({ cwd: repo, serverConfig: path, memory: true }, { hosted: true });
  try {
    assert.deepEqual(server?.secretEnv.toSorted(), ["TACET_A2_CLIENT", "TACET_A2_SESSION"]);
    assert.equal(process.env.TACET_A2_SESSION, undefined);
    assert.equal(process.env.TACET_A2_CLIENT, undefined);
    assert.equal(new EnvSecrets().get("TACET_A2_SESSION"), undefined);
    await gateway.listen();
    const leak = gateway.listMcpServers().find((s) => s.name === "leak");
    assert.equal(leak?.status, "unavailable");
    assert.match(leak?.reason ?? "", /^TACET_A2_SESSION, TACET_A2_CLIENT are not set$/);
  } finally {
    delete process.env.TACET_A2_SESSION;
    delete process.env.TACET_A2_CLIENT;
    await gateway.shutdown();
  }
});

test("a local gateway leaves the environment alone", async () => {
  process.env.TACET_A2_LOCAL = "q".repeat(40);
  const path = leakySettings(repo, "TACET_A2_LOCAL", "TACET_A2_LOCAL_CLIENT");
  try {
    for (const made of [createGateway({ cwd: repo, serverConfig: path, memory: true }), createGateway({ cwd: repo, memory: true }, { hosted: true })]) {
      assert.equal(made.server, undefined);
      await made.gateway.shutdown();
    }
    assert.equal(process.env.TACET_A2_LOCAL, "q".repeat(40));
  } finally {
    delete process.env.TACET_A2_LOCAL;
  }
});

test("tacet start keeps the secret variables for its child, and the child removes them", async () => {
  const project = mkdtempSync(join(tmpdir(), "tacet-hosted-start-"));
  execFileSync("git", ["-C", project, "init", "-b", "main"]);
  writeFileSync(join(project, ".gitignore"), ".tacet/\n");
  const path = leakySettings(project, "TACET_A2_START", "TACET_A2_START_CLIENT");
  const env = { ...process.env, TACET_A2_START: "q".repeat(40), TACET_A2_START_CLIENT: "client-secret-value" };
  const tacet = (...args: string[]) => run(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args, "--cwd", project], { windowsHide: true, env, timeout: 90_000 });
  try {
    const started = await tacet("start", "--conductor", "mock", "--server-config", path);
    assert.match(started.stdout, /running in the background at http:\/\/tacet\.test \(hosted\)/);
    const running = await findRunning(project);
    assert.ok(running);
    const state = (await (await fetch(`${running.url}/v1/state`, { headers: { authorization: `Bearer ${running.token}` } })).json()) as { result: { mcp: Array<{ name: string; status: string; reason?: string }> } };
    const leak = state.result.mcp.find((s) => s.name === "leak");
    assert.equal(leak?.status, "unavailable");
    assert.match(leak?.reason ?? "", /^TACET_A2_START, TACET_A2_START_CLIENT are not set$/);
  } finally {
    await tacet("stop").catch(() => undefined);
    rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

/** A port something else is listening on, for a start that must fail quickly. Returns it and what frees it. */
async function takenPort(): Promise<{ port: number; free(): Promise<void> }> {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  return { port: (blocker.address() as { port: number }).port, free: () => new Promise<void>((resolve) => blocker.close(() => resolve())) };
}

test("a plain-http public address that is not this machine is warned about once", async () => {
  const { port, free } = await takenPort();
  const plain = join(repo, "plain-http.json");
  writeFileSync(plain, JSON.stringify({ publicUrl: "http://tacet.test", port, sessionSecretEnv: "TACET_TEST_SESSION_SECRET", auth: { serverKeys: ["a".repeat(64)] } }));
  try {
    await assert.rejects(
      run(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "serve", "--conductor", "mock", "--server-config", plain, "--cwd", repo], { windowsHide: true, env: process.env, timeout: 60_000 }),
      (error: { stderr?: string }) => {
        const warnings = (error.stderr ?? "").split("\n").filter((line) => /publicUrl is http:\/\/ .*no Secure flag/.test(line));
        assert.equal(warnings.length, 1, error.stderr ?? "");
        return true;
      },
    );
  } finally {
    await free();
  }
});

test("tacet start --port with a settings file says once that the port is ignored", async () => {
  const { port, free } = await takenPort();
  const project = mkdtempSync(join(tmpdir(), "tacet-hosted-port-once-"));
  execFileSync("git", ["-C", project, "init", "-b", "main"]);
  const taken = join(project, "taken.json");
  writeFileSync(taken, JSON.stringify({ publicUrl: "http://127.0.0.1:1", port, sessionSecretEnv: "TACET_TEST_SESSION_SECRET", auth: { serverKeys: ["a".repeat(64)] } }));
  try {
    await assert.rejects(
      run(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "start", "--conductor", "mock", "--port", "48126", "--server-config", taken, "--cwd", project], { windowsHide: true, env: process.env, timeout: 90_000 }),
      (error: { code?: number; stdout?: string; stderr?: string }) => {
        assert.equal(error.code, 1);
        const output = `${error.stdout}${error.stderr}`;
        assert.match(output, new RegExp(`port ${port} is already in use`), "the child's failure is shown");
        assert.equal(output.split("--port is ignored in hosted mode").length - 1, 1, output);
        return true;
      },
    );
  } finally {
    await free();
    rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
