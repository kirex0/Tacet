import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AcpAdapter } from "./adapters/acp.js";
import { detectChecks, type Check } from "./checks.js";
import { defaultProfiles } from "./config.js";
import type { AgentProfile } from "./core/types.js";
import type { RolloverConfig } from "./conductor/snapshot.js";
import type { NotifyOptions } from "./notify.js";
import { defaultApprovalsFile, defaultUserMcpFile, type McpServerConfig } from "./mcp/registry.js";
import { Gateway, type Budget, type PullRequestOptions, type ReviewPolicy, type Watch } from "./gateway.js";
import type { TrustMode } from "./policy/trust.js";
import { LocalTokenAuth } from "./providers/auth.js";
import { LocalProcessRunner } from "./providers/runner.js";
import { appearancePath, ThemeStore } from "./theme/store.js";
import { SqliteStorage } from "./providers/sqlite.js";
import { MemoryStorage, type StorageProvider } from "./providers/storage.js";

/** The project's `.tacet/config.json`. Every field is optional; flags on the command line win. */
export interface ProjectConfig {
  conductor?: string;
  /** Agent profile for workers, "ask" to be asked on a card when several are set up, or "auto" to let the conductor and Tacet choose per task. */
  worker?: string;
  trust?: TrustMode;
  /** Model the conductor runs on: an id the agent offers, or a loose name such as "sonnet". Default: the agent's own. */
  conductorModel?: string;
  /** Names for models, such as { "fast": "haiku" }. Used anywhere a model is named. */
  modelAliases?: Record<string, string>;
  port?: number;
  maxWorkers?: number;
  alwaysHuman?: string[];
  budget?: Budget;
  /**
   * Commands the gateway runs on a worker's branch before its "done" is believed.
   * Left out: detected from package.json scripts (typecheck, lint, test). An empty list turns checking off.
   */
  checks?: Check[];
  /** How long one check may run, in seconds. Default 600. */
  checkTimeoutSeconds?: number;
  /** How many times failing checks are sent back to the worker before the failure is reported. Default 1. */
  maxFixRounds?: number;
  /**
   * When a running worker counts as stuck: the same tool call `repeatLimit` times in a row (default 6),
   * nothing produced for `silentMinutes` (default 15), or one turn longer than `maxTurnMinutes` (default 60).
   * A limit of 0 turns that test off.
   */
  watch?: Watch;
  /**
   * When the conductor's session is replaced by a fresh one while it is idle: after `turns` turns (default 40) or when
   * `contextPercent` of the agent's context window is in use (default 70), once `idleMinutes` (default 20) have passed
   * since its last turn. A limit of 0 turns that test off; turns and contextPercent both 0 turn rollover off.
   */
  conductorRollover?: Partial<RolloverConfig>;
  /**
   * Independent review of finished work. mode "optional" (default): the conductor asks for one when it judges
   * the work needs it. "required": nothing is merged without an approving review. "off": no reviews.
   * agent: the profile that reviews. Default: the same agent as the worker under review.
   * model: the model reviewers run on. Default: the worker default.
   */
  review?: ReviewPolicy;
  /**
   * Pull requests. remote: where integration branches are pushed (default "origin").
   * base: the branch they are opened against (default: the repository's default branch).
   * pollSeconds: how often an open pull request is read (default 60).
   */
  pullRequests?: PullRequestOptions;
  /**
   * Post a message to a webhook when a card has gone unanswered: Slack, Discord, ntfy or plain JSON.
   * The address can be given in the TACET_NOTIFY_URL environment variable instead of here.
   */
  notify?: NotifyOptions;
  /** Extra agent profiles, or replacements for built-in ones of the same name. */
  profiles?: AgentProfile[];
  /**
   * MCP servers Tacet runs for its agents, by name. Each needs a description and either a command or a url.
   * Servers declared here need the human's approval before they start; see the README.
   */
  mcp?: Record<string, McpServerConfig>;
}

export const configPath = (projectRoot: string) => join(projectRoot, ".tacet", "config.json");
export const databasePath = (projectRoot: string) => join(projectRoot, ".tacet", "local", "tacet.db");

export function loadConfig(projectRoot: string): ProjectConfig {
  const file = configPath(projectRoot);
  if (!existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("it must contain a JSON object");
    return parsed as ProjectConfig;
  } catch (error) {
    throw new Error(`could not read ${file}: ${(error as Error).message}`);
  }
}

/** Built-in profiles, with the project's own added or substituted by name. */
export function mergeProfiles(custom: AgentProfile[] = []): AgentProfile[] {
  const names = new Set(custom.map((p) => p.name));
  return [...defaultProfiles.filter((p) => !names.has(p.name)), ...custom];
}

export interface Flags {
  conductor?: string;
  worker?: string;
  trust?: string;
  conductorModel?: string;
  cwd?: string;
  port?: string;
  /** Keep nothing on disk. For tests and throwaway runs. */
  memory?: boolean;
  /** Set on the process `tacet start` leaves running. */
  detached?: boolean;
}

const camel = (name: string) => name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** Pulls `--name value` pairs and bare `--memory` out of argv, leaving the positional arguments. */
export function parseFlags(argv: string[]): { flags: Flags; rest: string[] } {
  const flags: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--memory") flags.memory = true;
    else if (arg === "--detached") flags.detached = true;
    else if (/^--(conductor|worker|trust|cwd|port|conductor-model)$/.test(arg) && argv[i + 1] !== undefined) flags[camel(arg.slice(2))] = argv[++i]!;
    else rest.push(arg);
  }
  return { flags: flags as Flags, rest };
}

export interface Resolved {
  projectRoot: string;
  conductor: string;
  /** Undefined means no fixed agent: ask the human, or let Tacet pick, as workerMode says. */
  worker: string | undefined;
  workerMode: "auto" | "ask" | "fixed";
  workerLabel: string;
  trust: TrustMode;
  profiles: AgentProfile[];
  config: ProjectConfig;
}

export function resolveSettings(flags: Flags): Resolved {
  const projectRoot = flags.cwd ?? process.cwd();
  const config = loadConfig(projectRoot);
  const conductor = flags.conductor ?? config.conductor ?? "kiro";
  const workerSetting = flags.worker ?? config.worker ?? conductor;
  return {
    projectRoot,
    conductor,
    worker: workerSetting === "ask" || workerSetting === "auto" ? undefined : workerSetting,
    workerMode: workerSetting === "auto" ? "auto" : workerSetting === "ask" ? "ask" : "fixed",
    workerLabel: workerSetting,
    trust: (flags.trust ?? config.trust ?? "standard") as TrustMode,
    profiles: mergeProfiles(config.profiles),
    config,
  };
}

/** Builds the gateway the way every command line entry point does: local providers, project config, then flags. */
export function createGateway(flags: Flags): { gateway: Gateway; settings: Resolved; token: string } {
  const settings = resolveSettings(flags);
  const { config } = settings;
  const storage: StorageProvider = flags.memory ? new MemoryStorage() : new SqliteStorage(databasePath(settings.projectRoot));
  const auth = new LocalTokenAuth();
  const themes = new ThemeStore({
    projectDir: join(settings.projectRoot, ".tacet", "themes"),
    // A throwaway run starts from the saved look but must not write the human's saved choices.
    appearanceFile: appearancePath(),
    readOnly: flags.memory === true,
    watch: true,
  });
  const gateway = new Gateway({
    themes,
    auth,
    storage,
    runner: new LocalProcessRunner(),
    adapter: new AcpAdapter(),
    profiles: settings.profiles,
    projectRoot: settings.projectRoot,
    trustMode: settings.trust,
    conductorProfile: settings.conductor,
    defaultWorkerProfile: settings.worker,
    workerMode: settings.workerMode === "auto" ? "auto" : "ask",
    conductorModel: flags.conductorModel ?? config.conductorModel,
    modelAliases: config.modelAliases,
    // Not set for --memory: a throwaway run must not write the project's config.
    configFile: flags.memory ? undefined : configPath(settings.projectRoot),
    port: Number(flags.port ?? process.env.TACET_PORT ?? config.port ?? 4747),
    maxWorkers: config.maxWorkers,
    alwaysHuman: config.alwaysHuman,
    budget: config.budget,
    checks: config.checks ?? detectChecks(settings.projectRoot),
    checkTimeoutMs: config.checkTimeoutSeconds ? config.checkTimeoutSeconds * 1000 : undefined,
    maxFixRounds: config.maxFixRounds,
    watch: config.watch,
    conductorRollover: config.conductorRollover,
    review: config.review,
    pr: config.pullRequests,
    mcp: config.mcp,
    userMcpFile: defaultUserMcpFile(),
    mcpApprovalsFile: defaultApprovalsFile(),
    // An address in the environment is enough to turn notifications on.
    notify: config.notify ?? (process.env.TACET_NOTIFY_URL ? {} : undefined),
  });
  return { gateway, settings, token: auth.token };
}
