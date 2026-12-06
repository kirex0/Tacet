/**
 * The server settings file: the one place hosted mode is switched on, and the one place its
 * address, sign-in and policy are written. Secrets are never in the file; it names the
 * environment variable or file that holds each one.
 *
 * Every problem is collected and reported together, one line each. A problem line names the
 * field and the rule and never repeats a value that was read from a secret.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { RuleWhen } from "../core/types.js";
import { validateMcpEntry, type McpSources } from "../mcp/registry.js";
import { parseScope } from "../rules/store.js";

export type { McpSources };

export interface ClaimRule { claim: string; equals?: string[]; contains?: string[] }
export interface IssuerSettings {
  issuer: string; audience: string;
  audienceClaim?: "aud" | "client_id";   // default "aud"
  jwksUri?: string;                      // default: from the issuer's discovery document
  userClaim?: string;                    // default "sub"
  nameClaim?: string;                    // default "name"
  require?: ClaimRule[]; allowAnyUser?: boolean;
}
export interface StandardRule { text: string; scope?: string; when?: RuleWhen; kind: "instruction" | "routing"; agent?: string; model?: string }
export interface ServerSettings {
  publicUrl: string;   // no trailing slash
  origin: string;      // "https://example.com"
  host: string;        // as a browser sends Host: "example.com" or "example.com:8443"
  basePath: string;    // "" or "/tacet"
  secure: boolean;     // publicUrl is https
  bind: string;        // default "127.0.0.1"
  port?: number;
  hosts: string[];     // host plus additionalHosts, lower case
  allowedOrigins: string[]; frameAncestors: string[];
  signInUrl?: string; owners?: string[];
  issuers: IssuerSettings[]; serverKeyHashes: string[];
  login?: { issuer: IssuerSettings; clientId: string; clientSecret?: string; scopes: string[] };
  sessionSecret: Uint8Array;
  /** The environment variables secrets were read from. The serving process removes them; see forgetSecretEnv. */
  secretEnv: string[];
  standardMcp: Record<string, unknown>; standardRules: StandardRule[]; mcpSources: McpSources;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

const TOP_LEVEL = ["publicUrl", "bind", "port", "additionalHosts", "allowedOrigins", "frameAncestors", "signInUrl", "owners", "auth", "sessionSecretEnv", "sessionSecretFile", "standard", "policy"];
const AUTH_KEYS = ["issuers", "serverKeys", "login"];
const ISSUER_KEYS = ["issuer", "audience", "audienceClaim", "jwksUri", "userClaim", "nameClaim", "require", "allowAnyUser"];
const LOGIN_KEYS = ["issuer", "clientId", "clientSecretEnv", "clientSecretFile", "scopes"];
const RULE_KEYS = ["text", "scope", "kind", "agent", "model"];
const MCP_SOURCES: McpSources[] = ["all", "company-and-project", "company-only"];
const DEFAULT_SCOPES = ["openid", "profile", "email"];
const MIN_SECRET = 32;

/** One problem line for each key of `value` that is not in `known`. */
function unknownKeys(where: string, value: Record<string, unknown>, known: string[]): string[] {
  return Object.keys(value)
    .filter((key) => !known.includes(key))
    .map((key) => {
      const hint = key.toLowerCase().includes("secret") ? "; secrets are never written in this file, name an environment variable or a file instead" : "";
      return `${where}"${key}" is not a setting (known: ${known.join(", ")})${hint}`;
    });
}

/** The shape of an environment variable's name. A value that is not one is never repeated: it may be a secret typed in by mistake. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A value that is only scheme, host and optional port, in the form a browser sends as Origin. */
function originOf(text: string): string | undefined {
  if (!/^https?:\/\/[^/?#@\s]+$/i.test(text)) return undefined;
  try {
    return new URL(text).origin;
  } catch {
    return undefined;
  }
}

/** An absolute http or https address. */
function isWebAddress(text: string): boolean {
  try {
    const { protocol } = new URL(text);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** https, or http only for this machine. Returns the problem rule, or undefined when fine. */
function addressProblem(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "must be an https:// address";
  }
  if (url.protocol === "https:") return undefined;
  if (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return undefined;
  return "must be an https:// address (http:// is allowed only for 127.0.0.1 or localhost)";
}

export function loadServerSettings(file: string, env: NodeJS.ProcessEnv = process.env): ServerSettings {
  const problems: string[] = [];
  const fail = (): never => {
    throw new Error(`could not use server settings ${file}:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  };

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    problems.push(code ? `the file cannot be read (${code})` : "the file is not valid JSON");
    return fail();
  }
  if (!isObject(raw)) {
    problems.push("the file must contain a JSON object");
    return fail();
  }
  problems.push(...unknownKeys("", raw, TOP_LEVEL));

  // ---- public address
  let url: URL | undefined;
  if (!isText(raw.publicUrl)) problems.push("publicUrl is required: the address people reach this server at");
  else {
    try {
      url = new URL(raw.publicUrl);
    } catch {
      problems.push("publicUrl must be an http:// or https:// address");
    }
    if (url && url.protocol !== "http:" && url.protocol !== "https:") {
      problems.push("publicUrl must be an http:// or https:// address");
      url = undefined;
    }
    if (url && (raw.publicUrl.includes("?") || raw.publicUrl.includes("#"))) {
      problems.push("publicUrl must not have a query or a fragment");
      url = undefined;
    }
  }
  const basePath = url ? url.pathname.replace(/\/+$/, "") : "";

  // ---- listener
  let bind = "127.0.0.1";
  if (raw.bind !== undefined) {
    if (!isText(raw.bind)) problems.push("bind must be a non-empty address");
    else bind = raw.bind.trim();
  }
  let port: number | undefined;
  if (raw.port !== undefined) {
    if (typeof raw.port !== "number" || !Number.isInteger(raw.port) || raw.port < 0 || raw.port > 65535) problems.push("port must be a whole number from 0 to 65535 (0 means any free port)");
    else port = raw.port;
  }
  const extraHosts: string[] = [];
  if (raw.additionalHosts !== undefined) {
    if (!isStringList(raw.additionalHosts)) problems.push("additionalHosts must be a list of host names, each with an optional :port");
    else {
      for (const entry of raw.additionalHosts) {
        const origin = /^[^/?#@\s]+$/.test(entry) ? originOf(`http://${entry}`) : undefined;
        if (origin === undefined) problems.push("additionalHosts has an entry that is not a host name with an optional :port");
        else extraHosts.push(new URL(origin).host);
      }
    }
  }
  const origins = (key: "allowedOrigins" | "frameAncestors"): string[] => {
    const value = raw[key];
    if (value === undefined) return [];
    if (!isStringList(value)) {
      problems.push(`${key} must be a list of origins such as "https://app.example.com"`);
      return [];
    }
    const out: string[] = [];
    for (const entry of value) {
      const origin = originOf(entry);
      if (origin === undefined) problems.push(`${key} has an entry that is not just a scheme, host and optional port`);
      else out.push(origin);
    }
    return out;
  };
  const allowedOrigins = origins("allowedOrigins");
  const frameAncestors = origins("frameAncestors");

  let signInUrl: string | undefined;
  if (raw.signInUrl !== undefined) {
    if (!isText(raw.signInUrl) || !isWebAddress(raw.signInUrl.trim())) {
      problems.push("signInUrl must be an http:// or https:// address");
    } else signInUrl = raw.signInUrl.trim();
  }
  let owners: string[] | undefined;
  if (raw.owners !== undefined) {
    if (!isStringList(raw.owners) || raw.owners.some((o) => !o.trim())) problems.push("owners must be a list of non-empty user ids");
    else owners = raw.owners;
  }

  // ---- sign-in
  const issuers: IssuerSettings[] = [];
  const secretEnv: string[] = [];
  const serverKeyHashes: string[] = [];
  let login: ServerSettings["login"];
  const auth = raw.auth;
  if (auth !== undefined && !isObject(auth)) problems.push("auth must be an object");
  else if (isObject(auth)) {
    problems.push(...unknownKeys("auth.", auth, AUTH_KEYS));
    if (auth.issuers !== undefined && !Array.isArray(auth.issuers)) problems.push("auth.issuers must be a list");
    else {
      const seen = new Map<string, number>();
      (auth.issuers as unknown[] | undefined)?.forEach((entry, index) => {
        const name = isObject(entry) && typeof entry.issuer === "string" ? entry.issuer : undefined;
        if (name !== undefined && seen.has(name)) problems.push(`auth.issuers[${index}].issuer is the same issuer as auth.issuers[${seen.get(name)}]: list each issuer once`);
        else if (name !== undefined) seen.set(name, index);
        const found = readIssuer(entry, `auth.issuers[${index}]`, problems);
        if (found) issuers.push(found);
      });
    }
    if (auth.serverKeys !== undefined) {
      if (!Array.isArray(auth.serverKeys)) problems.push("auth.serverKeys must be a list");
      else {
        for (const key of auth.serverKeys) {
          if (typeof key === "string" && /^[0-9a-f]{64}$/.test(key)) serverKeyHashes.push(key);
          else problems.push("auth.serverKeys has an entry that is not 64 lower-case hex characters (the SHA-256 of a server key)");
        }
      }
    }
    if (auth.login !== undefined) login = readLogin(auth.login, issuers, file, env, problems, secretEnv);
  }
  if (issuers.length === 0 && serverKeyHashes.length === 0) problems.push("auth has no issuers and no serverKeys: nobody could sign in");

  // ---- session secret
  const sessionSecret = readSecret("sessionSecret", raw.sessionSecretEnv, raw.sessionSecretFile, true, file, env, problems, secretEnv);
  if (sessionSecret !== undefined && sessionSecret.length < MIN_SECRET) problems.push(`the session secret must be at least ${MIN_SECRET} characters`);

  // ---- standard setup and policy
  const standardMcp: Record<string, unknown> = {};
  const standardRules: StandardRule[] = [];
  const standard = raw.standard;
  if (standard !== undefined && !isObject(standard)) problems.push("standard must be an object");
  else if (isObject(standard)) {
    problems.push(...unknownKeys("standard.", standard, ["mcp", "rules"]));
    if (standard.mcp !== undefined) {
      if (!isObject(standard.mcp)) problems.push("standard.mcp must be an object of servers by name");
      else {
        for (const [name, entry] of Object.entries(standard.mcp)) {
          const checked = validateMcpEntry(name, entry);
          if ("problem" in checked) problems.push(`standard.mcp ${checked.problem}`);
          else standardMcp[name] = checked.config;
        }
      }
    }
    if (standard.rules !== undefined) {
      if (!Array.isArray(standard.rules)) problems.push("standard.rules must be a list");
      else standard.rules.forEach((entry, index) => {
        const rule = readRule(entry, `standard.rules[${index}]`, problems);
        if (rule) standardRules.push(rule);
      });
    }
  }
  let mcpSources: McpSources = "all";
  const policy = raw.policy;
  if (policy !== undefined && !isObject(policy)) problems.push("policy must be an object");
  else if (isObject(policy)) {
    problems.push(...unknownKeys("policy.", policy, ["mcpSources"]));
    if (policy.mcpSources !== undefined) {
      if (MCP_SOURCES.includes(policy.mcpSources as McpSources)) mcpSources = policy.mcpSources as McpSources;
      else problems.push(`policy.mcpSources must be one of: ${MCP_SOURCES.map((s) => `"${s}"`).join(", ")}`);
    }
  }

  if (problems.length > 0 || !url || sessionSecret === undefined) return fail();
  return {
    publicUrl: `${url.origin}${basePath}`,
    origin: url.origin,
    host: url.host,
    basePath,
    secure: url.protocol === "https:",
    bind,
    ...(port !== undefined ? { port } : {}),
    hosts: [...new Set([url.host, ...extraHosts])],
    allowedOrigins,
    frameAncestors,
    ...(signInUrl !== undefined ? { signInUrl } : {}),
    ...(owners !== undefined ? { owners } : {}),
    issuers,
    serverKeyHashes,
    ...(login ? { login } : {}),
    sessionSecret: new Uint8Array(Buffer.from(sessionSecret, "utf8")),
    secretEnv,
    standardMcp,
    standardRules,
    mcpSources,
  };
}

/** A warning for a plain-http public address that is not this machine: browsers would send the session cookie in the clear. */
export function plainHttpWarning(settings: Pick<ServerSettings, "publicUrl">): string | undefined {
  const url = new URL(settings.publicUrl);
  if (url.protocol !== "http:" || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return undefined;
  return `tacet: warning: publicUrl is http:// and not this machine, so the session cookie has no Secure flag and travels unencrypted; use https:// in front of Tacet.`;
}

/**
 * Removes the environment variables the settings read secrets from, so agents, checks and MCP servers
 * started later by this process are not handed them. Only the process that serves calls this, once its
 * settings are loaded: a process that starts the server in the background must keep them for its child.
 * Limit: this stops inheritance only; it does not hide the secrets from same-account processes (for example /proc/<pid>/environ).
 */
export function forgetSecretEnv(settings: Pick<ServerSettings, "secretEnv">, env: NodeJS.ProcessEnv = process.env): void {
  for (const name of settings.secretEnv) delete env[name];
}

/** Reads a secret named by an environment variable or a file. Never puts the value in a problem. */
function readSecret(label: string, envName: unknown, fileName: unknown, required: boolean, settingsFile: string, env: NodeJS.ProcessEnv, problems: string[], secretEnv: string[]): string | undefined {
  const envKey = `${label}Env`;
  const fileKey = `${label}File`;
  if (envName !== undefined && fileName !== undefined) {
    problems.push(`${label}: give only one of ${envKey} and ${fileKey}`);
    return undefined;
  }
  if (envName === undefined && fileName === undefined) {
    if (required) problems.push(`${label} needs exactly one of ${envKey} or ${fileKey}: the name of the environment variable or the file that holds it`);
    return undefined;
  }
  if (envName !== undefined) {
    if (typeof envName !== "string" || !ENV_NAME.test(envName)) {
      problems.push(`${envKey} must be the name of an environment variable: letters, digits and _, not starting with a digit`);
      return undefined;
    }
    const value = env[envName];
    if (value === undefined || value === "") {
      problems.push(`${envKey} names ${envName}, which is not set`);
      return undefined;
    }
    secretEnv.push(envName);
    return value;
  }
  if (!isText(fileName)) {
    problems.push(`${fileKey} must be a file path`);
    return undefined;
  }
  try {
    return readFileSync(resolve(dirname(settingsFile), fileName), "utf8").replace(/\r?\n$/, "");
  } catch (error) {
    problems.push(`${fileKey} cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
    return undefined;
  }
}

function readIssuer(entry: unknown, where: string, problems: string[]): IssuerSettings | undefined {
  const before = problems.length;
  if (!isObject(entry)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  problems.push(...unknownKeys(`${where}.`, entry, ISSUER_KEYS));
  const address = (key: "issuer" | "jwksUri") => {
    const value = entry[key];
    if (value === undefined && key === "jwksUri") return;
    if (!isText(value)) problems.push(`${where}.${key} is required`);
    else {
      const problem = addressProblem(value);
      if (problem) problems.push(`${where}.${key} ${problem}`);
    }
  };
  address("issuer");
  address("jwksUri");
  if (!isText(entry.audience)) problems.push(`${where}.audience is required: the value tokens must be issued for`);
  if (entry.audienceClaim !== undefined && entry.audienceClaim !== "aud" && entry.audienceClaim !== "client_id") problems.push(`${where}.audienceClaim must be "aud" or "client_id"`);
  for (const key of ["userClaim", "nameClaim"] as const) if (entry[key] !== undefined && !isText(entry[key])) problems.push(`${where}.${key} must be a claim name`);
  if (entry.allowAnyUser !== undefined && typeof entry.allowAnyUser !== "boolean") problems.push(`${where}.allowAnyUser must be true or false`);
  let rules: ClaimRule[] | undefined;
  if (entry.require !== undefined) {
    if (!Array.isArray(entry.require)) problems.push(`${where}.require must be a list of claim rules`);
    else {
      rules = [];
      entry.require.forEach((item, index) => {
        const spot = `${where}.require[${index}]`;
        if (!isObject(item)) return void problems.push(`${spot} must be an object`);
        problems.push(...unknownKeys(`${spot}.`, item, ["claim", "equals", "contains"]));
        if (!isText(item.claim)) problems.push(`${spot}.claim is required`);
        const lists = (["equals", "contains"] as const).filter((k) => item[k] !== undefined);
        if (lists.length !== 1) problems.push(`${spot} needs exactly one of equals and contains`);
        else {
          const list = item[lists[0]!];
          if (!isStringList(list) || list.length === 0) problems.push(`${spot}.${lists[0]} must be a non-empty list of strings`);
        }
        rules!.push(item as unknown as ClaimRule);
      });
    }
  }
  if (rules && rules.length > 0 && entry.allowAnyUser === true) problems.push(`${where}: give a non-empty require list or allowAnyUser: true, not both`);
  if ((!rules || rules.length === 0) && entry.allowAnyUser !== true) problems.push(`${where} needs a non-empty require list, or allowAnyUser: true to let any user of this issuer in`);
  return problems.length === before ? (entry as unknown as IssuerSettings) : undefined;
}

function readLogin(value: unknown, issuers: IssuerSettings[], settingsFile: string, env: NodeJS.ProcessEnv, problems: string[], secretEnv: string[]): ServerSettings["login"] {
  const before = problems.length;
  if (!isObject(value)) {
    problems.push("auth.login must be an object");
    return undefined;
  }
  problems.push(...unknownKeys("auth.login.", value, LOGIN_KEYS));
  const issuer = typeof value.issuer === "string" ? issuers.find((i) => i.issuer === value.issuer) : undefined;
  if (!issuer) problems.push("auth.login.issuer must equal the issuer of one entry in auth.issuers");
  if (!isText(value.clientId)) problems.push("auth.login.clientId is required");
  // The redirect sign-in checks an ID token, whose audience is the app id and is always in "aud".
  if (issuer && issuer.audienceClaim !== undefined && issuer.audienceClaim !== "aud") {
    problems.push(`auth.login: the issuer's audienceClaim must be "aud" (or unset): the redirect sign-in checks an ID token, whose audience is the app id and is always in aud`);
  }
  if (issuer && isText(value.clientId) && issuer.audience !== value.clientId) {
    problems.push(`auth.login: the issuer's audience must equal auth.login.clientId: the redirect sign-in checks an ID token, whose audience is the app id`);
  }
  let scopes = DEFAULT_SCOPES;
  if (value.scopes !== undefined) {
    if (!isStringList(value.scopes) || value.scopes.length === 0 || value.scopes.some((s) => !s.trim())) problems.push("auth.login.scopes must be a non-empty list of scope names");
    else scopes = value.scopes;
  }
  let clientSecret: string | undefined;
  if (value.clientSecretEnv !== undefined && value.clientSecretFile !== undefined) problems.push("auth.login: give only one of clientSecretEnv and clientSecretFile");
  else clientSecret = readSecret("clientSecret", value.clientSecretEnv, value.clientSecretFile, false, settingsFile, env, problems, secretEnv);
  if (problems.length > before || !issuer) return undefined;
  return { issuer, clientId: value.clientId as string, ...(clientSecret !== undefined ? { clientSecret } : {}), scopes };
}

function readRule(entry: unknown, where: string, problems: string[]): StandardRule | undefined {
  const before = problems.length;
  if (!isObject(entry)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  problems.push(...unknownKeys(`${where}.`, entry, RULE_KEYS));
  if (!isText(entry.text)) problems.push(`${where}.text is required`);
  let scope = "all";
  if (entry.scope !== undefined) {
    try {
      scope = parseScope(String(entry.scope));
    } catch (error) {
      problems.push(`${where}.scope: ${(error as Error).message}`);
    }
  }
  let kind: StandardRule["kind"] = "instruction";
  if (entry.kind !== undefined) {
    if (entry.kind === "lesson") problems.push(`${where}.kind "lesson" is not allowed: lessons are learned by a project, not set by the server`);
    else if (entry.kind === "instruction" || entry.kind === "routing") kind = entry.kind;
    else problems.push(`${where}.kind must be "instruction" or "routing"`);
  }
  for (const key of ["agent", "model"] as const) if (entry[key] !== undefined && !isText(entry[key])) problems.push(`${where}.${key} must be a non-empty string`);
  if (problems.length > before) return undefined;
  return { text: entry.text as string, scope, kind, ...(entry.agent !== undefined ? { agent: entry.agent as string } : {}), ...(entry.model !== undefined ? { model: entry.model as string } : {}) };
}
