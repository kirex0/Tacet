/** The web GUI's Rules page logic, with no DOM: the line above each rule, and which rules offer Remove. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Rule } from "../src/core/types.js";
import { canRemoveRule, ruleLabel } from "../gui/src/rules.js";

const rule = (extra: Partial<Rule> = {}): Rule => ({ id: "r1", text: "Use the design system", when: {}, scope: "all", kind: "instruction", createdAt: "2026-11-24T10:00:00.000Z", ...extra });

test("a company rule says so and offers no Remove", () => {
  const company = rule({ id: "company-1", source: "company" });
  assert.equal(ruleLabel(company), "Every worker · set by the company");
  assert.equal(canRemoveRule(company), false);
});

test("the project's own rules are labelled as before and can be removed", () => {
  assert.equal(ruleLabel(rule()), "Every worker");
  assert.equal(ruleLabel(rule({ scope: "tag:ui", kind: "routing", agent: "alpha", model: "opus" })), "tag:ui · routes to alpha · opus");
  assert.equal(ruleLabel(rule({ kind: "lesson" })), "Every worker · learned by a worker");
  assert.equal(canRemoveRule(rule()), true);
});
