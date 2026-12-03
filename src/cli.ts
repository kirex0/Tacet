/**
 * The `tacet` command.
 *
 *   tacet                    terminal UI, with the web GUI available through /ui
 *   tacet serve              gateway and web GUI, no terminal UI
 *   tacet start              the same, left running in the background
 *   tacet stop               stop the background gateway; workers are suspended, not lost
 *   tacet open               open the web GUI of the gateway running for this project
 *   tacet init [--force]     detect agents and write .tacet/config.json
 *   tacet doctor [--prompt] [agent...]
 *                            check that each agent starts and can open a session; --prompt also asks each one a small question
 *   tacet mcp list           the MCP servers declared for this project, and where
 *   tacet mcp test <name>    start one server and list its tools
 *   tacet theme list|check|new|preview   tools for writing your own themes
 *   tacet status             what the last run left: workers and open cards
 *   tacet cleanup [--dry-run] [--force]
 *                            remove finished worktrees whose commits are already merged into HEAD
 *
 * Flags: --conductor <profile>  --worker <profile|ask|auto>  --trust <ask|standard|trust>
 *        --conductor-model <name>
 *        --cwd <project>  --port <n>  --memory (keep nothing on disk)
 *        --server-config <file>  hosted mode for serve and start (or TACET_SERVER_CONFIG)
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { announce, findRunning, signInLink, startBackground, stopBackground } from "./commands/background.js";
import { version } from "./config.js";
import { killAllTrackedChildren } from "./core/process.js";
import type { Card, WorkerInfo } from "./core/types.js";
import type { McpSources } from "./mcp/registry.js";
import type { Gateway } from "./gateway.js";
import { SqliteStorage } from "./providers/sqlite.js";
import { detectCapabilities, motionSignals, queryBackground } from "./theme/detect.js";
import { createGateway, databasePath, parseFlags, resolveSettings, serverConfigPath } from "./settings.js";
import { loadServerSettings, plainHttpWarning } from "./server/settings.js";

const { flags, rest } = parseFlags(process.argv.slice(2));
const COMMANDS = ["serve", "start", "stop", "open", "init", "doctor", "mcp", "theme", "status", "cleanup", "help", "version"];
const first = rest[0] === "--help" || rest[0] === "-h" ? "help" : rest[0] === "--version" || rest[0] === "-v" ? "version" : rest[0];
const command = COMMANDS.includes(first ?? "") ? (rest.shift(), first!) : "tui";
const projectRoot = flags.cwd ?? process.cwd();

/** Two gateways on one project would both write its database and both run its workers. */
async function refuseIfRunning(): Promise<boolean> {
  if (flags.memory) return false;
  const running = await findRunning(projectRoot);
  if (!running) return false;
  console.error(`tacet: Tacet is already running for this project at ${running.url} (pid ${running.pid}).`);
  console.error('Open its web GUI with "tacet open", or stop it with "tacet stop".');
  return true;
}

/** In hosted mode the public port comes from the server settings, so a port flag would mislead. */
function noteIgnoredPort(): void {
  if (flags.port !== undefined && serverConfigPath(flags)) console.error("tacet: --port is ignored in hosted mode; the port comes from the server settings (port, default 4747).");
}

/** The company layer for `mcp` and `doctor`, when a server settings file is named. Without one they stay as they were. */
function companyLayer(): { entries: Record<string, unknown>; sources: McpSources } | undefined {
  const file = serverConfigPath(flags);
  if (!file) return undefined;
  const server = loadServerSettings(file);
  return { entries: server.standardMcp, sources: server.mcpSources };
}

/** Records the listening gateway for other commands to find, and returns what undoes that. */
function register(gateway: Gateway, token: string, background: boolean): () => void {
  if (flags.memory) return () => {};
  return announce(projectRoot, { pid: process.pid, mode: gateway.isHeadless ? "headless" : "native", ...(gateway.isHeadless && flags.idleMinutes !== undefined ? { idleMinutes: Number(flags.idleMinutes) } : {}), url: gateway.url, ...(gateway.publicUrl ? { publicUrl: gateway.publicUrl } : {}), token, startedAt: new Date().toISOString(), background });
}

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
      console.log(`Tacet ${version}

Usage: tacet [command] [flags]

  tacet            terminal UI
  tacet serve      gateway and web GUI in this terminal
  tacet start      gateway and web GUI in the background
  tacet stop       stop the background gateway
  tacet open       open the web GUI of the running gateway
  tacet status     what is running, and what the last run left
  tacet init [--force]
                   detect agents and write .tacet/config.json; --force overwrites
  tacet help, version
                   this summary, and the installed version
  tacet doctor [agent...]
                   check coding agents and MCP servers; name an agent to include its status if missing
  tacet doctor --prompt [agent...]
                   also send each agent, or the ones named, one small prompt, and report whether it answers and how fast (one small request each)
  tacet mcp list   MCP servers and where they are declared
  tacet mcp test <name>
                   start one MCP server and list its tools
  tacet theme list|check <file>|new <id>|preview <id|file>
                   list themes, or help write your own
  tacet cleanup [--dry-run] [--force]
                   remove finished worktrees whose commits are already in HEAD

Flags: --conductor <profile>  --worker <profile|ask|auto>  --trust <ask|standard|trust>
       --conductor-model <name>
       --cwd <project>  --port <n>  --memory
       --server-config <file>  hosted mode for serve and start (or TACET_SERVER_CONFIG)`);
      return 0;

    case "version":
      console.log(version);
      return 0;

    case "start": {
      const file = serverConfigPath(flags);
      // In hosted mode the port flag is ignored; it is said here, once, and not passed on to say again.
      const passThrough = (["conductor", "worker", "trust", ...(file ? [] : ["port" as const]), "conductorModel", "serverConfig", "idleMinutes"] as const).map((name) => [name, name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)] as const).flatMap(([name, flag]) => (flags[name] ? [`--${flag}`, flags[name]!] : []));
      if (flags.headless) passThrough.unshift("--headless");
      // A settings error is better met here, in the terminal, than in the log of a process that exits.
      const warning = file ? plainHttpWarning(loadServerSettings(file)) : undefined;
      noteIgnoredPort();
      if (warning) console.error(warning);
      return startBackground(projectRoot, passThrough);
    }

    case "stop":
      return stopBackground(projectRoot);

    case "open": {
      const running = await findRunning(projectRoot);
      if (!running) {
        console.error('tacet: Tacet is not running for this project. Start it with "tacet start".');
        return 1;
      }
      if (running.publicUrl) {
        console.log(`Tacet is hosted at ${running.publicUrl}. Sign in there; no local sign-in link is made.`);
        return 0;
      }
      const link = await signInLink(running);
      openUrl(link);
      console.log(`Opening ${link}`);
      return 0;
    }

    case "init": {
      const { init } = await import("./commands/init.js");
      return init(flags.cwd ?? process.cwd(), rest.includes("--force"));
    }

    case "doctor": {
      const { doctor } = await import("./commands/doctor.js");
      const settings = resolveSettings(flags);
      const requested = rest.filter((arg) => !arg.startsWith("--"));
      const prompt = rest.includes("--prompt") ? { agents: requested } : undefined;
      const needed = [
        ...(flags.conductor || settings.config.conductor ? [settings.conductor] : []),
        ...((flags.worker || settings.config.worker) && settings.worker ? [settings.worker] : []),
      ];
      return doctor(settings.profiles, needed, { projectRoot: settings.projectRoot, project: settings.config.mcp, company: companyLayer() }, prompt, requested);
    }

    case "mcp": {
      if (rest[0] === "serve") return (await import("./mcp/headless.js")).serveHeadless(flags, rest.slice(1));
      const { mcpCommand } = await import("./commands/mcp.js");
      const settings = resolveSettings(flags);
      return mcpCommand(rest, { projectRoot: settings.projectRoot, project: settings.config.mcp, company: companyLayer() });
    }

    case "theme": {
      const { runThemeCommand } = await import("./commands/theme.js");
      return runThemeCommand(rest, { out: (line) => console.log(line), cwd: projectRoot });
    }

    case "cleanup": {
      const { cleanupCommand } = await import("./commands/cleanup.js");
      return cleanupCommand(rest, { projectRoot });
    }

    case "status": {
      const file = databasePath(flags.cwd ?? process.cwd());
      if (!existsSync(file)) {
        console.log("Tacet has not run in this project yet.");
        return 0;
      }
      const running = await findRunning(projectRoot);
      console.log(running ? `Running at ${running.url} (pid ${running.pid}${running.background ? ", in the background" : ""}).` : "Not running.");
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
      if (open.length > 0 && !running) console.log("\nStart tacet to pick these up again.");
      return 0;
    }

    case "serve": {
      if (await refuseIfRunning()) return 1;
      noteIgnoredPort();
      const { gateway, settings, token, server } = createGateway(flags, { hosted: true });
      // A background gateway's start already warned in the terminal.
      const warning = server && !flags.detached ? plainHttpWarning(server) : undefined;
      if (warning) console.error(warning);
      await gateway.listen();
      const withdraw = register(gateway, token, Boolean(flags.detached));
      console.log(server ? `Tacet gateway listening on ${server.publicUrl} (hosted)` : `Tacet gateway listening on ${gateway.url}`);
      console.log(`conductor: ${gateway.isHeadless ? "none (headless)" : settings.conductor}   workers: ${settings.workerLabel}   project: ${settings.projectRoot}`);
      // Hosted mode signs people in through its own address; a one-time local link would be a second way in.
      if (!server) console.log(`\nOpen this one-time sign-in link in your browser:\n  ${gateway.loginLink()}\n`);
      await new Promise<void>((resolve) => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
        gateway.onShutdownRequest = resolve;
      });
      withdraw();
      await gateway.shutdown();
      killAllTrackedChildren();
      return 0;
    }

    default: {
      if (!process.stdin.isTTY) {
        console.error('tacet: the terminal UI needs an interactive terminal. Use "tacet serve" for the web GUI, or "npm run chat" for scripted use.');
        return 2;
      }
      const [{ render }, { createElement }, { App }] = await Promise.all([import("ink"), import("react"), import("./tui/app.js")]);
      if (await refuseIfRunning()) return 1;
      if (serverConfigPath(flags)) console.error('tacet: server settings are ignored by the terminal UI; use "tacet serve" for hosted mode.');
      const { gateway, settings, token } = createGateway(flags);
      await gateway.listen();
      const withdraw = register(gateway, token, false);
      // Asked before Ink takes over stdin, so the terminal's answer is not read as typing.
      const caps = detectCapabilities(process.env, process.platform);
      const background = await queryBackground(process.stdin, process.stdout, process.env);
      const signals = motionSignals(process.env);
      const app = render(
        createElement(App, {
          gateway,
          title: `Tacet · conductor ${settings.conductor} · workers ${settings.workerLabel} · ${settings.projectRoot}`,
          initialMessages: rest,
          openUrl,
          caps,
          background,
          signals,
        }),
        { exitOnCtrlC: false, incrementalRendering: true, maxFps: 15 },
      );
      await app.waitUntilExit();
      withdraw();
      killAllTrackedChildren();
      return 0;
    }
  }
}

try {
  const code = await main();
  // Commands that only talked to a running gateway end by themselves once their connections close.
  // Forcing the exit while those are still closing trips an assertion in Node on Windows.
  if (["start", "stop", "open", "status", "mcp", "theme"].includes(command)) process.exitCode = code;
  else process.exit(code);
} catch (error) {
  console.error(`tacet: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
