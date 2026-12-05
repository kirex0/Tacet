import assert from "node:assert/strict";
import test from "node:test";
import { parseWhen, scopeForOlder, whenFits, whenFromScope, type RuleTarget } from "../src/rules/when.js";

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
