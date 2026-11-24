/** How the Rules page shows a standing rule, with no DOM. */
import type { Rule } from "../../src/core/types.ts";

/** The line above a rule's text: whom it applies to, and what kind of rule it is. */
export function ruleLabel(rule: Rule): string {
  return [
    rule.scope === "all" ? "Every worker" : rule.scope,
    rule.kind === "routing" ? ` · routes to ${[rule.agent, rule.model].filter(Boolean).join(" · ")}` : "",
    rule.kind === "lesson" ? " · learned by a worker" : "",
    rule.source === "company" ? " · set by the company" : "",
  ].join("");
}

/** A rule the deployer fixed cannot be removed here; the server would refuse it. */
export const canRemoveRule = (rule: Rule): boolean => rule.source !== "company";
