/** Why an agent was chosen, as the web GUI and the terminal show it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Card, GatewayEvent, GatewayEventBody, WorkerInfo } from "../src/core/types.js";
import { OptionText } from "../gui/src/option-text.js";
import { initial, reduce, type State } from "../gui/src/reducer.js";
import { cardText, startedText } from "../src/tui/cards.js";

let seq = 0;
const ev = (body: GatewayEventBody) => ({ ...body, seq: ++seq, at: "2026-12-31T10:00:00.000Z" }) as GatewayEvent;
const run = (events: GatewayEvent[]): State => events.reduce((state, event) => reduce(state, { type: "event", event }), { ...initial });
const said = (state: State) => state.lines.map((line) => ("text" in line ? line.text : ""));
const text = 'Started "Login form" on codex. Frontend work: 9 of 11 clean, against 6 of 10 for claude-code.';
const worker = (extra: Partial<WorkerInfo> = {}): WorkerInfo => ({ id: "ab12", taskId: "APP-1", profile: "codex", agent: "codex", cwd: "/x", isolated: true, state: "running", turns: 1, startedAt: "2026-12-31T10:00:00.000Z", tags: [], label: "Login form", ...extra });
const chosen = worker({ choice: { why: "lead", text } });

test("a chosen worker's sentence is in the chat once, also when it starts again", () => {
  const state = run([ev({ type: "worker.started", worker: chosen }), ev({ type: "worker.started", worker: chosen })]);
  assert.equal(said(state).filter((line) => line === text).length, 1);
});

test("a worker nobody chose for says what it did before", () => {
  assert.deepEqual(said(run([ev({ type: "worker.started", worker: worker() })])), ["Worker ab12 started on APP-1 (codex)"]);
});

const card: Card = {
  id: "c1", kind: "agent_choice", title: "Which agent should work on APP-1?", body: "Several agents are set up.", status: "open", allowText: false, createdAt: "2026-12-31T10:00:00.000Z",
  options: [
    { id: "use:claude-code", label: "Use claude-code for this task", detail: "Frontend work: 6 of 10 clean" },
    { id: "use:codex", label: "Use codex for this task", detail: "Frontend work: 9 of 11 clean", lead: true },
    { id: "always:codex", label: "Always use codex for all work" },
  ],
} as Card;

test("the web card shows each agent's record inside its button, and names the best one in words", () => {
  const buttons = card.options.map((option) => renderToStaticMarkup(createElement(OptionText, { option })).replace(/<[^>]+>/g, ""));
  assert.deepEqual(buttons, [
    "Use claude-code for this task Frontend work: 6 of 10 clean",
    "Use codex for this task Best record Frontend work: 9 of 11 clean",
    "Always use codex for all work",
  ]);
});

test("the terminal card shows the same", () => {
  const lines = cardText(card, 100, 0);
  assert.ok(lines.includes("1. Use claude-code for this task"));
  assert.ok(lines.includes("   Frontend work: 6 of 10 clean"));
  assert.ok(lines.includes("   Best record. Frontend work: 9 of 11 clean"));
  assert.equal(lines[lines.indexOf("3. Always use codex for all work") + 1], "press a number");
});

test("the terminal says why once, and otherwise what it said before", () => {
  assert.equal(startedText(chosen, [], '"Login form"'), text.replace("Started", "started"));
  assert.equal(startedText(chosen, [chosen], '"Login form"'), 'worker "Login form" started on APP-1 (codex)');
  assert.equal(startedText(worker({ model: "m1" }), [], '"Login form"'), 'worker "Login form" started on APP-1 (codex, m1)');
});
