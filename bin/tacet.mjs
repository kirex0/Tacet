#!/usr/bin/env node
// Runs the TypeScript entry point through tsx until the package ships compiled JavaScript.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const loader = import.meta.resolve("tsx");
const child = spawn(process.execPath, ["--import", loader, entry, ...process.argv.slice(2)], { stdio: "inherit" });
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
// Let the child handle Ctrl+C so it can close agent sessions cleanly.
process.on("SIGINT", () => {});
