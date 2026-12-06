import type { Rule } from "../core/types.js";
import { DOC_LIMIT, ruleName, type DocText } from "./doc.js";

const slashless = (command: string): string => command.trim().replace(/^\/+/, "").toLowerCase();

/** An instruction rule whose roles include the conductor. Its tags, phases, agents and paths are not looked at. */
const forConductor = (rule: Rule): boolean => rule.kind === "instruction" && (rule.when.roles ?? []).includes("conductor");

/** Instruction rules for the conductor that are tied to no command. */
export function standingConductorRules(rules: Rule[]): Rule[] {
  return rules.filter((rule) => forConductor(rule) && !rule.when.commands?.length);
}

/** Instruction rules for the conductor tied to this command, with or without its slash. */
export function commandConductorRules(rules: Rule[], command: string): Rule[] {
  const wanted = slashless(command);
  if (wanted === "") return [];
  return rules.filter((rule) => forConductor(rule) && (rule.when.commands ?? []).some((c) => slashless(c) === wanted));
}

/** Whether a rule is a standing rule for the conductor. */
export function isStandingConductorRule(rule: Rule): boolean {
  return standingConductorRules([rule]).length === 1;
}

function ruleBlock(rule: Rule, doc?: DocText): string {
  const lines = [`Rule '${ruleName(rule)}':`, rule.text];
  if (rule.doc !== undefined) {
    if (doc) lines.push(`The file ${rule.doc}${doc.truncated ? `, cut to its first ${DOC_LIMIT} characters` : ""}:\n${doc.content}`);
    else lines.push(`The file ${rule.doc} could not be read.`);
  }
  return lines.join("\n");
}

/** One block per rule: its name, its text, and its file's content when it has one. A cut file says it was cut. */
export function conductorRulesText(rules: Array<{ rule: Rule; doc?: DocText }>): string {
  return rules.map(({ rule, doc }) => ruleBlock(rule, doc)).join("\n\n");
}

/** Every command, without its slash, that has instruction rules for the conductor. */
export function conductorCommands(rules: Rule[]): string[] {
  return [...new Set(rules.filter(forConductor).flatMap((rule) => (rule.when.commands ?? []).map(slashless)))].filter((c) => c !== "");
}
