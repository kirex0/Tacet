/**
 * A worker's recent steps, with no DOM: what the adapter keeps of a shell call, how the reducer folds it, and how a command step reads.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMAND_CHARS, DESCRIPTION_CHARS, normalizeUpdate } from "../src/adapters/acp.js";
import type { GatewayEvent } from "../src/core/types.js";
import { initial, reduce } from "../gui/src/reducer.js";
import { commandLine, commandOutcome, duration, foldStep, isCommand, isLong, outputLabel, type Step } from "../gui/src/steps.js";

const ev = (e: Record<string, unknown>, at: string, seq = 1): GatewayEvent => ({ seq, at, ...e }) as GatewayEvent;

test("normalizeUpdate keeps a shell call's command, description, output tail and exit code", () => {
  // claude-agent-acp, to a client without a terminal: the command is the title and in rawInput, the description is display text.
  const started = normalizeUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "b1",
    title: "npm test",
    kind: "execute",
    status: "pending",
    rawInput: { command: "npm test", description: "Run the tests" },
    content: [{ type: "content", content: { type: "text", text: "Run the tests" } }],
  } as never);
  assert.equal(started.kind, "tool");
  if (started.kind !== "tool") return;
  assert.equal(started.command, "npm test");
  assert.equal(started.description, "Run the tests");
  assert.equal(started.output, undefined, "the description is not output");

  const failed = normalizeUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "b1",
    status: "failed",
    content: [{ type: "content", content: { type: "text", text: "```console\nExit code 2\nnot ok 1 - parses\n```" } }],
  } as never);
  if (failed.kind !== "tool") return assert.fail();
  assert.equal(failed.exitCode, 2);
  assert.equal(failed.output, "not ok 1 - parses");

  const passed = normalizeUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "b1",
    kind: "execute",
    status: "completed",
    _meta: { terminal_exit: { exit_code: 0 } },
    content: [{ type: "content", content: { type: "text", text: "```console\n" + Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n") + "\n```" } }],
  } as never);
  if (passed.kind !== "tool") return assert.fail();
  assert.equal(passed.exitCode, 0);
  assert.equal(passed.output?.split("\n").length, 40, "only the tail travels");
  assert.ok(passed.output?.endsWith("line 99"));

  // Another agent: the command as an argument list, the result in rawOutput.
  const other = normalizeUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    kind: "execute",
    status: "completed",
    rawInput: { command: ["git", "status"] },
    rawOutput: { stdout: "clean", exit_code: 0 },
  } as never);
  if (other.kind !== "tool") return assert.fail();
  assert.equal(other.command, "git status");
  assert.equal(other.output, "clean");
  assert.equal(other.exitCode, 0);

  const read = normalizeUpdate({ sessionUpdate: "tool_call", toolCallId: "r1", title: "Read a.ts", kind: "read", rawInput: { path: "a.ts" } } as never);
  if (read.kind !== "tool") return assert.fail();
  assert.equal(read.command, undefined, "a call that is not a command carries none of it");
  assert.equal(read.output, undefined);
});

test("the reducer folds a command's updates into one step and times it by event time", () => {
  let state = reduce(initial, { type: "event", event: ev({ type: "worker.update", workerId: "w1", update: { kind: "tool", toolCallId: "b1", title: "npm test", toolKind: "execute", status: "in_progress", command: "npm test", description: "Run the tests" } }, "2026-11-25T10:00:00.000Z", 1) });
  state = reduce(state, { type: "event", event: ev({ type: "worker.update", workerId: "w1", update: { kind: "tool", toolCallId: "b1", status: "completed", output: "ok", exitCode: 0 } }, "2026-11-25T10:00:02.500Z", 2) });
  const steps = state.tools.w1!;
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0], {
    id: "b1",
    title: "npm test",
    status: "completed",
    kind: "execute",
    command: "npm test",
    description: "Run the tests",
    output: "ok",
    exitCode: 0,
    startedAt: "2026-11-25T10:00:00.000Z",
    endedAt: "2026-11-25T10:00:02.500Z",
  });
  assert.deepEqual(commandOutcome(steps[0]!), { tone: "passed", label: "passed · 2.5s" });
});

test("foldStep ignores an unknown call without a title and keeps the last twelve", () => {
  assert.deepEqual(foldStep([], { toolCallId: "x", status: "completed" }, "2026-11-25T10:00:00.000Z"), []);
  let steps: Step[] = [];
  for (let i = 0; i < 15; i++) steps = foldStep(steps, { toolCallId: `t${i}`, title: `Step ${i}`, status: "in_progress" }, "2026-11-25T10:00:00.000Z");
  assert.equal(steps.length, 12);
  assert.equal(steps[0]!.id, "t3");
  assert.equal(steps[0]!.endedAt, undefined, "an unfinished step has no end");
});

test("a command step reads its outcome from the status and the exit code", () => {
  const base: Step = { id: "b", title: "make", status: "in_progress", kind: "execute", startedAt: "2026-11-25T10:00:00.000Z" };
  assert.deepEqual(commandOutcome(base), { tone: "running", label: "running" });
  assert.deepEqual(commandOutcome({ ...base, status: "pending" }), { tone: "running", label: "pending" });
  const ended = { ...base, endedAt: "2026-11-25T10:01:05.000Z" };
  assert.deepEqual(commandOutcome({ ...ended, status: "failed", exitCode: 1 }), { tone: "failed", label: "failed · exit 1 · 1m 05s" });
  assert.deepEqual(commandOutcome({ ...ended, status: "failed" }), { tone: "failed", label: "failed · 1m 05s" });
  assert.deepEqual(commandOutcome({ ...ended, status: "completed", exitCode: 3 }), { tone: "failed", label: "failed · exit 3 · 1m 05s" }, "a failing code fails whatever the status");
  assert.deepEqual(commandOutcome({ ...ended, status: "completed" }), { tone: "done", label: "done · 1m 05s" }, "no code is not a pass");
});

test("command helpers: detection, the line shown, length, duration and the output label", () => {
  assert.equal(isCommand({ id: "a", title: "ls", status: "completed", kind: "execute" }), true);
  assert.equal(isCommand({ id: "a", title: "Run", status: "completed", command: "ls" }), true);
  assert.equal(isCommand({ id: "a", title: "Read a.ts", status: "completed", kind: "read" }), false);
  assert.equal(commandLine({ id: "a", title: "Run `ls`", status: "completed", command: " ls -la " }), "ls -la");
  assert.equal(commandLine({ id: "a", title: "npm test", status: "completed", kind: "execute" }), "npm test");
  assert.equal(isLong("npm test"), false);
  assert.equal(isLong("cat <<EOF\nx\nEOF"), true);
  assert.equal(isLong("x".repeat(141)), true);
  assert.equal(duration("2026-11-25T10:00:00.000Z", "2026-11-25T10:00:00.400Z"), "0.4s");
  assert.equal(duration("2026-11-25T10:00:00.000Z", "2026-11-25T10:00:12.400Z"), "12s");
  assert.equal(duration("2026-11-25T10:00:00.000Z", undefined), undefined);
  assert.equal(duration("nonsense", "2026-11-25T10:00:00.000Z"), undefined);
  assert.equal(outputLabel("one"), "Output · 1 line");
  assert.equal(outputLabel("a\nb\nc"), "Output · last 3 lines");
});

test("normalizeUpdate takes one combined output from rawOutput, not every field that repeats it", () => {
  const tool = (rawOutput: unknown) => {
    const update = normalizeUpdate({ sessionUpdate: "tool_call_update", toolCallId: "c", kind: "execute", status: "completed", rawOutput } as never);
    return update.kind === "tool" ? update.output : assert.fail();
  };
  assert.equal(tool({ stdout: "hello", aggregated_output: "hello", formatted_output: "hello" }), "hello", "codex: aggregated output wins");
  assert.equal(tool({ stdout: "out", formatted_output: "formatted" }), "formatted");
  assert.equal(tool({ stdout: "out", output: "both" }), "both");
  assert.equal(tool({ stdout: "out", stderr: "err" }), "out\nerr", "separate streams are joined");
  assert.equal(tool({ stderr: "err only" }), "err only");
});

test("normalizeUpdate reads an \"Exit code N\" prefix only from a failed call", () => {
  const text = "```console\nExit code 3\nmore\n```";
  const completed = normalizeUpdate({ sessionUpdate: "tool_call_update", toolCallId: "e", kind: "execute", status: "completed", content: [{ type: "content", content: { type: "text", text } }] } as never);
  if (completed.kind !== "tool") return assert.fail();
  assert.equal(completed.exitCode, undefined, "in a completed call it is the command's own output");
  assert.equal(completed.output, "Exit code 3\nmore");
  const failed = normalizeUpdate({ sessionUpdate: "tool_call_update", toolCallId: "e", status: "failed", content: [{ type: "content", content: { type: "text", text } }] } as never);
  if (failed.kind !== "tool") return assert.fail();
  assert.equal(failed.exitCode, 3);
  assert.equal(failed.output, "more");
});

test("normalizeUpdate caps a long command and description, and the step says the command was shortened", () => {
  const heredoc = `cat > big.txt <<'EOF'\n${"x".repeat(50_000)}\nEOF`;
  const update = normalizeUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "h",
    title: heredoc,
    kind: "execute",
    status: "pending",
    rawInput: { command: heredoc, description: "d".repeat(1000) },
  } as never);
  if (update.kind !== "tool") return assert.fail();
  assert.equal(update.command, heredoc.slice(0, COMMAND_CHARS));
  assert.equal(update.commandTruncated, true);
  assert.equal(update.description?.length, DESCRIPTION_CHARS);
  assert.ok(update.description?.endsWith("…"));
  assert.equal(update.title?.length, COMMAND_CHARS, "claude-agent-acp's title is the command, so it is capped too");
  assert.ok(JSON.stringify(update).length < 2 * COMMAND_CHARS + DESCRIPTION_CHARS + 1000, "the stored event stays a few KB, not 50");

  const short = normalizeUpdate({ sessionUpdate: "tool_call", toolCallId: "s", title: "ls", kind: "execute", rawInput: { command: "ls", description: "List" } } as never);
  if (short.kind !== "tool") return assert.fail();
  assert.equal(short.commandTruncated, undefined);
  assert.equal(short.description, "List");

  // The flag survives later updates that carry no input, and makes the step expandable however short the kept text looks.
  let steps = foldStep([], update, "2026-11-25T10:00:00.000Z");
  steps = foldStep(steps, { toolCallId: "h", status: "completed" }, "2026-11-25T10:00:01.000Z");
  assert.equal(steps[0]!.commandTruncated, true);
  assert.equal(isLong("short", true), true);

  // An agent that sends no command in its input is shown by its title, which is capped too, so it is marked as well.
  const titled = normalizeUpdate({ sessionUpdate: "tool_call", toolCallId: "t", title: heredoc, kind: "execute", status: "pending" } as never);
  if (titled.kind !== "tool") return assert.fail();
  assert.equal(titled.command, undefined);
  assert.equal(titled.title?.length, COMMAND_CHARS);
  assert.equal(titled.commandTruncated, true);
  const titledSteps = foldStep(foldStep([], titled, "2026-11-25T10:00:00.000Z"), { toolCallId: "t", status: "completed" }, "2026-11-25T10:00:01.000Z");
  assert.equal(titledSteps[0]!.commandTruncated, true);
  assert.equal(commandLine(titledSteps[0]!).length, COMMAND_CHARS);
  const plainTitle = normalizeUpdate({ sessionUpdate: "tool_call", toolCallId: "p", title: "ls", kind: "execute" } as never);
  assert.equal(plainTitle.kind === "tool" && plainTitle.commandTruncated, undefined);
  assert.equal(isLong("short"), false);
});
