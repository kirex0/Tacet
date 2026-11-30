/**
 * What the page's state keeps about the conductor's turn and about verifications, rebuilt from events with no DOM.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GatewayEvent, Verification } from "../src/core/types.js";
import { initial, reduce, type State } from "../gui/src/reducer.js";

let seq = 0;
const ev = (e: Record<string, unknown>, at: string): GatewayEvent => ({ seq: ++seq, at, ...e }) as GatewayEvent;
const run = (events: GatewayEvent[]): State => events.reduce((state, event) => reduce(state, { type: "event", event }), { ...initial });
const t = (s: number) => new Date(Date.parse("2026-11-30T10:00:00Z") + s * 1000).toISOString();

test("a turn begins when the conductor starts thinking, and every sign of life moves its last activity", () => {
  const state = run([
    ev({ type: "conductor.state", state: "thinking" }, t(0)),
    ev({ type: "conductor.tool", title: "@tacet-conductor/start_worker" }, t(40)),
    ev({ type: "chat.delta", text: "Hel" }, t(70)),
  ]);
  assert.deepEqual(state.conductorTurn, { startedAt: t(0), lastActivityAt: t(70) });
});

test("thinking reported again is the same turn", () => {
  const state = run([ev({ type: "conductor.state", state: "thinking" }, t(0)), ev({ type: "conductor.state", state: "thinking" }, t(30))]);
  assert.deepEqual(state.conductorTurn, { startedAt: t(0), lastActivityAt: t(30) });
});

test("going idle ends the turn, and the next one starts fresh", () => {
  const idle = run([ev({ type: "conductor.state", state: "thinking" }, t(0)), ev({ type: "conductor.state", state: "idle" }, t(50))]);
  assert.equal(idle.conductorTurn, null);
  const again = reduce(idle, { type: "event", event: ev({ type: "conductor.state", state: "thinking" }, t(90)) });
  assert.deepEqual(again.conductorTurn, { startedAt: t(90), lastActivityAt: t(90) });
});

test("text or a tool while the conductor is not thinking starts no turn", () => {
  const state = run([ev({ type: "chat.delta", text: "x" }, t(0)), ev({ type: "conductor.tool", title: "t" }, t(1))]);
  assert.equal(state.conductorTurn, null);
});

test("the conductor's finished message counts as activity; the person's does not", () => {
  const state = run([
    ev({ type: "conductor.state", state: "thinking" }, t(0)),
    ev({ type: "chat.message", from: "conductor", text: "ok" }, t(30)),
    ev({ type: "chat.message", from: "human", text: "hm" }, t(60)),
  ]);
  assert.deepEqual(state.conductorTurn, { startedAt: t(0), lastActivityAt: t(30) });
});

const passed = (at: string, extra: Partial<Verification> = {}): Verification => ({ status: "passed", checks: [{ name: "typecheck", command: "npm run typecheck", passed: true, seconds: 4, output: "" }, { name: "test", command: "npm test", passed: true, seconds: 12, output: "" }], at, ...extra }) as Verification;
const changed = { changedChecks: [{ name: "test", script: "test", from: "node --test", to: "node --test test/api.test.js" }] };
const texts = (state: State) => state.lines.map((l) => ("text" in l ? l.text : ""));

test("a pass names the checks that ran and how long each took", () => {
  const state = run([ev({ type: "worker.checks", workerId: "ab12", verification: passed(t(0)) }, t(0))]);
  assert.deepEqual(texts(state), ["Checks passed on worker ab12's branch: typecheck (4s), test (12s)"]);
});

test("a changed check adds its own line right after the result", () => {
  const state = run([ev({ type: "worker.checks", workerId: "ab12", verification: passed(t(0), changed) }, t(0))]);
  assert.equal(texts(state).length, 2);
  assert.match(texts(state)[1]!, /^Worker ab12 changed what a check runs: test was "node --test", now "node --test test\/api\.test\.js"$/);
});

test("the same verification sent again does not repeat the changed line, a new one does", () => {
  const first = ev({ type: "worker.checks", workerId: "ab12", verification: passed(t(0), changed) }, t(0));
  let state = run([first, ev({ type: "worker.checks", workerId: "ab12", verification: passed(t(0), changed) }, t(1))]);
  assert.equal(texts(state).filter((l) => l.includes("changed what a check runs")).length, 1);
  state = reduce(state, { type: "event", event: ev({ type: "worker.checks", workerId: "ab12", verification: passed(t(30), changed) }, t(30)) });
  assert.equal(texts(state).filter((l) => l.includes("changed what a check runs")).length, 2);
});

test("replayed events add nothing twice", () => {
  const event = ev({ type: "worker.checks", workerId: "ab12", verification: passed(t(0), changed) }, t(0));
  const once = reduce({ ...initial }, { type: "event", event });
  assert.equal(reduce(once, { type: "event", event }), once);
});
