import { globMatches } from "../acceptance.js";
import type { Rule } from "../core/types.js";
import { ruleName, type DocText } from "./doc.js";

/** A path rule with no file and at most this many characters of text is written out in the brief. */
export const SHORT_PATH_RULE = 300;

export type Delivery =
  | { rule: Rule; how: "full" }
  /** A short path rule, written out with its condition. */
  | { rule: Rule; how: "inline" }
  /** Named; the worker reads it with rule_read. */
  | { rule: Rule; how: "pointer"; loaded: boolean };

export interface DeliveryContext {
  /** Globs, relative to the project, of the files the worker's agent loads by itself. */
  loads: string[];
  /** Whether a regular file is at this path in the worker's working directory. */
  exists(path: string): boolean;
}

/**
 * A profile's `loads` as a list of globs. A single string is a list of one; anything else that is not a list of strings,
 * as a hand-edited profile may hold, is no list at all.
 */
export function loadsList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : [];
}

/** How each rule reaches a worker: the rules that fit now first, then the path rules, each in store order. */
export function planDelivery(fitting: Rule[], pathRules: Rule[], ctx: DeliveryContext): Delivery[] {
  const pointer = (rule: Rule): Delivery => ({
    rule,
    how: "pointer",
    loaded: rule.doc !== undefined && loadsList(ctx.loads).some((glob) => globMatches(glob, rule.doc!)) && ctx.exists(rule.doc),
  });
  return [
    ...fitting.map((rule): Delivery => (rule.doc === undefined ? { rule, how: "full" } : pointer(rule))),
    ...pathRules.map((rule): Delivery => (rule.doc === undefined && rule.text.length <= SHORT_PATH_RULE ? { rule, how: "inline" } : pointer(rule))),
  ];
}

const globs = (paths: string[]): string => paths.map((p) => `\`${p}\``).join(", ");

export function deliveryLine(d: Delivery): string {
  const name = ruleName(d.rule);
  const paths = d.rule.when.paths ?? [];
  if (d.how === "full") return `- ${d.rule.text}`;
  if (d.how === "inline") return `- For files matching ${globs(paths)}: ${d.rule.text}`;
  if (d.loaded) return `- Your agent normally loads \`${d.rule.doc}\` by itself. If you do not already have it, read the rule '${name}' with rule_read.`;
  if (paths.length > 0) return `- Before changing files matching ${globs(paths)}, read the rule '${name}' with rule_read.`;
  return `- Read the rule '${name}' with rule_read before you start.`;
}

/** The standing-rules section of a worker's brief, or undefined when there are none. */
export function workerRulesSection(deliveries: Delivery[]): string | undefined {
  return deliveries.length > 0 ? `Standing rules from the human. Follow them:\n${deliveries.map(deliveryLine).join("\n")}` : undefined;
}

export const REVIEWER_RULES_HEADING = "The human's standing rules. A change that breaks one is a finding; name the rule.";

function reviewerLine(d: Delivery): string {
  const name = ruleName(d.rule);
  const paths = d.rule.when.paths ?? [];
  if (d.rule.doc === undefined) return paths.length > 0 ? `- For files matching ${globs(paths)}: ${d.rule.text}` : `- ${d.rule.text}`;
  if (d.how === "pointer" && d.loaded) return deliveryLine(d);
  if (paths.length > 0) return `- Before you judge changes to files matching ${globs(paths)}, read the rule '${name}' with rule_read.`;
  return `- You must read the rule '${name}' with rule_read before you judge the work.`;
}

/**
 * The standing-rules section of a reviewer's brief, or undefined when there is nothing to say. A rule without a file is written out
 * whatever its length; one with a file is named for the reviewer to read. `changedDocs` are the rules, of any role, whose file the
 * work changed; they are named even when no rule is delivered.
 */
export function reviewerRulesSection(deliveries: Delivery[], changedDocs: Rule[]): string | undefined {
  if (deliveries.length === 0 && changedDocs.length === 0) return undefined;
  const lines = [...deliveries.map(reviewerLine), ...changedDocs.map((rule) => `This work changes the file behind the rule '${ruleName(rule)}'. Say so in your findings.`)];
  return `${REVIEWER_RULES_HEADING}\n${lines.join("\n")}`;
}

/** The ids a worker can be sent back for: rules it was pointed at for some files, that its agent does not load by itself. */
export function pointedPathRules(deliveries: Delivery[]): string[] {
  return deliveries.filter((d) => d.how === "pointer" && !d.loaded && (d.rule.when.paths?.length ?? 0) > 0).map((d) => d.rule.id);
}

/** The pointed-at path rules a worker never read whose paths match what it changed. */
export function unreadPathRules(pointed: Rule[], read: string[], changedFiles: string[]): Rule[] {
  return pointed.filter((rule) => !read.includes(rule.id) && (rule.when.paths ?? []).some((glob) => changedFiles.some((file) => globMatches(glob, file))));
}

/** What a worker is told when it is sent back for rules it did not read. */
export function ruleFixRequest(rules: Array<{ rule: Rule; doc?: DocText }>): string {
  const parts = rules.map(({ rule, doc }) => {
    const lines = [`Rule '${ruleName(rule)}'${rule.when.paths?.length ? ` (for files matching ${globs(rule.when.paths)})` : ""}:`, rule.text];
    if (doc) lines.push(`The file ${rule.doc}${doc.truncated ? ", cut to its first part" : ""}:\n${doc.content}`);
    return lines.join("\n");
  });
  return `Tacet: your changes touch files that a standing rule of the human's covers, and you had not read it. Bring your changes into line with it, then report again.\n\n${parts.join("\n\n")}`;
}

/** Rules whose `doc` is among the changed files. */
export function rulesWithChangedDoc(rules: Rule[], changedFiles: string[]): Rule[] {
  return rules.filter((rule) => rule.doc !== undefined && changedFiles.includes(rule.doc));
}

/** The line added to a delivered report for a rule whose file the worker changed. */
export function changedDocLine(rule: Rule): string {
  return `[Tacet] This worker changed \`${rule.doc}\`, the file behind the rule '${ruleName(rule)}'. The change applies to later workers once it is merged.`;
}
