import { globMatches } from "../acceptance.js";
import type { RuleInput, RuleRole, RuleWhen } from "../core/types.js";
import { parseDoc } from "./doc.js";

export interface RuleTarget {
  role: RuleRole;
  /** The agent family, as today's `agent:` scope compares it. */
  agent?: string;
  tags: string[];
  phase?: string;
  /** The workflow command, with or without its slash. */
  command?: string;
  /** Absent when the files are not known yet, or cannot be known. */
  changedFiles?: string[];
}

/** What an older release is told about a rule it cannot express: a scope that matches nothing it knows. */
export const OLDER_IGNORES = "v2:only";

const SCOPE = /^(all|(tag|agent|phase):[a-z0-9][a-z0-9._-]*)$/;
const ROLES: readonly RuleRole[] = ["worker", "reviewer", "conductor"];

/** Normalises a scope and rejects anything that is not one of the four forms. */
export function parseScope(scope: string): string {
  const clean = scope.trim().toLowerCase();
  if (!SCOPE.test(clean)) {
    throw new Error(`invalid scope "${scope}"; use "all", "tag:<name>", "agent:<name>" or "phase:<name>"`);
  }
  return clean;
}

/** The `when` an old scope string stands for. */
export function whenFromScope(scope: string): RuleWhen {
  const clean = parseScope(scope);
  if (clean === "all") return {};
  const [kind, name] = clean.split(":") as [string, string];
  if (kind === "tag") return { tags: [name] };
  if (kind === "phase") return { phases: [name] };
  return { agents: [name] };
}

function stripSlashes(command: string): string {
  return command.trim().replace(/^\/+/, "");
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || v.trim() === "")) {
    throw new Error(`when.${field} must be a list of non-empty strings`);
  }
  return (value as string[]).map((v) => v.trim());
}

/** Checks and normalises a `when` read from a caller or a file. */
export function parseWhen(value: unknown): RuleWhen {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("when must be an object");
  const input = value as Record<string, unknown>;
  const when: RuleWhen = {};
  if (input.roles !== undefined) {
    const roles = stringList(input.roles, "roles");
    const bad = roles.find((r) => !ROLES.includes(r as RuleRole));
    if (bad !== undefined) throw new Error(`when.roles has an unknown role "${bad}"; use ${ROLES.join(", ")}`);
    if (roles.length) when.roles = roles as RuleRole[];
  }
  for (const field of ["tags", "phases", "agents"] as const) {
    if (input[field] === undefined) continue;
    const list = stringList(input[field], field).map((v) => v.toLowerCase());
    if (list.length) when[field] = list;
  }
  if (input.commands !== undefined) {
    const list = stringList(input.commands, "commands").map((v) => stripSlashes(v).toLowerCase());
    if (list.some((v) => v === "")) throw new Error("when.commands must be a list of non-empty strings");
    if (list.length) when.commands = list;
  }
  if (input.paths !== undefined) {
    const list = stringList(input.paths, "paths");
    if (list.length) when.paths = list;
  }
  return when;
}

/** The old scope string an earlier release can read: one that means the same, or `v2:only` so it ignores the rule. */
export function scopeForOlder(rule: { when: RuleWhen }): string {
  const { roles, tags, phases, agents, paths, commands } = rule.when;
  if (paths?.length || commands?.length) return OLDER_IGNORES;
  if (roles?.length && !roles.includes("worker")) return OLDER_IGNORES;
  const given = (
    [
      ["tag", tags],
      ["phase", phases],
      ["agent", agents],
    ] as const
  ).filter(([, list]) => list?.length);
  if (given.length === 0) return "all";
  const only = given[0];
  if (given.length > 1 || !only || only[1]?.length !== 1) return OLDER_IGNORES;
  return `${only[0]}:${only[1][0]}`;
}

/**
 * Whether a rule's `when` fits a target. Every given field must fit, and any entry of a field is enough.
 * "paths" means everything else fits but the changed files are not known yet.
 */
export function whenFits(when: RuleWhen, target: RuleTarget, options: { ignoreRoles?: boolean } = {}): "yes" | "no" | "paths" {
  if (!options.ignoreRoles && !(when.roles?.length ? when.roles : ["worker", "reviewer"]).includes(target.role)) return "no";
  if (when.tags?.length) {
    const have = target.tags.map((t) => t.toLowerCase());
    if (!when.tags.some((t) => have.includes(t.toLowerCase()))) return "no";
  }
  if (when.phases?.length && !when.phases.some((p) => p.toLowerCase() === target.phase?.toLowerCase())) return "no";
  if (when.agents?.length && !when.agents.some((a) => a.toLowerCase() === target.agent?.toLowerCase())) return "no";
  if (when.commands?.length) {
    const command = target.command === undefined ? undefined : stripSlashes(target.command).toLowerCase();
    if (command === undefined || !when.commands.some((c) => stripSlashes(c).toLowerCase() === command)) return "no";
  }
  if (when.paths?.length) {
    if (target.changedFiles === undefined) return "paths";
    const files = target.changedFiles;
    return files.some((f) => when.paths!.some((g) => globMatches(g, f))) ? "yes" : "no";
  }
  return "yes";
}

const nonEmpty = (value: unknown, field: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`);
  return value.trim();
};

/** The one place the check on a rule's `doc` goes. */
function checkDoc(doc: string): string {
  try {
    return parseDoc(doc);
  } catch (error) {
    throw new Error(`doc is not usable: ${(error as Error).message}`);
  }
}

/**
 * Reads the fields of a rule that any caller can give: the conductor's tool, the HTTP API and the settings file.
 * The `when` is the given one, the one an old `scope` stands for, or `{}`. A `kind` other than "routing" is an
 * instruction: a lesson is never made here. Throws an Error that names the field at fault.
 */
export function ruleInput(body: Record<string, unknown>): RuleInput {
  const optional = (field: "title" | "doc" | "agent" | "model"): string | undefined => {
    const value = body[field];
    if (value === undefined) return undefined;
    if (typeof value !== "string") throw new Error(`${field} must be a string`);
    // An empty box in a form means nothing was given.
    return value.trim() === "" ? undefined : value.trim();
  };
  const text = nonEmpty(body.text, "text");
  let when: RuleWhen = {};
  if (body.when !== undefined) when = parseWhen(body.when);
  else if (body.scope !== undefined) {
    if (typeof body.scope !== "string") throw new Error("scope must be a string");
    when = whenFromScope(body.scope);
  }
  const title = optional("title");
  const doc = optional("doc");
  const agent = optional("agent");
  const model = optional("model");
  return {
    text,
    kind: body.kind === "routing" ? "routing" : "instruction",
    when,
    ...(title === undefined ? {} : { title }),
    ...(doc === undefined ? {} : { doc: checkDoc(doc) }),
    ...(agent === undefined ? {} : { agent }),
    ...(model === undefined ? {} : { model }),
  };
}
