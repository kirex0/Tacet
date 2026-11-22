/**
 * Tacet terminal UI.
 *
 *   npm start                                   conductor and workers on Kiro
 *   npm start -- --conductor kiro --worker mock
 *   npm start -- "first message"                send a message on start
 */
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
});
await gateway.listen();

const app = render(
  createElement(App, {
    gateway,
    title: `Tacet · conductor ${conductorProfile} · workers ${defaultWorkerProfile} · ${projectRoot}`,
    initialMessages: argv,
  }),
  { exitOnCtrlC: false },
);
await app.waitUntilExit();
process.exit(0);
