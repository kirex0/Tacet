/**
 * What the conductor may be allowed without a card. This is a security boundary: the conductor must not run a shell
 * command by any path, so the cases are the ways a command could look like a tool call.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PermissionRequest } from "../src/core/types.js";
import { conductorMayNot, evaluatePermission, mcpToolOfTitle } from "../src/policy/trust.js";

const options = [
  { optionId: "allow_once", name: "Allow", kind: "allow_once" },
  { optionId: "cancel", name: "Cancel", kind: "reject_once" },
];
const ask = (title: string | undefined, toolKind?: string): PermissionRequest => ({ toolCallId: "t", title, toolKind, options });
const SERVERS = ["tacet-conductor", "figma"];

test("mcpToolOfTitle reads the server and tool from each known shape", () => {
  assert.deepEqual(mcpToolOfTitle("mcp.tacet-conductor.worker_list"), { server: "tacet-conductor", tool: "worker_list" });
  assert.deepEqual(mcpToolOfTitle("  mcp.figma.get_file "), { server: "figma", tool: "get_file" });
  assert.deepEqual(mcpToolOfTitle("@figma/get_file"), { server: "figma", tool: "get_file" });
  assert.deepEqual(mcpToolOfTitle("figma: get_file"), { server: "figma", tool: "get_file" });
  assert.deepEqual(mcpToolOfTitle("figma:get_file"), { server: "figma", tool: "get_file" });
  assert.deepEqual(mcpToolOfTitle("mcp__figma__get_file"), { server: "figma", tool: "get_file" });
  assert.deepEqual(mcpToolOfTitle("get_file (figma MCP)"), { server: "figma", tool: "get_file" });
});

test("mcpToolOfTitle reads nothing from anything else", () => {
  for (const title of [undefined, "", "   ", "echo mcp.figma.get_file", "mcp.figma.get_file extra", "mcp.figma.get file", "mcp.figma.get_file.more", "mcp.figma", "mcp..x", "mcp.figma.", "rm -rf /", "figma get_file", "cat a: b"]) {
    assert.equal(mcpToolOfTitle(title), undefined, String(title));
  }
});

test("a title that names a tool on a server the conductor holds is allowed whatever the kind", () => {
  for (const kind of ["execute", "edit", "delete", "move", "other", undefined]) {
    assert.equal(conductorMayNot(ask("mcp.tacet-conductor.worker_list", kind), SERVERS), undefined, String(kind));
    assert.equal(conductorMayNot(ask("mcp.figma.get_file", kind), SERVERS), undefined, String(kind));
    assert.equal(conductorMayNot(ask("@figma/get_file", kind), SERVERS), undefined, String(kind));
  }
});

test("everything else the conductor asks for with a forbidden kind is refused as before", () => {
  const cases: Array<[string, PermissionRequest]> = [
    ["no title", ask(undefined, "execute")],
    ["a shell command", ask("npm test", "execute")],
    ["a command containing the shape", ask("echo mcp.tacet-conductor.worker_list", "execute")],
    ["a command chained after the shape", ask("mcp.tacet-conductor.worker_list; rm -rf x", "execute")],
    ["a command piped from the shape", ask("mcp.tacet-conductor.worker_list | sh", "execute")],
    ["spaces in the tool", ask("mcp.tacet-conductor.worker list", "execute")],
    ["extra segments", ask("mcp.tacet-conductor.worker_list.more", "execute")],
    ["another server", ask("mcp.github.create_issue", "execute")],
    ["another server, another shape", ask("@github/create_issue", "execute")],
    ["a path that looks like a server", ask("mcp.tacet-conductor/worker_list", "execute")],
    ["an edit of a file", ask("src/app.ts", "edit")],
    ["a delete", ask("mcp.github.create_issue", "delete")],
    ["a move", ask("a.ts", "move")],
  ];
  for (const [label, request] of cases) {
    const decision = conductorMayNot(request, SERVERS);
    assert.deepEqual(decision, { outcome: "selected", optionId: "cancel", reason: "the conductor does not change files or run commands; start a worker for it" }, label);
  }
});

test("the servers it is told it has are the only ones", () => {
  assert.equal(conductorMayNot(ask("mcp.figma.get_file", "execute"), ["tacet-conductor"])?.outcome, "selected");
  assert.equal(conductorMayNot(ask("mcp.figma.get_file", "execute"), [])?.outcome, "selected");
  assert.equal(conductorMayNot(ask("mcp.figma.get_file", "execute"))?.outcome, "selected", "no servers given, none allowed");
  assert.equal(conductorMayNot(ask("mcp.tacet-conductor.worker_list", "execute"), ["tacet-worker"])?.outcome, "selected");
});

test("a request with no kind is refused unless its title names a server the conductor holds", () => {
  assert.equal(conductorMayNot(ask("@tacet-conductor/worker_start"), ["tacet-conductor"])?.outcome, undefined);
  assert.equal(conductorMayNot(ask("@tacet-conductor/worker_start"), [])?.outcome, "selected");
  assert.equal(conductorMayNot(ask("unknown: tool"), ["tacet-conductor"])?.outcome, "selected");
  assert.equal(conductorMayNot(ask("src/app.ts"), [])?.outcome, "selected");
  assert.equal(conductorMayNot(ask(undefined), [])?.outcome, "selected");
  assert.equal(conductorMayNot(ask("src/app.ts", "read"), []), undefined);
});

test("a refusal with no reject option cancels", () => {
  assert.deepEqual(conductorMayNot({ toolCallId: "t", title: "npm test", toolKind: "execute", options: [] }, SERVERS), {
    outcome: "cancelled",
    reason: "the conductor does not change files or run commands; start a worker for it",
  });
});

test("defaultBlocklist catches git flags before push, rm root globs, and Remove-Item on drive roots", () => {
  const blocked = [
    "git -C repo push --force origin main",
    "git -c foo=bar push -f",
    "git --no-pager push origin +main:main",
    "rm -rf /*",
    "rm -rf ~/*",
    "Remove-Item C:\\ -Recurse -Force",
    "Remove-Item -Force -Recurse \"C:\\*\"",
    "Remove-Item -Recurse -Force /",
    "Remove-Item /* -Recurse -Force",
  ];
  for (const command of blocked) {
    assert.equal((evaluatePermission("trust", ask(command, "execute")) as { optionId: string }).optionId, "cancel", command);
  }
  const allowed = [
    "git -C repo push origin feature",
    "rm -rf ./dist",
    "rm -rf /tmp/build",
    "Remove-Item ./dist -Recurse -Force",
    "Remove-Item C:\\temp\\build -Recurse -Force",
  ];
  for (const command of allowed) {
    assert.equal((evaluatePermission("standard", ask(command, "execute")) as { optionId: string }).optionId, "allow_once", command);
  }
});
