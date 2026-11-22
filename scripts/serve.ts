/**
 * Runs the gateway with the web GUI and no terminal UI.
 *
 *   npm run serve
 *   npm run serve -- --conductor kiro --worker mock --port 4747
 *
 * It prints a one-time sign-in link. Stop it with Ctrl+C.
 */
import { AcpAdapter } from "../src/adapters/acp.js";
import { defaultProfiles } from "../src/config.js";
import { Gateway } from "../src/gateway.js";
import type { TrustMode } from "../src/policy/trust.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const [, value] = argv.splice(at, 2);
  return value;
};
const conductorProfile = flag("conductor") ?? "kiro";
const defaultWorkerProfile = flag("worker") ?? conductorProfile;

const gateway = new Gateway({
  auth: new LocalTokenAuth(),
  storage: new MemoryStorage(),
  runner: new LocalProcessRunner(),
  adapter: new AcpAdapter(),
  profiles: defaultProfiles,
  projectRoot: flag("cwd") ?? process.cwd(),
  trustMode: (flag("trust") ?? "standard") as TrustMode,
  conductorProfile,
  defaultWorkerProfile: defaultWorkerProfile === "ask" ? undefined : defaultWorkerProfile,
  port: Number(flag("port") ?? process.env.TACET_PORT ?? 4747),
});
await gateway.listen();

console.log(`Tacet gateway listening on ${gateway.url}`);
console.log(`conductor: ${conductorProfile}   workers: ${defaultWorkerProfile}`);
console.log(`\nOpen this one-time sign-in link in your browser:\n  ${gateway.loginLink()}\n`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await gateway.shutdown();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
