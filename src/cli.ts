/**
 * Tacet terminal UI.
 *
 *   npm start                                   conductor and workers on Kiro
 *   npm start -- --conductor kiro --worker mock
 *   npm start -- "first message"                send a message on start
 */
import { spawn } from "node:child_process";
import { render } from "ink";
import { createElement } from "react";
import { AcpAdapter } from "./adapters/acp.js";
import { defaultProfiles } from "./config.js";
import { Gateway } from "./gateway.js";
import type { TrustMode } from "./policy/trust.js";
import { LocalTokenAuth } from "./providers/auth.js";
import { LocalProcessRunner } from "./providers/runner.js";
import { MemoryStorage } from "./providers/storage.js";
import { App } from "./tui/app.js";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const [, value] = argv.splice(at, 2);
  return value;
};
const conductorProfile = flag("conductor") ?? "kiro";
const defaultWorkerProfile = flag("worker") ?? conductorProfile;
const trustMode = (flag("trust") ?? "standard") as TrustMode;
const projectRoot = flag("cwd") ?? process.cwd();
const port = Number(flag("port") ?? process.env.TACET_PORT ?? 4747);

function openUrl(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  spawn(command as string, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref();
}

if (!process.stdin.isTTY) {
  console.error("tacet: the terminal UI needs an interactive terminal. For scripted use, run: npm run chat -- \"message\"");
  process.exit(2);
}

const gateway = new Gateway({
  auth: new LocalTokenAuth(),
  storage: new MemoryStorage(),
  runner: new LocalProcessRunner(),
  adapter: new AcpAdapter(),
  profiles: defaultProfiles,
  projectRoot,
  trustMode,
  conductorProfile,
  defaultWorkerProfile: defaultWorkerProfile === "ask" ? undefined : defaultWorkerProfile,
  port,
});
await gateway.listen();

const app = render(
  createElement(App, {
    gateway,
    title: `Tacet · conductor ${conductorProfile} · workers ${defaultWorkerProfile} · ${projectRoot}`,
    initialMessages: argv,
    openUrl,
  }),
  { exitOnCtrlC: false },
);
await app.waitUntilExit();
process.exit(0);
