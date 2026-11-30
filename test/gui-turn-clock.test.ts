import assert from "node:assert/strict";
import { test } from "node:test";
import { turnClock } from "../gui/src/turn-clock.js";

const T0 = Date.parse("2026-11-30T10:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

test("a turn that is busy shows its age only", () => {
  assert.deepEqual(turnClock(at(0), at(8), T0 + 10_000), { elapsed: "0:10" });
  assert.deepEqual(turnClock(at(0), at(30), T0 + 49_000), { elapsed: "0:49" });
});

test("after 20 seconds without activity it says so, and keeps counting", () => {
  assert.deepEqual(turnClock(at(0), at(0), T0 + 19_000), { elapsed: "0:19" });
  assert.deepEqual(turnClock(at(0), at(0), T0 + 20_000), { elapsed: "0:20", quiet: "no activity for 0:20", quietFor: "0:20" });
  assert.deepEqual(turnClock(at(0), at(5), T0 + 50_000), { elapsed: "0:50", quiet: "no activity for 0:45", quietFor: "0:45" });
});

test("after 2 minutes without activity it says the agent may not be answering", () => {
  assert.equal(turnClock(at(0), at(0), T0 + 119_000)?.stalled, undefined);
  const stalled = turnClock(at(0), at(0), T0 + 130_000);
  assert.equal(stalled?.stalled, "Still waiting on the agent. No activity for 2:10. You can interrupt it.");
  assert.equal(stalled?.elapsed, "2:10");
});

test("activity resets the quiet time but not the age", () => {
  assert.deepEqual(turnClock(at(0), at(300), T0 + 305_000), { elapsed: "5:05" });
});

test("an hour reads as h:mm:ss", () => {
  assert.equal(turnClock(at(0), at(3590), T0 + 3725_000)?.elapsed, "1:02:05");
});

test("no turn, or an unreadable start, shows nothing; an unreadable activity counts from the start", () => {
  assert.equal(turnClock(undefined, undefined, T0), undefined);
  assert.equal(turnClock("soon", at(0), T0), undefined);
  assert.equal(turnClock(at(0), undefined, T0 + 25_000)?.quiet, "no activity for 0:25");
});

test("a clock that runs behind the events does not show negative time", () => {
  assert.deepEqual(turnClock(at(10), at(10), T0), { elapsed: "0:00" });
});
