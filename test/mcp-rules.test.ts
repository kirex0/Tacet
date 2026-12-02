/** The pure rules for MCP tool calls, and the exact-title test for permission requests. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, globMatches, isReadOnly } from "../src/mcp/rules.js";
import { conductorMayNot, forwardedToolTitle } from "../src/policy/trust.js";

const read = { name: "read_thing", annotations: { readOnlyHint: true } };
const write = { name: "write_thing", annotations: { readOnlyHint: false } };
const bare = { name: "mystery" };

test("a glob matches the whole name, case-sensitively, and `*` is the only wildcard", () => {
  assert.ok(globMatches("get_*", "get_thing"));
  assert.ok(globMatches("*", "anything"));
  assert.ok(globMatches("*", ""));
  assert.ok(globMatches("exact", "exact"));
  assert.ok(globMatches("a*c*e", "abcde"));
  assert.ok(globMatches("*_thing", "read_thing"));
  assert.ok(globMatches("get_*_all", "get_x_y_all"));
  assert.ok(!globMatches("get_*", "forget_it"), "not a substring match");
  assert.ok(!globMatches("get", "get_thing"));
  assert.ok(!globMatches("Get_*", "get_thing"), "case-sensitive");
  assert.ok(!globMatches("a*b*c", "ac"));
  assert.ok(!globMatches("ab*ba", "aba"), "the fixed start and end may not overlap");
  assert.ok(!globMatches("a?c", "abc"), "? is not a wildcard");
  assert.ok(globMatches("a.c", "a.c") && !globMatches("a.c", "abc"), "dots are literal");
  assert.ok(globMatches("f(x)[0]*", "f(x)[0]yz"), "regex characters are literal");
});

test("deny beats allow beats card, whatever the order of the lists", () => {
  const rules = { allow: ["*"], card: ["*"], deny: ["write_*"] };
  assert.equal(decide(rules, write, "trust"), "deny");
  assert.equal(decide(rules, read, "ask"), "allow");
  assert.equal(decide({ allow: ["write_thing"], card: ["write_*"] }, write, "ask"), "allow");
  assert.equal(decide({ card: ["*"] }, read, "trust"), "card", "a card rule applies even to a read-only tool");
  assert.equal(decide({ allow: ["*"], deny: ["*"] }, read, "trust"), "deny");
});

test("with no matching rule a read-only tool is allowed in every mode", () => {
  for (const mode of ["ask", "standard", "trust"] as const) {
    assert.equal(decide(undefined, read, mode), "allow", mode);
    assert.equal(decide({ allow: ["other"] }, read, mode), "allow", mode);
  }
});

test("with no matching rule a tool that is not read-only needs a card in ask and standard, and passes in trust", () => {
  assert.equal(decide(undefined, write, "ask"), "card");
  assert.equal(decide(undefined, write, "standard"), "card");
  assert.equal(decide(undefined, write, "trust"), "allow");
});

test("a tool with no annotations is not read-only", () => {
  assert.equal(isReadOnly(undefined, bare), false);
  assert.equal(isReadOnly({}, bare), false);
  assert.equal(decide({}, bare, "standard"), "card");
  assert.equal(decide({}, bare, "trust"), "allow");
  assert.equal(isReadOnly(undefined, { name: "x", annotations: { readOnlyHint: "yes" } }), false, "only a true boolean counts");
});

test("a readOnly glob makes a tool read-only; the server's own hint still counts", () => {
  const rules = { readOnly: ["get_*", "list_*"] };
  assert.equal(isReadOnly(rules, { name: "get_page" }), true);
  assert.equal(isReadOnly(rules, { name: "set_page" }), false);
  assert.equal(isReadOnly(rules, read), true);
  assert.equal(decide(rules, { name: "list_pages" }, "ask"), "allow");
  assert.equal(decide(rules, { name: "set_page" }, "ask"), "card");
  // A write-marked tool the human vouched for is read-only: the human's word is the stronger one.
  assert.equal(isReadOnly({ readOnly: ["write_thing"] }, write), true);
});

test("readOnly does not override a deny or card rule", () => {
  assert.equal(decide({ readOnly: ["get_*"], deny: ["get_secret"] }, { name: "get_secret" }, "trust"), "deny");
  assert.equal(decide({ readOnly: ["get_*"], card: ["get_secret"] }, { name: "get_secret" }, "trust"), "card");
});

test("a permission title names a forwarded tool only when the whole trimmed title is one of the known forms", () => {
  const servers = [{ name: "things", tools: ["read_thing", "write_thing"] }];
  const want = { server: "things", tool: "write_thing" };
  for (const title of ["things: write_thing", "  things: write_thing  ", "things:write_thing", "@things/write_thing", "mcp__things__write_thing", "things__write_thing", "things/write_thing", "write_thing (things MCP)"]) {
    assert.deepEqual(forwardedToolTitle(title, servers), want, title);
  }
  for (const title of ["echo things: write_thing", "rm -rf x # things__write_thing", "things: write_thing && ls", "things: write_thing\nrm x", "things: nothing", "other: write_thing", "", "things: "]) {
    assert.equal(forwardedToolTitle(title, servers), undefined, title);
  }
  assert.equal(forwardedToolTitle(undefined, servers), undefined);
  assert.equal(forwardedToolTitle("things: write_thing", []), undefined);
});

test("the conductor may not edit, delete, move or run a command; a request with no kind passes only when its title names a held MCP server", () => {
  const withReject = [
    { optionId: "allow", name: "Allow", kind: "allow_once" as const },
    { optionId: "no", name: "No", kind: "reject_once" as const },
  ];
  const reason = "the conductor does not change files or run commands; start a worker for it";
  for (const toolKind of ["edit", "delete", "move", "execute"]) {
    assert.deepEqual(conductorMayNot({ toolCallId: "t", title: "x", toolKind, options: withReject }), { outcome: "selected", optionId: "no", reason }, toolKind);
    assert.deepEqual(conductorMayNot({ toolCallId: "t", toolKind, options: [withReject[0]!] }), { outcome: "cancelled", reason }, `${toolKind} with no reject option`);
  }
  for (const toolKind of ["other", "read", "search", "think", "fetch"]) {
    assert.equal(conductorMayNot({ toolCallId: "t", title: "anything", toolKind, options: withReject }), undefined, toolKind);
  }
  // Kiro sends no kind. Its shell commands carry the command as the title; its MCP tools carry "@server/tool".
  for (const title of ['Add-Content -Path "README.md" -Value "x"', "Replace in File", "echo figma: x", "rm -rf build", "scripts/deploy", "", undefined]) {
    assert.deepEqual(conductorMayNot({ toolCallId: "t", title, options: withReject }), { outcome: "selected", optionId: "no", reason }, String(title));
  }
  for (const title of ["@tacet-conductor/worker_start", "tacet-conductor: worker_start", "github:get_issue", "mcp__github__get_issue", "get_issue (github MCP)"]) {
    assert.equal(conductorMayNot({ toolCallId: "t", title, options: withReject }, ["tacet-conductor", "github"]), undefined, title);
    assert.deepEqual(conductorMayNot({ toolCallId: "t", title, options: withReject }, []), { outcome: "selected", optionId: "no", reason }, `${title} without server`);
  }
});
