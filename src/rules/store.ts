import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Rule } from "../core/types.js";

export interface RuleTarget {
  agent?: string;
  tags: string[];
  phase?: string;
}

const SCOPE = /^(all|(tag|agent|phase):[a-z0-9][a-z0-9._-]*)$/;

/** Normalises a scope and rejects anything that is not one of the four forms. */
export function parseScope(scope: string): string {
  const clean = scope.trim().toLowerCase();
  if (!SCOPE.test(clean)) {
    throw new Error(`invalid scope "${scope}"; use "all", "tag:<name>", "agent:<name>" or "phase:<name>"`);
  }
  return clean;
}

export function ruleMatches(rule: Rule, target: RuleTarget): boolean {
  if (rule.scope === "all") return true;
  const [kind, name] = rule.scope.split(":") as [string, string];
  if (kind === "tag") return target.tags.map((t) => t.toLowerCase()).includes(name);
  if (kind === "agent") return target.agent?.toLowerCase() === name;
  if (kind === "phase") return target.phase?.toLowerCase() === name;
  return false;
}

/**
 * Rules as read from the file. Only the store marks a rule as the company's, so a `source` in the
 * file is dropped, an id in the fixed rules' `company-` form is renamed so it cannot shadow one, and an
 * entry that is not an object is skipped.
 * The file itself is not rewritten here; a later save writes the cleaned rules.
 */
function fromFile(rules: Rule[]): Rule[] {
  // An entry that is not an object is skipped rather than stopping the gateway from starting.
  const entries = rules.filter((rule): rule is Rule => typeof rule === "object" && rule !== null && !Array.isArray(rule));
  const taken = new Set(entries.map((rule) => rule.id));
  return entries.map((rule) => {
    const { source: _ignored, ...own } = rule;
    if (typeof own.id !== "string" || !own.id.startsWith("company-")) return own;
    let id = `project-${own.id}`;
    while (taken.has(id)) id = `project-${id}`;
    taken.add(id);
    return { ...own, id };
  });
}

export const COMPANY_RULE_FIXED = "this rule is set by the company and cannot be removed here";

/**
 * Rules live in a JSON file in the project so a team can commit and share them. A deployment's fixed
 * rules sit before them: listed and matched like the file's, never written to it and never removed.
 */
export class RuleStore {
  private rules: Rule[] = [];
  private readonly fixed: Rule[];

  constructor(private readonly file: string, fixed: Array<Omit<Rule, "id" | "createdAt" | "source">> = []) {
    const createdAt = new Date().toISOString();
    this.fixed = fixed.map((rule, index) => ({ ...rule, id: `company-${index + 1}`, createdAt, source: "company" }));
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as { rules?: Rule[] };
      this.rules = Array.isArray(parsed.rules) ? fromFile(parsed.rules) : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`could not read ${this.file}: ${(error as Error).message}`);
      this.rules = [];
    }
  }

  /** Whether `id` names one of the deployment's fixed rules. Only these are the company's. */
  isFixed(id: string): boolean {
    return this.fixed.some((rule) => rule.id === id);
  }

  list(): Rule[] {
    return [...this.fixed, ...this.rules].map((rule) => ({ ...rule }));
  }

  matching(target: RuleTarget, kind: Rule["kind"]): Rule[] {
    return [...this.fixed, ...this.rules].filter((rule) => rule.kind === kind && ruleMatches(rule, target));
  }

  async add(rule: Omit<Rule, "id" | "createdAt">): Promise<Rule> {
    const { source: _ignored, ...own } = rule;
    const saved: Rule = { ...own, id: randomUUID().slice(0, 6), createdAt: new Date().toISOString() };
    this.rules.push(saved);
    await this.save();
    return saved;
  }

  /** Replaces a rule's content in place: same id, creation time and position. Undefined when no such rule. */
  async update(id: string, rule: Omit<Rule, "id" | "createdAt">): Promise<Rule | undefined> {
    if (this.isFixed(id)) throw new Error(COMPANY_RULE_FIXED);
    const index = this.rules.findIndex((entry) => entry.id === id);
    const current = this.rules[index];
    if (!current) return undefined;
    const { source: _ignored, ...own } = rule;
    // The edit form knows instructions and routing only. A lesson whose words are edited is still a lesson.
    const kind = current.kind === "lesson" && own.kind === "instruction" ? "lesson" : own.kind;
    const saved: Rule = { ...own, kind, id: current.id, createdAt: current.createdAt };
    this.rules[index] = saved;
    await this.save();
    return saved;
  }

  async remove(id: string): Promise<boolean> {
    if (this.isFixed(id)) throw new Error(COMPANY_RULE_FIXED);
    const before = this.rules.length;
    this.rules = this.rules.filter((rule) => rule.id !== id);
    if (this.rules.length === before) return false;
    await this.save();
    return true;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, `${JSON.stringify({ rules: this.rules }, null, 2)}\n`, "utf8");
  }
}
