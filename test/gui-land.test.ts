/** Landing a task in the person's branch, on the page: lines, labels, the button, the card's option styling and the reducer. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, GatewayEvent } from "../src/core/types.js";
import { OUTCOME_LABEL, askText, refreshesOn } from "../gui/src/dashboard.js";
import { integrationBranch, landButton, landedLine, landFailedLine, landRowKey, optionRoles, outcomeTitle, visibleLandProblem } from "../gui/src/land.js";
import { initial, reduce } from "../gui/src/reducer.js";

const ev = (e: Record<string, unknown>, seq = 1): GatewayEvent => ({ seq, at: "2026-11-30T10:00:00.000Z", ...e }) as GatewayEvent;
const step = (s: typeof initial, event: GatewayEvent) => reduce(s, { type: "event", event });
const row = { task: "notes-app", canLand: true, landBranch: "master" };

test("the chat's two lines", () => {
  assert.equal(landedLine({ task: "notes-app", branch: "master", sha: "a1b2c3d4e5f60718" }), "notes-app is now in master (a1b2c3d).");
  assert.deepEqual(landFailedLine({ reason: "notes-app does not merge cleanly into master: server.js. Nothing was changed.", restored: true }), { text: "notes-app does not merge cleanly into master: server.js. Nothing was changed.", error: false });
  assert.equal(landFailedLine({ reason: "x", restored: false }).error, true, "a folder left changed is an error line");
});

test("outcome labels and tooltips say where the work is", () => {
  assert.equal(OUTCOME_LABEL.landed, "In your branch");
  assert.equal(OUTCOME_LABEL.unlanded, "Not in your branch");
  assert.equal(outcomeTitle({ task: "Notes App!", landing: "unlanded", landBranch: "master" }), "Its work is on tacet/notes-app, not in master.");
  assert.equal(outcomeTitle({ task: "notes-app", landing: "unlanded" }), "Its work is on tacet/notes-app, not in your branch.");
  assert.equal(outcomeTitle({ task: "notes-app", landing: "landed" }), undefined);
  assert.equal(integrationBranch("A  b__c"), "tacet/a-b-c");
  assert.match(askText({ kind: "quiet", taskId: "t1" } as never), /not in your branch/);
  assert.doesNotMatch(askText({ kind: "quiet", taskId: "t1" } as never), /landed/);
});

test("the Land button: shown, sending, checking, hidden", () => {
  const idle = { phase: "idle" } as const;
  assert.deepEqual(landButton(row, idle, undefined, false), { show: true, label: "Land in master", disabled: false, name: "Land notes-app in master" });
  assert.equal(landButton({ ...row, canLand: false, landBranch: undefined }, idle, undefined, false).show, false);
  assert.equal(landButton(row, idle, undefined, true).show, false, "hidden while the gateway is down");
  const sending = landButton(row, { phase: "sending" }, undefined, false);
  assert.equal(sending.disabled, true);
  assert.equal(sending.label, "Land in master");
  const checking = { phase: "checking", sinceSeq: 10 } as const;
  assert.deepEqual(landButton(row, checking, undefined, false), { show: true, label: "Checking…", disabled: true, name: "Checking notes-app before landing it in master" });
  assert.equal(landButton(row, checking, 10, false).disabled, true, "an event from before the request does not end it");
  assert.equal(landButton(row, checking, 11, false).disabled, false, "a newer card or failure does");
  assert.equal(landButton(row, checking, 11, false).label, "Land in master");
});

test("a refusal is shown only while the row is as it was", () => {
  const t = { outcome: "unlanded", landing: "unlanded", canLand: true, landBranch: "master", lastActivity: "a" } as const;
  const problem = { text: "Your project folder has uncommitted changes.", key: landRowKey(t) };
  assert.equal(visibleLandProblem(problem, landRowKey(t)), problem.text);
  assert.equal(visibleLandProblem(problem, landRowKey({ ...t, lastActivity: "b" })), undefined);
  assert.equal(visibleLandProblem(problem, landRowKey({ ...t, canLand: false })), undefined);
  assert.equal(visibleLandProblem(undefined, "x"), undefined);
});

const card = (extra: Partial<Card>): Card => ({ id: "c1", status: "open", createdAt: "2026-11-30T10:00:00.000Z", kind: "land", title: "t", body: "b", allowText: false, options: [{ id: "merge", label: "Merge into master" }, { id: "no", label: "Not now" }], ...extra });

test("option roles: merge is primary, or the default is and the rest are cautious", () => {
  assert.deepEqual(optionRoles(card({})), { merge: "primary" });
  assert.deepEqual(optionRoles(card({ defaultOption: "no", options: [{ id: "merge", label: "Merge anyway" }, { id: "no", label: "Not now" }] })), { merge: "caution", no: "primary" });
  assert.deepEqual(optionRoles(card({ kind: "question" })), {}, "other cards keep plain options");
  assert.deepEqual(optionRoles(card({ kind: "question", defaultOption: "a", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] })), { a: "primary", b: "caution" }, "defaultOption works on any card");
  assert.deepEqual(optionRoles(card({ defaultOption: "missing" })), { merge: "primary" }, "an unknown default is ignored");
});

test("the dashboard reads again on both events", () => {
  assert.deepEqual(refreshesOn(ev({ type: "task.landed", task: "t", branch: "master", sha: "abc" })), ["tasks", "attention", "metrics"]);
  assert.deepEqual(refreshesOn(ev({ type: "task.land_failed", task: "t", reason: "r", files: [], restored: true })), ["tasks", "attention", "metrics"]);
});

test("the reducer: lines, error styling and what ends a Checking… wait", () => {
  let s = step(initial, ev({ type: "task.landed", task: "notes-app", branch: "master", sha: "a1b2c3d4e5" }, 5));
  assert.deepEqual(s.lines.at(-1), { seq: 5, at: "2026-11-30T10:00:00.000Z", who: "info", text: "notes-app is now in master (a1b2c3d)." });
  assert.equal(s.landSeen["notes-app"], 5);
  s = step(s, ev({ type: "task.land_failed", task: "notes-app", reason: "It cannot be done.", files: [], restored: true }, 6));
  assert.equal((s.lines.at(-1) as { error?: boolean }).error, undefined);
  s = step(s, ev({ type: "task.land_failed", task: "other", reason: "Left changed.", files: ["a"], restored: false }, 7));
  assert.equal((s.lines.at(-1) as { error?: boolean }).error, true);
  assert.equal(s.landSeen.other, 7);
  s = step(s, ev({ type: "card.raised", card: card({ id: "c9", taskId: "third" }) }, 8));
  assert.equal(s.landSeen.third, 8);
  s = step(s, ev({ type: "card.raised", card: card({ id: "c10", kind: "question", taskId: "fourth" }) }, 9));
  assert.equal(s.landSeen.fourth, undefined, "only a land card ends the wait");
  assert.ok(s.lines.every((l) => l.who === "info"), "both events are notes, not chat messages");
});
