/**
 * The `tacet` command.
 *
 *   tacet                    terminal UI, with the web GUI available through /ui
 *   tacet serve              gateway and web GUI, no terminal UI
 *   tacet init [--force]     detect agents and write .tacet/config.json
 *   tacet doctor             check that each agent starts and can open a session
 *   tacet status             what the last run left: workers and open cards
 *
 * Flags: --conductor <profile>  --worker <profile|ask>  --trust <ask|standard|trust>
 *        --cwd <project>  --port <n>  --memory (keep nothing on disk)
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { Card, WorkerInfo } from "./core/types.js";
import { SqliteStorage } from "./providers/sqlite.js";
import { createGateway, databasePath, parseFlags, resolveSettings } from "./settings.js";

const { flags, rest } = parseFlags(process.argv.slice(2));
const COMMANDS = ["serve", "init", "doctor", "status", "help"];
const command = COMMANDS.includes(rest[0] ?? "") ? rest.shift()! : "tui";

function openUrl(url: string): void {
  const [program, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  spawn(program as string, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref();
}

async function main(): Promise<number> {
  switch (command) {
    case "help":
      console.log("Usage: tacet [serve | init | doctor | status] [--conductor p] [--worker p|ask] [--trust mode] [--cwd dir] [--port n] [--memory]");
      return 0;

    case "init": {
      const { init } = await import("./commands/init.js");
      return init(flags.cwd ?? process.cwd(), rest.includes("--force"));
    }

    case "doctor": {
      const { doctor } = await import("./commands/doctor.js");
      const settings = resolveSettings(flags);
      return doctor(settings.profiles, [settings.conductor, ...(settings.worker ? [settings.worker] : [])]);
    }

    case "status": {
      const file = databasePath(flags.cwd ?? process.cwd());
      if (!existsSync(file)) {
        console.log("Tacet has not run in this project yet.");
        return 0;
      }
      const storage = new SqliteStorage(file);
      const workers = (await storage.list<{ info: WorkerInfo }>("workers")).map((w) => w.info);
      const cards = (await storage.list<{ card: Card }>("cards")).map((c) => c.card).filter((c) => c.status === "open");
      await storage.close();
      const open = workers.filter((w) => w.state !== "stopped" && w.state !== "failed");
      console.log(`${open.length} open worker(s), ${workers.length - open.length} closed, ${cards.length} open card(s).`);
      for (const w of open) {
        console.log(`  ${w.id}  ${w.state.padEnd(8)} ${w.taskId}  (${w.agent}, ${w.turns} turn(s))${w.lastReport ? `  last report: ${w.lastReport.status}` : ""}`);
      }
      for (const c of cards) console.log(`  card ${c.id}  ${c.title}`);
      if (open.length > 0) console.log("\nStart tacet to pick these up again.");
      return 0;
    }

    case "serve": {
      const { gateway, settings } = createGateway(flags);
      await gateway.listen();
      console.log(`Tacet gateway listening on ${gateway.url}`);
      console.log(`conductor: ${settings.conductor}   workers: ${settings.workerLabel}   project: ${settings.projectRoot}`);
      console.log(`\nOpen this one-time sign-in link in your browser:\n  ${gateway.loginLink()}\n`);
      await new Promise<void>((resolve) => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
      });
      await gateway.shutdown();
      return 0;
    }

    default: {
      if (!process.stdin.isTTY) {
        console.error('tacet: the terminal UI needs an interactive terminal. Use "tacet serve" for the web GUI, or "npm run chat" for scripted use.');
        return 2;
      }
      const [{ render }, { createElement }, { App }] = await Promise.all([import("ink"), import("react"), import("./tui/app.js")]);
      const { gateway, settings } = createGateway(flags);
      await gateway.listen();
      const app = render(
        createElement(App, {
          gateway,
          title: `Tacet · conductor ${settings.conductor} · workers ${settings.workerLabel} · ${settings.projectRoot}`,
          initialMessages: rest,
          openUrl,
        }),
        { exitOnCtrlC: false },
      );
      await app.waitUntilExit();
      return 0;
    }
  }
}

try {
  process.exit(await main());
} catch (error) {
  console.error(`tacet: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
