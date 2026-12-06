import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Rule, RuleInput, RuleWhen } from "../core/types.js";
import { parseWhen, scopeForOlder, whenFits, whenFromScope, type RuleTarget } from "./when.js";

export { parseScope, type RuleTarget } from "./when.js";

const TEXT_LIMIT = 4000;
const LESSON_LIMIT = 400;
const TITLE_LIMIT = 80;

/** The `when` an entry stands for: its own, or the one its old scope means. Throws when it has neither or one is refused. */
function whenOf(entry: { when?: unknown; scope?: unknown }): RuleWhen {
  if (entry.when !== undefined) return parseWhen(entry.when);
  if (typeof entry.scope === "string") return whenFromScope(entry.scope);
  if (entry.scope !== undefined) throw new Error("scope must be a string");
  throw new Error("it has neither when nor scope");
}

/**
 * Checks a rule's lengths, throwing with the reason when one is over its limit, and returns its title as it is kept.
 * Used when a rule is saved, and before a proposed rule is shown to the human, so a rule that could not be saved is never put to them.
 */
export function checkRuleLimits(rule: { text: string; title?: string; kind: Rule["kind"] }): string | undefined {
  const limit = rule.kind === "lesson" ? LESSON_LIMIT : TEXT_LIMIT;
  if (typeof rule.text !== "string") throw new Error("text must be a string");
  if (rule.text.length > limit) throw new Error(`text is over ${limit.toLocaleString("en-US")} characters`);
  if (rule.title === undefined) return undefined;
  const title = String(rule.title).replace(/\s+/g, " ").trim();
  if (title.length > TITLE_LIMIT) throw new Error(`title is over ${TITLE_LIMIT} characters`);
  return title === "" ? undefined : title;
}

/**
 * Rules as read from the file. Only the store marks a rule as the company's, so a `source` in the
 * file is dropped, an id in the fixed rules' `company-` form is renamed so it cannot shadow one, and an
 * entry that is not an object, has no usable `when` or `scope`, or whose `text` is not a string, is skipped and named in
 * `problems`. A `title` or `doc` that is not a string is dropped. Every other field is kept as it is. The file itself is not rewritten here; a later save writes the cleaned rules.
 */
function fromFile(rules: unknown[], problems: string[]): Rule[] {
  // An entry that is not an object is skipped rather than stopping the gateway from starting.
  const entries = rules.filter((rule): rule is Record<string, unknown> => typeof rule === "object" && rule !== null && !Array.isArray(rule));
  const taken = new Set(entries.map((rule) => rule.id));
  const out: Rule[] = [];
  for (const [index, entry] of entries.entries()) {
    const { source: _ignored, ...own } = entry;
    let when: RuleWhen;
    try {
      if (typeof own.text !== "string") throw new Error("text must be a string");
      when = whenOf(own);
    } catch (error) {
      problems.push(`rule ${typeof own.id === "string" ? own.id : `#${index + 1}`} skipped: ${(error as Error).message}`);
      continue;
    }
    let id = own.id;
    if (typeof id === "string" && id.startsWith("company-")) {
      id = `project-${id}`;
      while (taken.has(id)) id = `project-${id}`;
      taken.add(id);
    }
    // A hand-edited file may hold anything; what is not a string is not a title or a file to read.
    for (const field of ["title", "doc"] as const) if (own[field] !== undefined && typeof own[field] !== "string") delete own[field];
    out.push({ ...own, id, when, scope: scopeForOlder({ when }) } as Rule);
  }
  return out;
}

export const COMPANY_RULE_FIXED = "this rule is set by the company and cannot be removed here";

/**
 * Rules live in a JSON file in the project so a team can commit and share them. A deployment's fixed
 * rules sit before them: listed and matched like the file's, never written to it and never removed.
 */
export class RuleStore {
  private rules: Rule[] = [];
  private readonly fixed: Rule[] = [];
  /** Problems found on load, one line each, for the gateway to log. */
  readonly problems: string[] = [];
  private readonly fixedProblems: number;

  constructor(private readonly file: string, fixed: RuleInput[] = []) {
    const createdAt = new Date().toISOString();
    fixed.forEach((rule, index) => {
      const id = `company-${index + 1}`;
      try {
        const { when: _when, scope: _scope, ...rest } = rule;
        const when = whenOf(rule);
        const title = checkRuleLimits(rule);
        this.fixed.push({ ...rest, ...(title === undefined ? {} : { title }), when, scope: scopeForOlder({ when }), id, createdAt, source: "company" });
      } catch (error) {
        this.problems.push(`rule ${id} skipped: ${(error as Error).message}`);
      }
    });
    this.fixedProblems = this.problems.length;
  }

  async load(): Promise<void> {
    this.problems.length = this.fixedProblems;
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as { rules?: unknown[] };
      this.rules = Array.isArray(parsed.rules) ? fromFile(parsed.rules, this.problems) : [];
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

  /** Rules of this kind that fit now. A rule waiting on changed files is not among them. */
  matching(target: RuleTarget, kind: Rule["kind"]): Rule[] {
    return [...this.fixed, ...this.rules].filter((rule) => rule.kind === kind && whenFits(rule.when, target, { ignoreRoles: kind === "routing" }) === "yes");
  }

  /** Instruction rules whose every field but `paths` fits: decided once the changed files are known. */
  pathRules(target: RuleTarget): Rule[] {
    return [...this.fixed, ...this.rules].filter((rule) => rule.kind === "instruction" && whenFits(rule.when, target) === "paths");
  }

  async add(rule: RuleInput): Promise<Rule> {
    const { source: _ignored, when: _when, scope: _scope, ...own } = rule;
    const title = checkRuleLimits(rule);
    const when = rule.when === undefined && rule.scope === undefined ? {} : whenOf(rule);
    const saved: Rule = { ...own, ...(title === undefined ? {} : { title }), when, scope: scopeForOlder({ when }), id: randomUUID().slice(0, 6), createdAt: new Date().toISOString() };
    if (title === undefined) delete saved.title;
    this.rules.push(saved);
    await this.save();
    return saved;
  }

  /** Replaces a rule's content in place: same id, creation time and position. Undefined when no such rule. */
  async update(id: string, rule: RuleInput): Promise<Rule | undefined> {
    if (this.isFixed(id)) throw new Error(COMPANY_RULE_FIXED);
    const index = this.rules.findIndex((entry) => entry.id === id);
    const current = this.rules[index];
    if (!current) return undefined;
    const { source: _ignored, when: _when, scope: _scope, ...own } = rule;
    // The edit form knows instructions and routing only. A lesson whose words are edited is still a lesson.
    const kind = current.kind === "lesson" && own.kind === "instruction" ? "lesson" : own.kind;
    const title = checkRuleLimits({ ...rule, kind });
    const when = rule.when === undefined && rule.scope === undefined ? {} : whenOf(rule);
    // Fields this version does not know stay; the ones a caller can set are replaced.
    const { text: _t, title: _ti, doc: _d, agent: _a, model: _m, ...unknown } = current;
    const saved: Rule = { ...unknown, ...own, kind, ...(title === undefined ? {} : { title }), when, scope: scopeForOlder({ when }), id: current.id, createdAt: current.createdAt };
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
    await writeFile(this.file, `${JSON.stringify({ version: 2, rules: this.rules }, null, 2)}\n`, "utf8");
  }
}
