import assert from "node:assert/strict";
import test from "node:test";
import { ruleAudience, whenSummary } from "../src/core/rule-label.js";
import { parseWhen, ruleInput, scopeForOlder, whenFits, whenFromScope, type RuleTarget } from "../src/rules/when.js";

const worker = (over: Partial<RuleTarget> = {}): RuleTarget => ({ role: "worker", tags: [], ...over });
test("old scopes convert", () => {
  assert.deepEqual(whenFromScope("all"), {});
  assert.deepEqual(whenFromScope("tag:frontend"), { tags: ["frontend"] });
  assert.deepEqual(whenFromScope("phase:review"), { phases: ["review"] });
  assert.deepEqual(whenFromScope("agent:kiro"), { agents: ["kiro"] });
  assert.throws(() => whenFromScope("nonsense"), /invalid scope/);
});
test("every given field must fit, and any entry of a field is enough", () => {
  const when = { tags: ["frontend", "ui"], phases: ["implementation"] };
  assert.equal(whenFits(when, worker({ tags: ["UI"], phase: "implementation" })), "yes");
  assert.equal(whenFits(when, worker({ tags: ["ui"], phase: "review" })), "no");
  assert.equal(whenFits({}, worker()), "yes");
});
test("roles default to worker and reviewer", () => {
  assert.equal(whenFits({}, { role: "reviewer", tags: [] }), "yes");
  assert.equal(whenFits({}, { role: "conductor", tags: [] }), "no");
  assert.equal(whenFits({ roles: ["conductor"] }, worker()), "no");
  assert.equal(whenFits({ roles: ["conductor"] }, worker(), { ignoreRoles: true }), "yes");
});
test("a command fits with or without its slash, and never a worker with none", () => {
  assert.equal(whenFits({ commands: ["ai-sdlc"] }, worker({ command: "/AI-SDLC" })), "yes");
  assert.equal(whenFits({ commands: ["ai-sdlc"] }, worker()), "no");
});
test("paths wait for the changed files", () => {
  const when = { paths: ["gui/**"] };
  assert.equal(whenFits(when, worker()), "paths");
  assert.equal(whenFits(when, worker({ changedFiles: ["gui/src/App.tsx"] })), "yes");
  assert.equal(whenFits(when, worker({ changedFiles: ["src/x.ts"] })), "no");
  assert.equal(whenFits({ paths: ["gui/**"], tags: ["x"] }, worker()), "no");
});
test("what an older release is told", () => {
  assert.equal(scopeForOlder({ when: {} }), "all");
  assert.equal(scopeForOlder({ when: { tags: ["frontend"] } }), "tag:frontend");
  assert.equal(scopeForOlder({ when: { tags: ["a", "b"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { tags: ["a"], phases: ["review"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { paths: ["gui/**"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { roles: ["conductor"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { roles: ["reviewer"] } }), "v2:only");
  assert.equal(scopeForOlder({ when: { roles: ["worker", "reviewer"], tags: ["a"] } }), "tag:a");
});
test("a bad when is refused by name", () => {
  assert.throws(() => parseWhen("tag:x"), /when/);
  assert.throws(() => parseWhen({ tags: "frontend" }), /tags/);
  assert.throws(() => parseWhen({ roles: ["boss"] }), /roles/);
  assert.deepEqual(parseWhen({ tags: ["Frontend"], commands: ["/Review"], phases: [] }), { tags: ["frontend"], commands: ["review"] });
});

test("whenSummary says where a rule applies", () => {
  assert.equal(whenSummary({}), "every worker and reviewer");
  assert.equal(whenSummary({ roles: ["reviewer"], tags: ["frontend", "ui"], paths: ["gui/**"] }), "reviewer; tags frontend, ui; files gui/**");
  assert.equal(
    whenSummary({ roles: ["worker", "reviewer"], tags: ["a"], phases: ["review"], agents: ["kiro"], paths: ["x/**"], commands: ["ai-sdlc"] }),
    "worker, reviewer; tags a; phases review; agents kiro; files x/**; commands ai-sdlc",
  );
});

test("ruleInput reads a when, an old scope or neither, and names the field at fault", () => {
  assert.deepEqual(ruleInput({ text: " Use it ", when: { tags: ["UI"] }, title: "T", doc: "docs/a.md" }), { text: "Use it", kind: "instruction", when: { tags: ["ui"] }, title: "T", doc: "docs/a.md" });
  assert.deepEqual(ruleInput({ text: "x", scope: "tag:ui", kind: "routing", agent: "b" }), { text: "x", kind: "routing", when: { tags: ["ui"] }, agent: "b" });
  assert.deepEqual(ruleInput({ text: "x", when: { phases: ["review"] }, scope: "tag:ui" }).when, { phases: ["review"] }, "when wins");
  assert.deepEqual(ruleInput({ text: "x" }).when, {});
  assert.equal(ruleInput({ text: "x", kind: "lesson" }).kind, "instruction", "a lesson is never made here");
  assert.throws(() => ruleInput({ text: "x", when: { tags: "x" } }), /when\.tags/);
  assert.throws(() => ruleInput({ text: "x", scope: "bogus" }), /invalid scope/);
  assert.throws(() => ruleInput({ text: "  " }), /text/);
  assert.throws(() => ruleInput({ text: "x", title: 3 }), /title/);
});

test("ruleInput treats an empty agent, model, title or doc as absent, and refuses a non-string", () => {
  assert.deepEqual(ruleInput({ text: "x", scope: "all", kind: "instruction", agent: "", model: " ", title: "", doc: "" }), { text: "x", kind: "instruction", when: {} });
  assert.throws(() => ruleInput({ text: "x", agent: 3 }), /agent/);
  assert.throws(() => ruleInput({ text: "x", doc: ["a"] }), /doc/);
});

test("who a rule's card says it is told to", () => {
  assert.equal(ruleAudience({}), "the workers and reviewers");
  assert.equal(ruleAudience({ roles: ["conductor"] }), "the conductor");
  assert.equal(ruleAudience({ roles: ["reviewer"] }), "the reviewers");
  assert.equal(ruleAudience({ roles: ["worker", "reviewer", "conductor"] }), "the workers, reviewers and conductor");
});
