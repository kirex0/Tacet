import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckResult } from "./core/types.js";

/** A command the project uses to prove work is sound: a type check, a linter, a test run. */
export interface Check {
  name: string;
  command: string;
}

const OUTPUT_KEPT = 4000;

/**
 * Runs one check in a directory and reports what actually happened.
 * The command comes from the project's own configuration, never from an agent.
 */
export function runCheck(check: Check, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<CheckResult> {
  return new Promise((resolve) => {
    const began = Date.now();
    let output = "";
    let timedOut = false;
    const child = spawn(check.command, { cwd, shell: true, windowsHide: true, env: { ...process.env, CI: "1", FORCE_COLOR: "0" } });
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_KEPT * 4);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);

    const kill = () => {
      // The command runs through a shell, so the shell's children have to go too.
      if (process.platform === "win32" && child.pid) spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true }).on("error", () => {});
      else child.kill("SIGKILL");
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    timer.unref();
    signal?.addEventListener("abort", kill, { once: true });

    const done = (exitCode: number | null) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      // Colour codes and carriage returns make a log unreadable once it is quoted to an agent.
      const clean = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "").trim();
      resolve({
        name: check.name,
        command: check.command,
        passed: exitCode === 0 && !timedOut && !signal?.aborted,
        exitCode,
        seconds: Math.round((Date.now() - began) / 100) / 10,
        output: clean.slice(-OUTPUT_KEPT),
        timedOut: timedOut || undefined,
      });
    };
    child.once("error", (error) => {
      output += `\n${error.message}`;
      done(null);
    });
    child.once("exit", (code) => done(code));
  });
}

/**
 * The checks a project most likely wants, read from its package.json scripts.
 * Used only when the project's config does not list any; an empty list in config turns checks off.
 */
export function detectChecks(projectRoot: string): Check[] {
  const file = join(projectRoot, "package.json");
  if (!existsSync(file)) return [];
  try {
    const scripts = (JSON.parse(readFileSync(file, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
    return ["typecheck", "lint", "test"]
      .filter((name) => typeof scripts[name] === "string" && !/no test specified/.test(scripts[name]!))
      .map((name) => ({ name, command: name === "test" ? "npm test" : `npm run ${name}` }));
  } catch {
    return [];
  }
}
