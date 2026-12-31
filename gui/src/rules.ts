/** How the Rules page shows a standing rule, with no DOM. */
import { whenSummary } from "../../src/core/rule-label.js";
import type { Rule, RuleRole, RuleWhen } from "../../src/core/types.js";

/** The line above a rule's text: where it applies, and what kind of rule it is. */
export function ruleLabel(rule: Rule): string {
  return [
    `Applies to: ${whenSummary(rule.when)}`,
    rule.kind === "routing" ? ` · routes to ${[rule.agent, rule.model].filter(Boolean).join(" · ")}` : "",
    rule.kind === "lesson" ? " · learned by a worker" : "",
    rule.source === "company" ? " · set by the company" : "",
  ].join("");
}

/** A rule the deployer fixed cannot be removed here; the server would refuse it. */
export const canRemoveRule = (rule: Rule): boolean => rule.source !== "company";

/** A comma-separated field as a list: "a, b ,, c" becomes ["a", "b", "c"]. */
export function listField(text: string): string[] {
  return text.split(",").map((item) => item.trim()).filter(Boolean);
}

/** The "Applies to" fields of the form as a `when`. Empty lists are left out, and so are roles when they are exactly worker and reviewer. */
export function whenFromForm(form: { roles: RuleRole[]; tags: string; phases: string; agents: string; paths: string; commands: string }): RuleWhen {
  const when: RuleWhen = {};
  const roles = form.roles.length ? form.roles : (["worker", "reviewer"] as RuleRole[]);
  const usual = roles.length === 2 && roles.includes("worker") && roles.includes("reviewer");
  if (!usual) when.roles = roles;
  for (const key of ["tags", "phases", "agents", "paths", "commands"] as const) {
    const list = listField(form[key]);
    if (list.length) when[key] = list;
  }
  return when;
}

/** What the rule form's fields hold: comma-separated lists as text, roles as ticks. */
export interface RuleFormValues {
  text: string;
  title: string;
  doc: string;
  roles: RuleRole[];
  tags: string;
  phases: string;
  agents: string;
  paths: string;
  commands: string;
  agent: string;
  model: string;
}

/** The form's fields for a rule being edited, or empty for a new one, with Workers and Reviewers ticked. */
export function ruleFormValues(rule?: Rule): RuleFormValues {
  const list = (items?: string[]) => (items ?? []).join(", ");
  return {
    text: rule?.text ?? "",
    title: rule?.title ?? "",
    doc: rule?.doc ?? "",
    roles: rule?.when.roles?.length ? [...rule.when.roles] : ["worker", "reviewer"],
    tags: list(rule?.when.tags),
    phases: list(rule?.when.phases),
    agents: list(rule?.when.agents),
    paths: list(rule?.when.paths),
    commands: list(rule?.when.commands),
    agent: rule?.agent ?? "",
    model: rule?.model ?? "",
  };
}

/** The form as it is after a rule was added: every field empty again. */
export const emptyRuleForm = (): RuleFormValues => ruleFormValues();
