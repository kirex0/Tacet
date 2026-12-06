/**
 * The list of MCP servers Tacet runs for its agents: where they are declared, whether they are valid,
 * whether the human has approved a project's servers, and how `${env:NAME}` is expanded.
 *
 * Nothing here starts a process. Expanded values exist only inside `expandLaunch`'s result and
 * must never be copied into a listing, an event or a message: use its `scrub` for any text that
 * came from outside.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface McpToolRules {
  allow?: string[];
  card?: string[];
  deny?: string[];
  /** Tool-name globs the human vouches for as read-only, for servers that annotate nothing. */
  readOnly?: string[];
}

/** One entry of the `mcp` object, in the project's config or the user's file. */
export interface McpServerConfig {
  /** One line. All the conductor sees of the server. */
  description: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** Default "gateway". */
  runs?: "gateway" | "agent";
  /** Who may be given it. Default ["worker"]. */
  roles?: Array<"conductor" | "worker">;
  /** When it is given without being asked for. */
  attach?: "always" | { tags: string[] };
  tools?: McpToolRules;
  /** Calls running at once on this server. Left out: no limit. */
  concurrency?: number;
  /** How long one call may run. Default 120. */
  timeoutSeconds?: number;
  enabled?: boolean;
  /** Names from this entry's ${env:...} references that must come from the person, never a shared value. */
  personalSecrets?: string[];
}

/** Where an entry was declared: the deployer's server settings, the project's config or the person's own file. */
export type McpSource = "company" | "project" | "user";

/** Which declarations a hosted server lets through: everything, the company's and the project's, or the company's alone. */
export type McpSources = "all" | "company-and-project" | "company-only";

export interface McpDeclaration {
  name: string;
  source: McpSource;
  /** Set when the entry is valid. */
  config?: McpServerConfig;
  /** Set when it is not: what is wrong, written for the human who has to fix the file. */
  problem?: string;
  /** Shown even for an invalid entry when the file gave a usable one. */
  description: string;
  /** Set when the entry may not run, whatever its own validity. */
  blocked?: "overridden" | "not_allowed";
}

/** What a blocked declaration's listing says instead of a status of its own. */
export const BLOCKED_REASONS: Record<NonNullable<McpDeclaration["blocked"]>, string> = {
  overridden: "the company's server of the same name is used instead",
  not_allowed: "this deployment only runs MCP servers the company set up",
};

/** The names of the servers Tacet gives its own sessions. The gateway registers them and the permission rules recognise them by these. */
export const CONDUCTOR_SERVER = "tacet-conductor";
export const WORKER_SERVER = "tacet-worker";
/** The tools the "tacet-worker" server offers; src/mcp/server.ts registers exactly these for the worker role (test/pass2-fixes.test.ts checks). */
export const WORKER_TOOLS = ["ask", "lesson", "rule_read", "artifact", "report"];
export const RESERVED_MCP_NAMES = [WORKER_SERVER, CONDUCTOR_SERVER];
export const MCP_NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;

const FIELDS = ["description", "command", "args", "env", "url", "headers", "runs", "roles", "attach", "tools", "concurrency", "timeoutSeconds", "enabled", "personalSecrets"];
const RULE_LISTS = ["allow", "card", "deny", "readOnly"];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");
const isStringMap = (value: unknown): value is Record<string, string> => isObject(value) && Object.values(value).every((v) => typeof v === "string");

/**
 * Checks one entry. The message names the field and the rule it broke, and never repeats a value
 * from the entry: values may hold secrets.
 */
export function validateMcpEntry(name: string, raw: unknown): { config: McpServerConfig } | { problem: string } {
  const bad = (field: string, rule: string) => ({ problem: `${name}: ${field} ${rule}` });
  if (!MCP_NAME.test(name)) return { problem: `${name}: the name must be lowercase letters, digits and hyphens, start with a letter or digit, and be at most 31 characters` };
  if (RESERVED_MCP_NAMES.includes(name)) return { problem: `${name}: this name is reserved for Tacet's own server; choose another` };
  if (!isObject(raw)) return bad("the entry", "must be an object");
  const unknown = Object.keys(raw).find((key) => !FIELDS.includes(key));
  if (unknown) return bad(`"${unknown}"`, `is not a field of an MCP server (known: ${FIELDS.join(", ")})`);

  if (typeof raw.description !== "string" || !raw.description.trim()) return bad("description", "is required: one line saying what the server is for, which is all the conductor sees of it");
  const hasCommand = raw.command !== undefined;
  const hasUrl = raw.url !== undefined;
  if (hasCommand === hasUrl) return bad("command and url", hasCommand ? "cannot both be set: a server is either a program or a remote address" : "need exactly one: command for a program, url for a remote server");
  if (hasCommand) {
    if (typeof raw.command !== "string" || !raw.command.trim()) return bad("command", "must be a non-empty string");
    if (raw.args !== undefined && !isStringList(raw.args)) return bad("args", "must be a list of strings");
    if (raw.env !== undefined && !isStringMap(raw.env)) return bad("env", "must be an object whose values are strings");
    if (raw.headers !== undefined) return bad("headers", "only applies to a server with a url");
  } else {
    if (typeof raw.url !== "string" || !/^https?:\/\/\S+$/i.test(raw.url)) return bad("url", "must be an http:// or https:// address");
    if (raw.headers !== undefined && !isStringMap(raw.headers)) return bad("headers", "must be an object whose values are strings");
    if (raw.args !== undefined) return bad("args", "only applies to a server with a command");
    if (raw.env !== undefined) return bad("env", "only applies to a server with a command");
  }
  if (raw.runs !== undefined && raw.runs !== "gateway" && raw.runs !== "agent") return bad("runs", 'must be "gateway" or "agent"');
  if (raw.roles !== undefined && (!Array.isArray(raw.roles) || raw.roles.length === 0 || !raw.roles.every((r) => r === "conductor" || r === "worker"))) {
    return bad("roles", 'must be a non-empty list of "conductor" and/or "worker"');
  }
  if (raw.attach !== undefined && raw.attach !== "always") {
    const tags = isObject(raw.attach) ? raw.attach.tags : undefined;
    if (!isObject(raw.attach) || Object.keys(raw.attach).some((k) => k !== "tags") || !isStringList(tags) || tags.length === 0) {
      return bad("attach", 'must be "always" or { "tags": ["..."] } with at least one tag');
    }
  }
  if (raw.tools !== undefined) {
    if (!isObject(raw.tools)) return bad("tools", "must be an object with allow, card, deny and readOnly lists");
    for (const [key, list] of Object.entries(raw.tools)) {
      if (!RULE_LISTS.includes(key)) return bad(`tools.${key}`, `is not a rule list (known: ${RULE_LISTS.join(", ")})`);
      if (!isStringList(list) || list.some((g) => !g.trim())) return bad(`tools.${key}`, "must be a list of non-empty tool-name patterns, such as [\"get_*\"]");
    }
  }
  if (raw.concurrency !== undefined && (typeof raw.concurrency !== "number" || !Number.isInteger(raw.concurrency) || raw.concurrency < 1)) {
    return bad("concurrency", "must be a whole number of 1 or more");
  }
  if (raw.timeoutSeconds !== undefined && (typeof raw.timeoutSeconds !== "number" || !Number.isFinite(raw.timeoutSeconds) || raw.timeoutSeconds <= 0)) {
    return bad("timeoutSeconds", "must be a number of seconds greater than 0");
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") return bad("enabled", "must be true or false");
  if (raw.personalSecrets !== undefined) {
    if (!isStringList(raw.personalSecrets)) return bad("personalSecrets", "must be a list of names");
    const reads = envReferences(raw as unknown as McpServerConfig);
    if (raw.personalSecrets.some((name) => !reads.includes(name))) return bad("personalSecrets", "may only name variables the entry reads through ${env:NAME}");
  }
  return { config: raw as unknown as McpServerConfig };
}

/** The user file's default place. */
export const defaultUserMcpFile = () => join(homedir(), ".tacet", "mcp.json");
export const defaultApprovalsFile = () => join(homedir(), ".tacet", "approved-mcp.json");

export interface McpDeclarations {
  declarations: McpDeclaration[];
  /** Problems with a file as a whole. Tacet still starts without it. */
  fileProblems: string[];
}

const SOURCE_ORDER: McpSource[] = ["company", "project", "user"];

/**
 * Reads the user file, the project's entries and, when given, the company's, and returns every
 * declaration. Without the company's, a project entry replaces a user entry of the same name, valid
 * or not. A company entry is kept beside any project or user entry of its name, which is marked
 * `blocked: "overridden"`; `sources` marks the declarations a deployment does not let run.
 */
export function loadMcpDeclarations(project: unknown, userFile: string, company?: { entries: Record<string, unknown>; sources: McpSources }): McpDeclarations {
  const fileProblems: string[] = [];
  const byName = new Map<string, McpDeclaration>();
  const companyByName = new Map<string, McpDeclaration>();

  const read = (name: string, raw: unknown, source: McpSource): McpDeclaration => {
    const checked = validateMcpEntry(name, raw);
    const description = isObject(raw) && typeof raw.description === "string" ? raw.description.trim() : "";
    return "config" in checked ? { name, source, config: checked.config, description } : { name, source, problem: checked.problem, description };
  };
  const take = (entries: Record<string, unknown>, source: McpSource) => {
    for (const [name, raw] of Object.entries(entries)) byName.set(name, read(name, raw, source));
  };

  if (existsSync(userFile)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(userFile, "utf8"));
      if (!isObject(parsed)) throw new Error("it must contain a JSON object of servers by name");
      take(parsed, "user");
    } catch (error) {
      fileProblems.push(`could not read ${userFile}: ${(error as Error).message}`);
    }
  }
  // A user entry the project replaces is kept only when the company's replaces both, so it can be listed as overridden.
  const replaced: McpDeclaration[] = [];
  if (project !== undefined) {
    if (isObject(project)) {
      for (const [name, raw] of Object.entries(project)) {
        const before = byName.get(name);
        if (before && company && Object.hasOwn(company.entries, name)) replaced.push(before);
        byName.set(name, read(name, raw, "project"));
      }
    } else fileProblems.push('"mcp" in .tacet/config.json must be an object of servers by name');
  }
  if (company) for (const [name, raw] of Object.entries(company.entries)) companyByName.set(name, read(name, raw, "company"));

  const declarations = [...companyByName.values()];
  for (const declaration of [...byName.values(), ...replaced]) {
    if (companyByName.has(declaration.name)) declaration.blocked = "overridden";
    else if (company?.sources === "company-only" || (company?.sources === "company-and-project" && declaration.source === "user")) declaration.blocked = "not_allowed";
    declarations.push(declaration);
  }
  declarations.sort((a, b) => a.name.localeCompare(b.name) || SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source));
  return { declarations, fileProblems };
}

// ---- environment variables ------------------------------------------------

const REFERENCE = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Every string of an entry that may hold a `${env:NAME}`. */
function templates(config: McpServerConfig): string[] {
  return [config.command, ...(config.args ?? []), ...Object.values(config.env ?? {}), config.url, ...Object.values(config.headers ?? {})].filter((v): v is string => typeof v === "string");
}

/** Names of the environment variables the entry reads. Names only. */
export function envReferences(config: McpServerConfig): string[] {
  const names = new Set<string>();
  for (const text of templates(config)) for (const match of text.matchAll(REFERENCE)) names.add(match[1]!);
  return [...names];
}

export function missingEnv(config: McpServerConfig, env: NodeJS.ProcessEnv = process.env): string[] {
  return envReferences(config).filter((name) => env[name] === undefined);
}

export type McpLaunch = { kind: "stdio"; command: string; args: string[]; env: Record<string, string> } | { kind: "remote"; url: string; headers: Record<string, string> };

/** Values shorter than this are not hidden in messages: they would garble text and are not worth hiding. */
const SCRUB_FROM = 4;

/**
 * Fills in `${env:NAME}`. This is the only place values are expanded, and it runs only when a
 * server is about to be started or connected. `scrub` puts the placeholders back in any text
 * that might quote what was expanded, such as an error from the operating system.
 */
export function expandLaunch(config: McpServerConfig, env: NodeJS.ProcessEnv = process.env): { ok: true; launch: McpLaunch; scrub: (text: string) => string } | { ok: false; reason: string } {
  const missing = missingEnv(config, env);
  if (missing.length > 0) return { ok: false, reason: missing.length === 1 ? `${missing[0]} is not set` : `${missing.join(", ")} are not set` };
  const used = new Map<string, string>();
  const fill = (text: string) =>
    text.replace(REFERENCE, (_, name: string) => {
      const value = env[name]!;
      if (value.length >= SCRUB_FROM) used.set(value, name);
      return value;
    });
  const map = (values: Record<string, string> | undefined) => Object.fromEntries(Object.entries(values ?? {}).map(([k, v]) => [k, fill(v)]));
  const launch: McpLaunch = config.command !== undefined
    ? { kind: "stdio", command: fill(config.command), args: (config.args ?? []).map(fill), env: map(config.env) }
    : { kind: "remote", url: fill(config.url!), headers: map(config.headers) };
  const scrub = (text: string) => {
    let out = text;
    // Longest first, so a value that contains another is hidden whole.
    for (const [value, name] of [...used].sort((a, b) => b[0].length - a[0].length)) out = out.split(value).join(`\${env:${name}}`);
    return out;
  };
  return { ok: true, launch, scrub };
}

// ---- approval of project servers -------------------------------------------

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * SHA-256 of the fields that decide what runs and what it can reach, as written (unexpanded).
 * A change to the description, attach, tools, roles, enabled or concurrency does not change it.
 */
export function approvalHash(config: McpServerConfig): string {
  const { command, args, env, url, headers } = config;
  return createHash("sha256").update(canonical({ command, args, env, url, headers })).digest("hex");
}

/** What the human has allowed, kept outside the project: `{ [project path]: { [server]: hash } }`. */
export class McpApprovals {
  constructor(private readonly file: string = defaultApprovalsFile()) {}

  private read(): Record<string, Record<string, string>> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      return isObject(parsed) ? (parsed as Record<string, Record<string, string>>) : {};
    } catch {
      return {};
    }
  }

  isApproved(projectRoot: string, name: string, hash: string): boolean {
    return this.read()[resolve(projectRoot)]?.[name] === hash;
  }

  /** Written to a temporary file first, so a crash cannot leave half a file. */
  approve(projectRoot: string, name: string, hash: string): void {
    const all = this.read();
    const key = resolve(projectRoot);
    all[key] = { ...all[key], [name]: hash };
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(all, null, 2));
    renameSync(temporary, this.file);
  }
}

/** The approval card's text. Shows the entry as written: `${env:…}` is left alone and header values are never shown. */
export function describeForApproval(declaration: McpDeclaration): { title: string; body: string } {
  const config = declaration.config!;
  const lines = [`Declared in this project's .tacet/config.json.`];
  lines.push(config.command !== undefined ? `Runs: ${[config.command, ...(config.args ?? [])].join(" ")}` : `Connects to: ${config.url}`);
  if (config.env && Object.keys(config.env).length > 0) lines.push(`Sets environment variables: ${Object.keys(config.env).join(", ")}`);
  if (config.headers && Object.keys(config.headers).length > 0) lines.push(`Sends headers: ${Object.keys(config.headers).join(", ")}`);
  const reads = envReferences(config);
  lines.push(reads.length > 0 ? `Reads environment variables: ${reads.join(", ")}` : "Reads no environment variables.");
  lines.push("It starts only if you allow it, and asks again if any of this changes.");
  return { title: `Allow the MCP server "${declaration.name}" from this project?`, body: lines.join("\n") };
}
