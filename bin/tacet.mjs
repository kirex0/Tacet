#!/usr/bin/env node
// An installed package runs its compiled JavaScript. A checkout runs the TypeScript source through tsx,
// so changes take effect without a build.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
if (!existsSync(source)) {
  await import("../dist/cli.js");
} else {
  const loader = import.meta.resolve("tsx");
  const child = spawn(process.execPath, ["--import", loader, source, ...process.argv.slice(2)], { stdio: "inherit" });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  // Let the child handle Ctrl+C so it can close agent sessions cleanly.
  process.on("SIGINT", () => {});
}
