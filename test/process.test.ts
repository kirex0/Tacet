import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  killAllTrackedChildren,
  killProcessTree,
  quoteForCmd,
  resolveWindowsCommand,
  spawnShellCommand,
  unwrapNpmCmdShim,
} from "../src/core/process.js";
import { LocalProcessRunner } from "../src/providers/runner.js";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(predicate(), `condition not met within ${timeoutMs}ms`);
}

test("killProcessTree kills a shell and its long-lived grandchild", async () => {
  const dir = makeTempDir("tacet-proc-tree-");
  const parentScript = join(dir, "parent.mjs");
  writeFileSync(
    parentScript,
    [
      'import { spawn } from "node:child_process";',
      'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });',
      'console.log("GRANDCHILD:" + child.pid);',
      "setTimeout(() => {}, 60000);",
    ].join("\n"),
  );

  const shellChild = spawnShellCommand(`"${process.execPath}" "${parentScript}"`, { cwd: dir });
  assert.ok(shellChild.pid, "shell child should have a pid");

  let grandchildPid: number | undefined;
  let stdout = "";
  shellChild.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
    const match = stdout.match(/GRANDCHILD:(\d+)/);
    if (match?.[1]) grandchildPid = Number(match[1]);
  });

  await waitUntil(() => grandchildPid !== undefined);
  assert.ok(isAlive(shellChild.pid), "shell parent should be alive before kill");
  assert.ok(isAlive(grandchildPid!), "grandchild should be alive before kill");

  killProcessTree(shellChild.pid);

  await waitUntil(() => !isAlive(shellChild.pid!) && !isAlive(grandchildPid!), 5000);
  assert.equal(isAlive(shellChild.pid), false);
  assert.equal(isAlive(grandchildPid!), false);
});

test("killAllTrackedChildren terminates tracked shell children", async () => {
  const dir = makeTempDir("tacet-proc-track-");
  const child = spawnShellCommand(`"${process.execPath}" -e "setTimeout(() => {}, 60000)"`, { cwd: dir });
  assert.ok(child.pid);
  assert.ok(isAlive(child.pid));

  killAllTrackedChildren();
  await waitUntil(() => !isAlive(child.pid!), 5000);
  assert.equal(isAlive(child.pid), false);
});

test("quoteForCmd rejects CR, LF, and NUL and escapes metacharacters", () => {
  assert.throws(() => quoteForCmd("a\rb"));
  assert.throws(() => quoteForCmd("a\nb"));
  assert.throws(() => quoteForCmd("a\0b"));
  assert.equal(quoteForCmd(""), '""');
  assert.equal(quoteForCmd("hello world"), '"hello world"');
  assert.equal(quoteForCmd("%PATH%"), '""^%"PATH"^%""');
  assert.equal(quoteForCmd('a"b'), '"a""b"');
  assert.equal(quoteForCmd("trailing\\"), '"trailing\\\\"');
});

test("resolveWindowsCommand prefers PATHEXT over extensionless npm POSIX shims", () => {
  const dir = makeTempDir("tacet-win-resolve-");
  writeFileSync(join(dir, "mytool"), "#!/bin/sh\necho posix\n");
  writeFileSync(join(dir, "mytool.cmd"), "@echo off\r\n");

  const resolved = resolveWindowsCommand("mytool", { PATH: dir, PATHEXT: ".com;.exe;.bat;.cmd" }, dir); // Lower case, as the file is: other systems tell the two apart.
  assert.equal(resolved?.toLowerCase(), join(dir, "mytool.cmd").toLowerCase());
});

test("unwrapNpmCmdShim extracts script path from modern and legacy npm shims", () => {
  const dir = makeTempDir("tacet-npm-shim-");
  const pkgDir = join(dir, "node_modules", "demo-cli");
  mkdirSync(pkgDir, { recursive: true });
  const scriptPath = join(pkgDir, "cli.js");
  writeFileSync(scriptPath, "console.log('ok');\n");

  const modernShim = join(dir, "modern.cmd");
  writeFileSync(
    modernShim,
    `@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\demo-cli\\cli.js" %*\r\n`,
  );
  assert.equal(unwrapNpmCmdShim(modernShim), scriptPath);

  const legacyShim = join(dir, "legacy.cmd");
  writeFileSync(legacyShim, `@IF EXIST "%~dp0\\node.exe" (\r\n  node  "%~dp0\\node_modules\\demo-cli\\cli.js" %*\r\n)\r\n`);
  assert.equal(unwrapNpmCmdShim(legacyShim), scriptPath);
});

test("LocalProcessRunner handles npm .cmd shims and custom .cmd escaping", async () => {
  const dir = makeTempDir("tacet-runner-");
  const runner = new LocalProcessRunner();

  if (process.platform === "win32") {
    const pkgDir = join(dir, "node_modules", "echo-cli");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, "cli.js"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
    writeFileSync(
      join(dir, "echo-npm.cmd"),
      `@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\echo-cli\\cli.js" %*\r\n`,
    );

    const npmProc = await runner.start({
      command: "echo-npm",
      args: ["hello world", "a&calc", "%PATH%"],
      cwd: dir,
      env: { PATH: `${dir};${process.env.PATH ?? ""}` },
    });
    const npmOut = await new Response(npmProc.stdout).text();
    const npmExit = await npmProc.exited;
    assert.equal(npmExit.code, 0);
    assert.deepEqual(JSON.parse(npmOut.trim()), ["hello world", "a&calc", "%PATH%"]);

    writeFileSync(
      join(dir, "custom.cmd"),
      `@echo off\r\n"${process.execPath}" -e "console.log(JSON.stringify(process.argv.slice(1)))" %*\r\n`,
    );
    const customProc = await runner.start({
      command: join(dir, "custom.cmd"),
      args: ["hello world", 'a"b', "%PATH%", "a&calc", "trailing\\"],
      cwd: dir,
    });
    const customOut = await new Response(customProc.stdout).text();
    const customExit = await customProc.exited;
    assert.equal(customExit.code, 0);
    assert.deepEqual(JSON.parse(customOut.trim()), ["hello world", 'a"b', "%PATH%", "a&calc", "trailing\\"]);

    await assert.rejects(() =>
      runner.start({ command: join(dir, "custom.cmd"), args: ["bad\narg"], cwd: dir }),
    );
  } else {
    const script = join(dir, "echo.sh");
    writeFileSync(script, '#!/bin/sh\nprintf "%s\\n" "$1"\n');
    chmodSync(script, 0o755);
    const proc = await runner.start({ command: script, args: ["ok"], cwd: dir });
    const out = await new Response(proc.stdout).text();
    const exit = await proc.exited;
    assert.equal(exit.code, 0);
    assert.equal(out.trim(), "ok");
  }
});
