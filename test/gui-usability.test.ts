/**
 * Small usability fixes in the web GUI, with no DOM: what the page makes of a lost stream, which slash text is a mistyped
 * command, how the phone's navigation strip tells its edges apart, and what a worker's own status says.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { backoffMs, decide, probeOf } from "../gui/src/connection.js";
import { PHASE_LABEL, STATUS_LABEL } from "../gui/src/phase.js";
import { Inline } from "../gui/src/prose-view.js";
import { edgesOf, scrollFor } from "../gui/src/scroll.js";
import { unknownCommand, unknownCommandLine } from "../gui/src/slash.js";

test("an answer that is a 401 is signed out; no answer is down after the second miss; an answer with the stream closed reopens it", () => {
  assert.deepEqual(decide("unauthorized", 1, true), { link: "signed-out", reopen: false, retryMs: null });
  assert.deepEqual(decide("unauthorized", 5, false), { link: "signed-out", reopen: false, retryMs: null }, "asking again cannot help");
  assert.equal(decide("unreachable", 1, false).link, "reconnecting", "one miss is a blip");
  assert.equal(decide("unreachable", 2, false).link, "down");
  assert.equal(decide("unreachable", 9, true).link, "down");
  assert.equal(decide("unreachable", 3, true).reopen, false, "nothing to open a stream to");
  assert.deepEqual(decide("ok", 2, true), { link: "reconnecting", reopen: true, retryMs: 2000 }, "the browser gave up on the stream: a new one");
  assert.equal(decide("ok", 2, false).reopen, false, "the browser is still retrying by itself");
  assert.equal(decide("ok", 1, false).link, "reconnecting", "live only once the stream itself opens");
});

test("the probe backs off gently, from 1 s to 15 s, and keeps asking", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 50].map(backoffMs), [1000, 2000, 4000, 8000, 15_000, 15_000, 15_000]);
  assert.equal(backoffMs(0), 1000);
  for (const probe of ["ok", "unreachable"] as const) assert.ok(decide(probe, 40, false).retryMs! <= 15_000);
});

test("only a 401 reads as a sign-in that is no good; a proxy's 502 or a refused connection is no answer", () => {
  assert.equal(probeOf(undefined), "ok");
  assert.equal(probeOf({ status: 401 }), "unauthorized");
  assert.equal(probeOf({ status: 502 }), "unreachable");
  assert.equal(probeOf({ status: 500 }), "unreachable");
  assert.equal(probeOf({}), "unreachable");
});

const flows = [{ name: "/review-pr" }, { name: "deploy" }];

test("a mistyped command is unknown; Tacet's own commands, aliases and the agent's workflows are not", () => {
  assert.equal(unknownCommand("/frobnicate", flows), "/frobnicate");
  assert.equal(unknownCommand("  /frobnicate  ", flows), "/frobnicate");
  assert.equal(unknownCommand("/frobnicate with some words", flows), "/frobnicate");
  assert.equal(unknownCommand("/Frob-nicate", flows), "/Frob-nicate", "as typed");
  for (const known of ["/clear", "/help", "/models", "/schedule", "/theme dark", "/board", "/a an answer", "/stop w1 now", "/review-pr 12", "/deploy", "/DEPLOY"]) assert.equal(unknownCommand(known, flows), undefined, known);
  assert.equal(unknownCommand("/ui", flows), "/ui", "the terminal's command is not one here");
  assert.equal(unknownCommandLine("/frobnicate"), "Unknown command /frobnicate. Type / to see the commands.");
});

test("text that starts with a slash but is not a lone word of letters and dashes is chat", () => {
  for (const chat of ["/src/app.ts is broken", "//", "// comment", "/", "/ alone", "/-", "/2fa", "/v2 api", "/etc/hosts", "/a.b", "hello /frobnicate", "/tmp:x", "/foo_bar"]) assert.equal(unknownCommand(chat, flows), undefined, chat);
});

test("with the agent's workflows not read, no word is called unknown", () => {
  assert.equal(unknownCommand("/frobnicate", undefined), undefined);
});

test("a strip knows which sides have more to scroll to", () => {
  assert.deepEqual(edgesOf({ scrollLeft: 0, clientWidth: 340, scrollWidth: 560 }), { start: false, end: true });
  assert.deepEqual(edgesOf({ scrollLeft: 100, clientWidth: 340, scrollWidth: 560 }), { start: true, end: true });
  assert.deepEqual(edgesOf({ scrollLeft: 220, clientWidth: 340, scrollWidth: 560 }), { start: true, end: false });
  assert.deepEqual(edgesOf({ scrollLeft: 219.5, clientWidth: 340, scrollWidth: 560 }), { start: true, end: false }, "a fraction of a pixel is not more");
  assert.deepEqual(edgesOf({ scrollLeft: 0, clientWidth: 800, scrollWidth: 800 }), { start: false, end: false }, "nothing to scroll");
});

test("the current tab is scrolled into view by the least that shows it with room around it", () => {
  const strip = { scrollLeft: 0, clientWidth: 340, scrollWidth: 700 };
  assert.equal(scrollFor({ left: 10, width: 100 }, strip), 0, "already in view");
  assert.equal(scrollFor({ left: 450, width: 100 }, strip), 450 + 100 + 28 - 340, "the last tab brings its right side into view");
  assert.equal(scrollFor({ left: 600, width: 100 }, strip), 360, "never past the end");
  assert.equal(scrollFor({ left: 40, width: 100 }, { ...strip, scrollLeft: 300 }), 12, "coming back left");
  assert.equal(scrollFor({ left: 5, width: 100 }, { ...strip, scrollLeft: 300 }), 0, "never before the start");
  assert.equal(scrollFor({ left: 300, width: 100 }, { scrollLeft: 0, clientWidth: 800, scrollWidth: 800 }), 0, "a strip that fits stays put");
});

test("one worker's status says Stopped where the Board's lane says Closed, and is otherwise the same", () => {
  assert.equal(STATUS_LABEL.stopped, "Stopped");
  assert.equal(STATUS_LABEL.failed, "Failed");
  assert.equal(PHASE_LABEL.stopped, "Closed", "the shared label is left as it was");
  for (const phase of ["working", "waiting", "ready", "failed"] as const) assert.equal(STATUS_LABEL[phase], PHASE_LABEL[phase]);
});

test("a line inside a heading takes bold and code, as a card's heading and suggestion do, and shows nothing else as markup", () => {
  const out = renderToStaticMarkup(createElement("h3", null, createElement(Inline, { text: "Add schedule **nightly** at `02:00` <b>now</b>" })));
  assert.equal(out, "<h3>Add schedule <strong>nightly</strong> at <code>02:00</code> &lt;b&gt;now&lt;/b&gt;</h3>");
});
