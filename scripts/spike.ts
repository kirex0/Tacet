/**
 * M0 spike: start one worker per named profile, in parallel, and print their updates live.
 *
 *   npm run spike                                  two mock workers
 *   npm run spike -- claude-code kiro              one Claude Code and one Kiro CLI worker
 *   npm run spike -- mock claude-code --brief "List the files here and stop."
 *   npm run spike -- mock --trust ask
 *   npm run spike -- claude-code --verbose         also print the agent's own stderr log
 */
import { AcpAdapter } from "../src/adapters/acp.js";
import { defaultProfiles } from "../src/config.js";
import type { GatewayEvent } from "../src/core/types.js";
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
const verboseAt = argv.indexOf("--verbose");
const verbose = verboseAt !== -1;
if (verbose) argv.splice(verboseAt, 1);
const brief = flag("brief") ?? "Say in one sentence what kind of project this folder holds, then stop.";
const trustMode = (flag("trust") ?? "standard") as TrustMode;
const cwd = flag("cwd") ?? process.cwd();
const profiles = argv.length > 0 ? argv : ["mock", "mock"];

const gateway = new Gateway({
  auth: new LocalTokenAuth(),
  storage: new MemoryStorage(),
  runner: new LocalProcessRunner(),
  adapter: new AcpAdapter(),
  profiles: defaultProfiles,
  projectRoot: cwd,
  trustMode,
});

const labels = new Map<string, string>();
const textBuffers = new Map<string, string>();
const toolTitles = new Map<string, string>();
const lastToolLine = new Map<string, string>();
const label = (workerId: string) => (labels.get(workerId) ?? workerId).padEnd(16);
const line = (workerId: string, text: string) => console.log(`${label(workerId)} ${text}`);

/** Streamed text arrives in fragments; print whole lines, and flush the rest when something else happens. */
function flushText(workerId: string): void {
  const pending = textBuffers.get(workerId);
  if (pending?.trim()) line(workerId, `says   ${pending.trim()}`);
  textBuffers.delete(workerId);
}

function print(event: GatewayEvent): void {
  switch (event.type) {
    case "worker.started":
      line(event.worker.id, `start  session ${event.worker.sessionId}`);
      break;
    case "worker.update": {
      const { update, workerId } = event;
      if (update.kind === "text") {
        const parts = ((textBuffers.get(workerId) ?? "") + update.text).split("\n");
        textBuffers.set(workerId, parts.pop() ?? "");
        for (const part of parts) if (part.trim()) line(workerId, `says   ${part.trim()}`);
        break;
      }
      flushText(workerId);
      if (update.kind === "tool") {
        // Later updates for a tool call often omit the title, so remember it from the first one.
        if (update.title) toolTitles.set(update.toolCallId, update.title);
        const title = toolTitles.get(update.toolCallId) ?? update.toolCallId.slice(0, 8);
        const shown = `${title} [${update.status ?? "?"}]`;
        if (lastToolLine.get(update.toolCallId) !== shown) line(workerId, `tool   ${shown}`);
        lastToolLine.set(update.toolCallId, shown);
      } else if (update.kind === "plan") line(workerId, `plan   ${update.entries.map((e) => `${e.content} (${e.status})`).join("; ")}`);
      else if (update.kind === "other" && verbose) line(workerId, `other  ${update.name}`);
      break;
    }
    case "worker.permission":
      flushText(event.workerId);
      line(event.workerId, `perm   ${event.request.title ?? event.request.toolCallId} -> ${event.decision.outcome} (${event.decision.reason})`);
      break;
    case "card.raised": {
      // The spike has nobody to answer cards, so it declines them.
      const { card } = event;
      const decline = card.options.find((o) => /reject/i.test(o.id + o.label)) ?? card.options.at(-1);
      line(card.workerId ?? "", `card   ${card.body} -> declined`);
      if (decline) void gateway.answerCard(card.id, { optionId: decline.id });
      break;
    }
    case "worker.log":
      if (verbose) line(event.workerId, `stderr ${event.line}`);
      break;
    case "worker.turn_ended":
      flushText(event.worker.id);
      line(event.worker.id, `turn   ended (${event.worker.stopReason})`);
      break;
    case "worker.ended":
      flushText(event.worker.id);
      if (event.worker.state === "failed") line(event.worker.id, `end    failed: ${event.worker.error}`);
      break;
  }
}

await gateway.subscribe(print);

console.log(`brief: ${brief}\ncwd:   ${cwd}\ntrust: ${trustMode}\n`);
const started = await Promise.all(
  profiles.map(async (profile, index) => {
    const worker = await gateway.startWorker({ taskId: "SPIKE-1", profile, brief, cwd, rawBrief: true });
    labels.set(worker.id, `${profile}#${index + 1}`);
    return worker;
  }),
);
console.log(`started ${started.length} worker(s): ${started.map((w) => `${w.profile}/${w.id}`).join(", ")}\n`);

while (!gateway.isQuiet()) await new Promise((resolve) => setTimeout(resolve, 200));

const final = await gateway.listWorkers();
const finished = (w: (typeof final)[number]) => w.state === "idle" && w.stopReason === "end_turn";
await gateway.shutdown();
console.log("\nresult:");
for (const worker of final) console.log(`  ${labels.get(worker.id)}  ${finished(worker) ? "done" : `failed  (${worker.error ?? worker.stopReason})`}`);
process.exit(final.every(finished) ? 0 : 1);
