import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { detectChecks } from "../checks.js";
import { configPath, mergeProfiles, type ProjectConfig } from "../settings.js";
import { checkAgents, noAgentsFoundMessage } from "./doctor.js";

async function choose(question: string, options: string[]): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      console.log(`\n${question}`);
      options.forEach((option, index) => console.log(`  ${index + 1}. ${option}`));
      const picked = options[Number((await prompt.question("> ")).trim()) - 1];
      if (picked) return picked;
      console.log(`Enter a number from 1 to ${options.length}.`);
    }
  } finally {
    prompt.close();
  }
}

/** Detects the agents on this machine and writes `.tacet/config.json`. Asks only when there is a real choice. */
export async function init(projectRoot: string, force: boolean, profiles = mergeProfiles()): Promise<number> {
  const file = configPath(projectRoot);
  if (existsSync(file) && !force) {
    console.log(`${file} already exists. Use --force to write a new one.`);
    return 1;
  }
  console.log("Looking for coding agents on this machine (no prompts are sent)...");
  const checks = (await checkAgents(profiles)).filter((c) => c.status !== "not-installed");
  const ready = checks.filter((c) => c.status === "ok").map((c) => c.profile);
  for (const check of checks) console.log(`  ${check.profile.padEnd(12)} ${check.status === "ok" ? "ready" : check.status.replace("-", " ")}`);

  if (checks.length === 0) {
    console.log(`\n${noAgentsFoundMessage(profiles)}`);
    return 1;
  }
  if (ready.length === 0) {
    console.log("\nNo agent is ready. Install or log in to one, then run this again. `tacet doctor` shows what each one needs.");
    return 1;
  }

  let conductor = ready[0]!;
  let worker = ready[0]!;
  if (ready.length > 1) {
    if (process.stdin.isTTY) {
      conductor = await choose("Several agents are ready. Which one should be the conductor you chat with?", ready);
      const each = "Ask me each time (and let me make it a rule)";
      const auto = "auto (the conductor chooses an agent per task)";
      const picked = await choose("Which agent should do the work by default?", [...ready, auto, each]);
      worker = picked === each ? "ask" : picked === auto ? "auto" : picked;
    } else {
      // Nobody to ask: keep the first as conductor and leave the worker choice to a card.
      worker = "ask";
    }
  }

  // Written out so the commands Tacet will run are visible and editable, not implied.
  const projectChecks = detectChecks(projectRoot);
  const config: ProjectConfig = { conductor, worker, trust: "standard", checks: projectChecks };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");

  // Local state (database, worktrees) must not be committed; the config and rules may be.
  const ignore = join(projectRoot, ".gitignore");
  const ignored = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
  if (!/^\.tacet\/local\/?$/m.test(ignored)) {
    writeFileSync(ignore, `${ignored}${ignored && !ignored.endsWith("\n") ? "\n" : ""}.tacet/local/\n`, "utf8");
    console.log("\nAdded .tacet/local/ to .gitignore.");
  }
  console.log(`\nWrote ${file}`);
  console.log(`  conductor: ${conductor}\n  workers:   ${worker === "ask" ? "ask on a card each time" : worker === "auto" ? "auto (the conductor chooses an agent per task)" : worker}`);
  console.log(
    projectChecks.length
      ? `  checks:    ${projectChecks.map((c) => c.command).join(", ")} (run on a worker's branch before its "done" is believed)`
      : '  checks:    none found. Add "checks" to the config so finished work is verified.',
  );
  console.log("\nStart with: tacet");
  return 0;
}
