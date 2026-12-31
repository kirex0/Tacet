/** The web GUI's Rules page logic, with no DOM: the line above each rule, and which rules offer Remove. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Rule } from "../src/core/types.js";
import { canRemoveRule, emptyRuleForm, listField, ruleFormValues, ruleLabel, whenFromForm } from "../gui/src/rules.js";

const rule = (extra: Partial<Rule> = {}): Rule => ({ id: "r1", text: "Use the design system", when: {}, scope: "all", kind: "instruction", createdAt: "2026-11-24T10:00:00.000Z", ...extra });

test("a company rule says so and offers no Remove", () => {
  const company = rule({ id: "company-1", source: "company" });
  assert.equal(ruleLabel(company), "Applies to: every worker and reviewer · set by the company");
  assert.equal(canRemoveRule(company), false);
});

test("the project's own rules are labelled as before and can be removed", () => {
  assert.equal(ruleLabel(rule()), "Applies to: every worker and reviewer");
  assert.equal(ruleLabel(rule({ when: { tags: ["ui"] }, kind: "routing", agent: "alpha", model: "opus" })), "Applies to: tags ui · routes to alpha · opus");
  assert.equal(ruleLabel(rule({ kind: "lesson" })), "Applies to: every worker and reviewer · learned by a worker");
  assert.equal(canRemoveRule(rule()), true);
});

test("the label says where a rule applies", () => {
  assert.equal(ruleLabel(rule({ when: {} })), "Applies to: every worker and reviewer");
  assert.equal(ruleLabel(rule({ when: { tags: ["frontend"] }, kind: "routing", agent: "codex" })), "Applies to: tags frontend · routes to codex");
});

test("a form's fields become a when", () => {
  assert.deepEqual(whenFromForm({ roles: ["worker", "reviewer"], tags: "frontend, ui", phases: "", agents: "", paths: "gui/**", commands: "" }), { tags: ["frontend", "ui"], paths: ["gui/**"] });
  assert.deepEqual(whenFromForm({ roles: ["conductor"], tags: "", phases: "", agents: "", paths: "", commands: "/review" }), { roles: ["conductor"], commands: ["/review"] });
  assert.deepEqual(whenFromForm({ roles: [], tags: "", phases: "", agents: "", paths: "", commands: "" }), {});
});

test("a comma-separated field drops blanks", () => {
  assert.deepEqual(listField("a, b ,, c"), ["a", "b", "c"]);
  assert.deepEqual(listField(" "), []);
});

test("the form after a rule is added is empty, with workers and reviewers ticked", () => {
  assert.deepEqual(emptyRuleForm(), {
    text: "",
    title: "",
    doc: "",
    roles: ["worker", "reviewer"],
    tags: "",
    phases: "",
    agents: "",
    paths: "",
    commands: "",
    agent: "",
    model: "",
  });
  const edited: Rule = {
    id: "r1",
    text: "Follow the UI style.",
    title: "UI style",
    doc: "docs/ui.md",
    when: { roles: ["conductor"], tags: ["frontend", "gui"], phases: ["review"], agents: ["kiro"], paths: ["gui/**"], commands: ["sdlc"] },
    scope: "all",
    kind: "instruction",
    createdAt: "2026-01-01T00:00:00Z",
  };
  const form = ruleFormValues(edited);
  assert.equal(form.tags, "frontend, gui");
  assert.deepEqual(form.roles, ["conductor"]);
  assert.deepEqual(whenFromForm(form), edited.when, "a rule's form gives its when back");
  assert.notDeepEqual(emptyRuleForm(), form);
});

test("the Applies to checkboxes are not stretched to the full width every other input takes", () => {
  // A checkbox at width: 100% squeezed its label in the row of three, and "The conductor" wrapped onto two lines.
  const css = readFileSync(new URL("../gui/src/styles.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(css, /^input,\nselect,\ntextarea \{[^}]*width: 100%;/m, "the general rule this works around");
  const rule = /\.rule-form label\.check input \{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(rule, /width: auto;/);
  assert.match(rule, /flex: none;/);
});
