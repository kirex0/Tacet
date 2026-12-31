/**
 * What a worker's brief says about each standing rule, and which rules it can be sent back for.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Rule } from "../src/core/types.js";
import {
  deliveryLine,
  loadsList,
  planDelivery,
  pointedPathRules,
  ruleFixRequest,
  rulesWithChangedDoc,
  SHORT_PATH_RULE,
  unreadPathRules,
  workerRulesSection,
  type DeliveryContext,
} from "../src/rules/deliver.js";

let next = 0;
const rule = (fields: Partial<Rule> = {}): Rule => ({
  id: `r${++next}`,
  text: "Some rule",
  when: {},
  scope: "all",
  kind: "instruction",
  createdAt: "2026-12-01T00:00:00.000Z",
  ...fields,
});
const ctx = (loads: string[] = [], present: string[] = []): DeliveryContext => ({ loads, exists: (p) => present.includes(p) });

test("each kind of rule gets its line", () => {
  const lines = planDelivery(
    [rule({ text: "Use Vitest" }), rule({ title: "UI style", doc: "docs/ui.md" })],
    [rule({ text: "No inline styles", when: { paths: ["gui/**", "**/*.css"] } }), rule({ id: "long1", text: "x".repeat(SHORT_PATH_RULE + 1), when: { paths: ["gui/**"] } })],
    ctx(),
  ).map(deliveryLine);
  assert.deepEqual(lines, [
    "- Use Vitest",
    "- Read the rule 'UI style' with rule_read before you start.",
    "- For files matching `gui/**`, `**/*.css`: No inline styles",
    "- Before changing files matching `gui/**`, read the rule 'long1' with rule_read.",
  ]);
});

test("a path rule of exactly the limit is still written out", () => {
  const [d] = planDelivery([], [rule({ text: "y".repeat(SHORT_PATH_RULE), when: { paths: ["a/**"] } })], ctx());
  assert.equal(d!.how, "inline");
});

test("a path rule with a file is pointed at with its paths", () => {
  const [d] = planDelivery([], [rule({ title: "UI style", doc: "docs/ui.md", text: "short", when: { paths: ["gui/**"] } })], ctx());
  assert.equal(deliveryLine(d!), "- Before changing files matching `gui/**`, read the rule 'UI style' with rule_read.");
});

test("a file the agent loads by itself is named, not withheld", () => {
  const [d] = planDelivery([rule({ title: "UI style", doc: ".kiro/steering/ui.md" })], [], ctx([".kiro/steering/**"], [".kiro/steering/ui.md"]));
  assert.equal(deliveryLine(d!), "- Your agent normally loads `.kiro/steering/ui.md` by itself. If you do not already have it, read the rule 'UI style' with rule_read.");
});

test("a file that is not in the worker's folder is not treated as loaded", () => {
  const [d] = planDelivery([rule({ title: "UI style", doc: ".kiro/steering/ui.md" })], [], ctx([".kiro/steering/**"], []));
  assert.deepEqual([d!.how, d!.how === "pointer" && d!.loaded], ["pointer", false]);
});

test("a file the agent does not load is not treated as loaded, even when it is there", () => {
  const [d] = planDelivery([rule({ title: "UI style", doc: "docs/ui.md" })], [], ctx([".kiro/steering/**"], ["docs/ui.md"]));
  assert.deepEqual([d!.how, d!.how === "pointer" && d!.loaded], ["pointer", false]);
});

test("a rule whose words are in text is always delivered", () => {
  const deliveries = planDelivery([rule({ text: "Use Vitest" })], [rule({ text: "No inline styles", when: { paths: ["gui/**"] } })], ctx(["**"], ["anything"]));
  assert.deepEqual(
    deliveries.map((d) => d.how),
    ["full", "inline"],
  );
  assert.deepEqual(deliveries.map(deliveryLine), ["- Use Vitest", "- For files matching `gui/**`: No inline styles"]);
});

test("the section has the heading and the lines, and nothing when there are no rules", () => {
  assert.equal(workerRulesSection([]), undefined);
  assert.equal(workerRulesSection(planDelivery([rule({ text: "Use Vitest" })], [], ctx())), "Standing rules from the human. Follow them:\n- Use Vitest");
});

test("only pointed-at path rules that are not loaded can send a worker back", () => {
  const pointed = rule({ doc: "docs/a.md", when: { paths: ["gui/**"] } });
  const loaded = rule({ doc: ".kiro/steering/b.md", when: { paths: ["gui/**"] } });
  const noPaths = rule({ doc: "docs/c.md" });
  const inline = rule({ text: "short", when: { paths: ["gui/**"] } });
  const full = rule({ text: "Use Vitest" });
  const deliveries = planDelivery([full, noPaths], [pointed, loaded, inline], ctx([".kiro/steering/**"], [".kiro/steering/b.md"]));
  assert.deepEqual(pointedPathRules(deliveries), [pointed.id]);
});

test("unread path rules are those whose paths match the changed files", () => {
  const a = rule({ when: { paths: ["gui/**"] } });
  const b = rule({ when: { paths: ["gui/**"] } });
  assert.deepEqual(unreadPathRules([a, b], [a.id], ["gui/x.ts"]).map((r) => r.id), [b.id]);
  assert.deepEqual(unreadPathRules([b], [], ["src/x.ts"]), []);
  assert.deepEqual(unreadPathRules([b], [], []), []);
});

test("the request to fix gives each rule's name, text and file", () => {
  const withFile = rule({ title: "UI style", text: "Follow the UI style.", doc: "docs/ui.md", when: { paths: ["gui/**"] } });
  const without = rule({ id: "plain1", text: "Keep CSS in one file.", doc: "docs/gone.md", when: { paths: ["**/*.css"] } });
  const text = ruleFixRequest([{ rule: withFile, doc: { content: "Use the tokens.", truncated: false, from: "base" } }, { rule: without }]);
  assert.ok(
    text.startsWith(
      "Tacet: your changes touch files that a standing rule of the human's covers, and you had not read it. Bring your changes into line with it, then report again.\n\n",
    ),
  );
  assert.match(text, /Rule 'UI style' \(for files matching `gui\/\*\*`\):\nFollow the UI style\.\nThe file docs\/ui\.md:\nUse the tokens\./);
  assert.match(text, /Rule 'plain1' \(for files matching `\*\*\/\*\.css`\):\nKeep CSS in one file\.$/);
});

test("rules whose file was changed", () => {
  const ui = rule({ doc: "docs/ui.md" });
  const other = rule({ doc: "docs/other.md" });
  const none = rule();
  assert.deepEqual(rulesWithChangedDoc([ui, other, none], ["docs/ui.md", "src/a.ts"]), [ui]);
  assert.deepEqual(rulesWithChangedDoc([ui, other, none], ["src/a.ts"]), []);
});

test("a profile's loads that is not a list of strings is read as none, and a single string as one", () => {
  assert.deepEqual(loadsList(".kiro/**"), [".kiro/**"]);
  assert.deepEqual(loadsList([".kiro/**", "CLAUDE.md"]), [".kiro/**", "CLAUDE.md"]);
  assert.deepEqual(loadsList([".kiro/**", 3]), []);
  assert.deepEqual(loadsList({ glob: ".kiro/**" }), []);
  assert.deepEqual(loadsList(undefined), []);
  const withDoc = rule({ title: "Agent notes", doc: "CLAUDE.md" });
  const [d] = planDelivery([withDoc], [], { loads: "CLAUDE.md" as unknown as string[], exists: () => true });
  assert.equal(d!.how === "pointer" && d!.loaded, true);
});
