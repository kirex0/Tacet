import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { RuleStore } from "../src/rules/store.js";

const created = "2026-01-01T00:00:00.000Z";
let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-rules-v2-"));
  file = join(dir, "rules.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (content: unknown) => writeFileSync(file, JSON.stringify(content));
const read = () => JSON.parse(readFileSync(file, "utf8"));
const loaded = async () => {
  const store = new RuleStore(file);
  await store.load();
  return store;
};

test("an old file is read, and rewritten only on the first save", async () => {
  write({ rules: [{ id: "a1", text: "Use Vitest", scope: "tag:frontend", kind: "instruction", createdAt: created }] });
  const store = await loaded();
  assert.deepEqual(store.list()[0]!.when, { tags: ["frontend"] });
  assert.equal(read().version, undefined);
  await store.add({ text: "x", kind: "instruction", when: {} });
  const saved = read();
  assert.equal(saved.version, 2);
  assert.deepEqual([saved.rules[0].scope, saved.rules[0].when], ["tag:frontend", { tags: ["frontend"] }]);
});

test("a rule an older release cannot express is written so that it ignores it", async () => {
  const store = await loaded();
  await store.add({ text: "x", kind: "instruction", when: { roles: ["conductor"] } });
  assert.equal(read().rules.at(-1).scope, "v2:only");
});

test("a file with when and no version is read as the new format", async () => {
  write({ rules: [{ id: "a1", text: "x", scope: "v2:only", when: { paths: ["gui/**"] }, kind: "instruction", createdAt: created }] });
  assert.deepEqual((await loaded()).list()[0]!.when, { paths: ["gui/**"] });
});

test("fields this version does not know are kept through a save", async () => {
  write({ version: 2, rules: [{ id: "a1", text: "x", when: {}, kind: "instruction", createdAt: created, from: { path: ".kiro/steering/ui.md", hash: "abc" } }] });
  const store = await loaded();
  assert.deepEqual((store.list()[0] as unknown as { from: unknown }).from, { path: ".kiro/steering/ui.md", hash: "abc" });
  await store.add({ text: "y", kind: "instruction", when: {} });
  assert.deepEqual(read().rules[0].from, { path: ".kiro/steering/ui.md", hash: "abc" });
});

test("a broken rule is skipped and named, and the rest load", async () => {
  write({
    rules: [
      { id: "bad1", text: "x", kind: "instruction" },
      { id: "bad2", text: "x", when: "tag:x", kind: "instruction" },
      { id: "ok", text: "x", scope: "all", kind: "instruction" },
    ],
  });
  const store = await loaded();
  assert.deepEqual(store.list().map((r) => r.id), ["ok"]);
  assert.match(store.problems.join("\n"), /bad1/);
  assert.match(store.problems.join("\n"), /bad2/);
});

test("a hand-edited rule with a text that is not a string is skipped, and a title or doc that is not one is dropped", async () => {
  write({
    rules: [
      { id: "bad3", text: 42, when: {}, kind: "instruction" },
      { id: "ok", text: "x", title: 7, doc: ["docs/ui.md"], when: {}, kind: "instruction" },
    ],
  });
  const store = await loaded();
  assert.deepEqual(store.list().map((r) => r.id), ["ok"]);
  assert.match(store.problems.join("\n"), /rule bad3 skipped: text must be a string/);
  const [rule] = store.list();
  assert.equal(rule!.title, undefined);
  assert.equal(rule!.doc, undefined);
});

test("a fixed rule with a refused when is skipped and named", async () => {
  const store = new RuleStore(file, [{ text: "x", scope: "nonsense", kind: "instruction" }, { text: "y", when: {}, kind: "instruction" }]);
  await store.load();
  assert.deepEqual(store.list().map((r) => r.id), ["company-2"]);
  assert.match(store.problems.join("\n"), /company-1/);
});

test("a path rule is not matching until the files are known", async () => {
  const store = await loaded();
  await store.add({ text: "x", kind: "instruction", when: { paths: ["gui/**"] } });
  assert.equal(store.matching({ role: "worker", tags: [] }, "instruction").length, 0);
  assert.equal(store.pathRules({ role: "worker", tags: [] }).length, 1);
  assert.equal(store.matching({ role: "worker", tags: [], changedFiles: ["gui/a.ts"] }, "instruction").length, 1);
  assert.equal(store.pathRules({ role: "worker", tags: [], changedFiles: ["gui/a.ts"] }).length, 0);
});

test("a routing rule fits whatever its roles", async () => {
  const store = await loaded();
  await store.add({ text: "reviews go to codex", kind: "routing", agent: "codex", when: { roles: ["conductor"] } });
  await store.add({ text: "same, as an instruction", kind: "instruction", when: { roles: ["conductor"] } });
  assert.equal(store.matching({ role: "worker", tags: [] }, "routing").length, 1);
  assert.equal(store.matching({ role: "worker", tags: [] }, "instruction").length, 0);
});

test("limits", async () => {
  const store = await loaded();
  await assert.rejects(store.add({ text: "x".repeat(4001), kind: "instruction", when: {} }), /4,000/);
  await assert.rejects(store.add({ text: "x".repeat(401), kind: "lesson", when: {} }), /400/);
  await assert.rejects(store.add({ text: "x", title: "t".repeat(81), kind: "instruction", when: {} }), /80/);
  assert.equal((await store.add({ text: "x", title: "UI\n style", kind: "instruction", when: {} })).title, "UI style");
});

test("when wins over scope, and an old scope is converted", async () => {
  const store = await loaded();
  assert.deepEqual((await store.add({ text: "a", kind: "instruction", scope: "tag:a", when: { tags: ["b"] } })).when, { tags: ["b"] });
  const old = await store.add({ text: "b", kind: "instruction", scope: "phase:review" });
  assert.deepEqual([old.when, old.scope], [{ phases: ["review"] }, "phase:review"]);
});
