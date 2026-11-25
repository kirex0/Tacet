/**
 * Headless conductor chat, for checking the loop without the TUI.
 * Each argument is one message; the next is sent once everything has gone quiet.
 *
 *   npm run chat -- "Start two workers: ..." "status?"
 *   npm run chat -- --conductor kiro --worker mock "..."
 *   npm run chat -- --worker ask "..."         no default agent: ask on a card when several are set up
 *   npm run chat -- --worker auto "..."        no default agent: Tacet picks one per task
 *   npm run chat -- --auto-answer "..."        answer every card with its first option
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
const conductorProfile = flag("conductor") ?? "kiro";
const defaultWorkerProfile = flag("worker") ?? conductorProfile;
const trustMode = (flag("trust") ?? "standard") as TrustMode;
const projectRoot = flag("cwd") ?? process.cwd();
/** --auto-answer picks the first option of every card, so card flows can be checked unattended. */
const autoAt = argv.indexOf("--auto-answer");
const autoAnswer = autoAt !== -1;
if (autoAnswer) argv.splice(autoAt, 1);
const messages = argv;
if (messages.length === 0) {
  console.error('usage: npm run chat -- [--conductor kiro] [--worker kiro] "message" ["next message" ...]');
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
  defaultWorkerProfile: defaultWorkerProfile === "ask" || defaultWorkerProfile === "auto" ? undefined : defaultWorkerProfile,
  workerMode: defaultWorkerProfile === "auto" ? "auto" : "ask",
});
await gateway.listen();

const tools = new Map<string, string>();
function print(event: GatewayEvent): void {
  switch (event.type) {
    case "chat.message":
      console.log(`\n${event.from === "human" ? "you      " : "conductor"} | ${event.text.replace(/\n/g, "\n          | ")}`);
      break;
    case "conductor.tool":
      if (tools.get(event.title) !== event.status) console.log(`          . conductor tool: ${event.title} [${event.status ?? "?"}]`);
      tools.set(event.title, event.status ?? "");
      break;
    case "conductor.state":
      if (event.state === "failed") console.log(`          ! conductor failed: ${event.error}`);
      break;
    case "worker.started":
      console.log(`          + worker ${event.worker.id} started: task ${event.worker.taskId}, ${event.worker.agent}, ${event.worker.isolated ? `branch ${event.worker.branch}` : "main checkout"}`);
      break;
    case "worker.update":
      if (event.update.kind === "tool" && event.update.title && event.update.status === "pending") {
        console.log(`          . worker ${event.workerId}: ${event.update.title}`);
      }
      break;
    case "worker.report":
      console.log(`          < worker ${event.workerId} report (${event.report.status}${event.report.structured ? "" : ", unstructured"}): ${event.report.summary.replace(/\s+/g, " ").slice(0, 200)}`);
      break;
    case "card.raised": {
      const { card } = event;
      console.log(`          ? card ${card.id} [${card.kind}] ${card.title}: ${card.body.replace(/\s+/g, " ").slice(0, 200)}`);
      card.options.forEach((option, index) => console.log(`              ${index + 1}. ${option.label}`));
      if (card.recommendation) console.log(`              recommended: ${card.recommendation}`);
      if (autoAnswer) {
        const first = card.options[0];
        void gateway.answerCard(card.id, first ? { optionId: first.id } : { text: "Use your best judgement." });
      }
      break;
    }
    case "card.resolved": {
      const { card } = event;
      const answer = card.answer ? `: ${card.answer.text ?? card.options.find((o) => o.id === card.answer?.optionId)?.label}` : "";
      console.log(`          ! card ${card.id} ${card.status}${answer}`);
      break;
    }
    case "rule.changed": {
      const shown = event.rules.map((r) => `[${r.scope}] ${r.kind === "routing" ? `route to ${[r.agent, r.model].filter(Boolean).join("/")}` : r.text}`);
      console.log(`          = rules now: ${shown.join("; ") || "none"}`);
      break;
    }
    case "question.asked":
      console.log(`          ? worker ${event.workerId} asks (${event.category}, to ${event.route}): ${event.text}`);
      break;
    case "question.answered":
      console.log(`          ! question answered by ${event.by}: ${event.answer}`);
      break;
    case "worker.ended":
      console.log(`          - worker ${event.worker.id} ${event.worker.state}${event.worker.error ? `: ${event.worker.error}` : ""}`);
      break;
  }
}
await gateway.subscribe(print);

/** Quiet means quiet for a moment: a report may be about to trigger another conductor turn. */
async function settle(): Promise<void> {
  let calm = 0;
  while (calm < 4) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    calm = gateway.isQuiet() ? calm + 1 : 0;
  }
}

console.log(`conductor: ${conductorProfile}   workers: ${defaultWorkerProfile}   trust: ${trustMode}   project: ${projectRoot}`);
for (const message of messages) {
  gateway.chat(message);
  await settle();
}
const failed = gateway.conductorState === "failed";
await gateway.shutdown();
process.exit(failed ? 1 : 0);
