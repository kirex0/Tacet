/**
 * The mockup card's logic with no DOM: the workers and versions a card follows, the state it is in, how a page is fitted
 * into its stage, what the card has seen arrive, and the clock.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkerFile, WorkerInfo } from "../src/core/types.js";
import {
  advance,
  announcement,
  cardKind,
  elapsed,
  fitFrame,
  formatClock,
  frameKey,
  handoffChain,
  isWaiting,
  loadAction,
  MAX_REMOUNTS,
  NOTHING_SEEN,
  refusalSentence,
  shownVersion,
  stripSince,
  stripText,
  versionKey,
  versionsOf,
  versionSwitch,
  type CardKind,
  type Version,
} from "../gui/src/mockup.js";

const T = (minutes: number) => new Date(Date.UTC(2026, 10, 30, 10, minutes)).toISOString();

const worker = (id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo =>
  ({ id, taskId: "t1", agent: "claude", state: "running", turns: 1, startedAt: T(0), tags: [], isolated: true, ...extra }) as WorkerInfo;

/** A worker that has reported done and is idle. */
const reported = (id: string, at: number, extra: Partial<WorkerInfo> = {}) => worker(id, { state: "idle", lastReport: { status: "done", summary: "Done.", structured: true, at: T(at) }, ...extra });

const file = (path: string, at: number, extra: Partial<WorkerFile> = {}): WorkerFile => ({
  id: `id-${path}`,
  path,
  outside: false,
  change: "created",
  kind: "document",
  sources: ["declared"],
  artifact: { title: path },
  size: 100,
  binary: false,
  added: null,
  removed: null,
  updatedAt: T(at),
  available: true,
  ...extra,
});

const lists = (map: Record<string, WorkerFile[]>) => Object.fromEntries(Object.entries(map).map(([id, files]) => [id, { files }]));

const versionsFor = (chain: WorkerInfo[], map: Record<string, WorkerFile[]>) => versionsOf(chain, lists(map));

test("a card follows a worker's hand-offs to the end, and a loop or a missing worker ends the chain", () => {
  const a = worker("a", { handedTo: "b" });
  const b = worker("b", { handedTo: "c" });
  const c = worker("c");
  const all = { a, b, c };
  assert.deepEqual(handoffChain("a", all).map((w) => w.id), ["a", "b", "c"]);
  assert.deepEqual(handoffChain("b", all).map((w) => w.id), ["b", "c"]);
  assert.deepEqual(handoffChain("nobody", all), []);
  assert.deepEqual(handoffChain("a", { a: worker("a", { handedTo: "gone" }) }).map((w) => w.id), ["a"], "an unknown next worker ends it");
  const loop = { a: worker("a", { handedTo: "b" }), b: worker("b", { handedTo: "a" }) };
  assert.deepEqual(handoffChain("a", loop).map((w) => w.id), ["a", "b"], "a cycle is cut");
  assert.deepEqual(handoffChain("a", { a: worker("a", { handedTo: "a" }) }).map((w) => w.id), ["a"]);
});

test("versions are declared HTML files that are not deleted, oldest first, numbered from one", () => {
  const w = worker("a");
  const found = versionsFor([w], {
    a: [
      file("settings-v2.html", 20),
      file("settings.html", 10),
      file("notes.md", 5),
      file("plain.html", 6, { artifact: undefined }),
      file("gone.html", 7, { change: "deleted" }),
      file("diagram.svg", 8),
      file("old.htm", 12),
    ],
  });
  assert.deepEqual(found.map((v) => [v.n, v.file.path]), [[1, "settings.html"], [2, "old.htm"], [3, "settings-v2.html"]]);
  assert.deepEqual(versionsFor([w], { a: [] }), []);
  assert.deepEqual(versionsOf([w], {}), [], "a list not read yet gives none");
});

test("versions are gathered across a hand-off chain and an unavailable file keeps its number", () => {
  const chain = [worker("a", { handedTo: "b" }), worker("b")];
  const found = versionsFor(chain, { a: [file("one.html", 10, { available: false }), file("two.html", 20)], b: [file("three.html", 30)] });
  assert.deepEqual(found.map((v) => [v.n, v.workerId, v.file.path, v.file.available]), [
    [1, "a", "one.html", false],
    [2, "a", "two.html", true],
    [3, "b", "three.html", true],
  ]);
  // The same path in two workers is two versions: ids are only unique within a worker.
  const twice = versionsFor(chain, { a: [file("page.html", 10)], b: [file("page.html", 20)] });
  assert.equal(twice.length, 2);
  assert.notEqual(twice[0]!.key, twice[1]!.key);
  assert.equal(twice[0]!.key, versionKey("a", "id-page.html"));
});

test("a file declared again under the same name keeps its number, and its frame key moves with updatedAt", () => {
  const w = worker("a");
  const before = versionsOf([w], lists({ a: [file("a.html", 10), file("b.html", 20)] }));
  const known = before.map((v) => v.key);
  const again = versionsOf([w], lists({ a: [file("a.html", 30), file("b.html", 20)] }), known);
  assert.deepEqual(again.map((v) => [v.n, v.file.path]), [[1, "a.html"], [2, "b.html"]], "no new button, and v1 is still v1");
  assert.equal(again.length, before.length);
  assert.notEqual(frameKey("a", before[0]!.file), frameKey("a", again[0]!.file), "the frame is mounted again");
  assert.equal(frameKey("a", before[1]!.file), frameKey("a", again[1]!.file));
  assert.equal(again[0]!.key, before[0]!.key);
  // Read fresh, with nothing remembered, the order follows the times.
  assert.deepEqual(versionsOf([w], lists({ a: [file("a.html", 30), file("b.html", 20)] })).map((v) => v.file.path), ["b.html", "a.html"]);
  // A file the card has not met comes after those it has.
  const newer = versionsOf([w], lists({ a: [file("a.html", 30), file("b.html", 20), file("c.html", 25)] }), known);
  assert.deepEqual(newer.map((v) => v.file.path), ["a.html", "b.html", "c.html"]);
});

test("the shown version is the one picked, else the one changed most recently", () => {
  const w = worker("a");
  const found = versionsFor([w], { a: [file("a.html", 10), file("b.html", 20)] });
  assert.equal(shownVersion(found, undefined)?.file.path, "b.html");
  assert.equal(shownVersion(found, found[0]!.key)?.file.path, "a.html");
  assert.equal(shownVersion(found, "gone")?.file.path, "b.html", "a version that left the list is not held on to");
  assert.equal(shownVersion([], undefined), undefined);
  // A file declared again is the newest, wherever its number sits.
  const again = versionsOf([w], lists({ a: [file("a.html", 30), file("b.html", 20)] }), found.map((v) => v.key));
  assert.equal(shownVersion(again, undefined)?.file.path, "a.html");
});

test("the version switch is hidden for one, buttons to six, and a list beyond", () => {
  assert.deepEqual([0, 1, 2, 6, 7].map(versionSwitch), ["none", "none", "buttons", "buttons", "select"]);
});

const stateOf = (chain: WorkerInfo[], files: WorkerFile[], refused = false): CardKind => {
  const versions = versionsFor(chain, { [chain[0]!.id]: files });
  return cardKind({ chain, versions, shown: shownVersion(versions, undefined), refused });
};

test("with no version, the card is building, waiting or showing that none came back", () => {
  assert.equal(stateOf([worker("a")], []), "building");
  assert.equal(stateOf([worker("a", { state: "starting" })], []), "building");
  assert.equal(stateOf([worker("a", { waitingOn: "q1" })], []), "waiting");
  assert.equal(stateOf([reported("a", 5)], []), "none", "reported without a mockup");
  assert.equal(stateOf([worker("a", { state: "stopped" })], []), "none");
  assert.equal(stateOf([worker("a", { state: "failed", error: "boom" })], []), "none");
  assert.equal(cardKind({ chain: [], versions: [], shown: undefined }), "none", "an unknown worker");
});

test("with a version, the card is ready, or revising only once the worker reported after it or started after it", () => {
  const v1 = [file("a.html", 10)];
  assert.equal(stateOf([reported("a", 12)], v1), "ready");
  assert.equal(stateOf([worker("a")], v1), "ready", "still working on its first turn, no report yet: ready when v1 lands");
  assert.equal(stateOf([worker("a", { lastReport: { status: "progress", summary: "x", structured: true, at: T(5) } })], v1), "ready", "a report older than the version is not a revision");
  assert.equal(stateOf([worker("a", { lastReport: { status: "done", summary: "x", structured: true, at: T(15) } })], v1), "revising", "working again after a report newer than v1");
  assert.equal(stateOf([worker("a", { lastReport: { status: "done", summary: "x", structured: true, at: T(15) }, waitingOn: "q" })], v1), "revising", "waiting on a question counts too");
  assert.equal(stateOf([worker("a", { state: "stopped", lastReport: { status: "done", summary: "x", structured: true, at: T(15) } })], v1), "ready");
  assert.equal(stateOf([reported("a", 15)], v1), "ready", "a worker that reported is not revising");
});

test("the newest worker of a hand-off chain drives the state, and a hand-off worker with no report is revising once it started after v1", () => {
  const files = [file("a.html", 10)];
  // The first worker stopped; its successor started at 20 and has not reported.
  const first = worker("a", { state: "stopped", handedTo: "b", lastReport: { status: "done", summary: "x", structured: true, at: T(12) } });
  const second = worker("b", { startedAt: T(20), continues: "a" });
  assert.equal(stateOf([first, second], files), "revising");
  assert.equal(stateOf([first, { ...second, waitingOn: "q" }], files), "revising");
  assert.equal(stateOf([first, { ...second, state: "idle", lastReport: { status: "done", summary: "x", structured: true, at: T(25) } }], files), "ready");
  // The first worker started before its own v1, so it is ready, not revising, when v1 lands.
  assert.equal(stateOf([worker("a", { startedAt: T(0) })], files), "ready");
  // No version yet: the newest worker alone says building.
  assert.equal(stateOf([first, second], []), "building");
  assert.equal(stateOf([first, { ...second, waitingOn: "q" }], []), "waiting");
});

test("a version that cannot be read, or that the gateway refuses, is Can't show whatever the worker is doing", () => {
  assert.equal(stateOf([reported("a", 12)], [file("a.html", 10, { available: false })]), "cant");
  assert.equal(stateOf([reported("a", 12)], [file("a.html", 10)], true), "cant");
  assert.equal(stateOf([worker("a", { lastReport: { status: "done", summary: "x", structured: true, at: T(15) } })], [file("a.html", 10, { available: false })]), "cant");
  // Another version, which works, is not Can't show: the card follows the one shown.
  const chain = [reported("a", 30)];
  const versions = versionsFor(chain, { a: [file("a.html", 10, { available: false }), file("b.html", 20)] });
  assert.equal(cardKind({ chain, versions, shown: versions[1] }), "ready");
  assert.equal(cardKind({ chain, versions, shown: versions[0] }), "cant");
});

test("the strip says what is happening and counts from the right time", () => {
  assert.equal(stripText("building", false, "Writing the page"), "Writing the page");
  assert.equal(stripText("waiting", true, "x"), "Waiting for your answer");
  assert.equal(stripText("revising", false, "Making the sidebar narrower"), "Revising: Making the sidebar narrower");
  assert.equal(stripText("revising", true, "x"), "Waiting for your answer");
  for (const kind of ["ready", "none", "cant"] as const) assert.equal(stripText(kind, false, "x"), undefined, kind);

  const first = worker("a", { startedAt: T(0), handedTo: "b" });
  const second = worker("b", { startedAt: T(20) });
  assert.equal(stripSince("building", [first, second], {}), T(0), "a first build counts from the first worker's start");
  assert.equal(stripSince("revising", [first, second], { b: T(30) }), T(30), "a revision counts from the latest turn start");
  assert.equal(stripSince("revising", [first, second], { a: T(5) }), T(20), "with no turn start for the newest worker, from its own start");
  assert.equal(stripSince("revising", [], {}), undefined);
  assert.equal(isWaiting([first, { ...second, waitingOn: "q" }]), true);
  assert.equal(isWaiting([first, second]), false);
  assert.equal(isWaiting([]), false);
});

test("the clock reads m:ss, and h:mm:ss from an hour", () => {
  assert.equal(formatClock(0), "0:00");
  assert.equal(formatClock(9.9), "0:09");
  assert.equal(formatClock(61), "1:01");
  assert.equal(formatClock(599), "9:59");
  assert.equal(formatClock(3599), "59:59");
  assert.equal(formatClock(3600), "1:00:00");
  assert.equal(formatClock(3725), "1:02:05");
  assert.equal(formatClock(-5), "0:00");
  assert.equal(formatClock(Number.NaN), "0:00");
  const start = Date.parse(T(0));
  assert.equal(elapsed(T(0), start + 125_000), "2:05");
  assert.equal(elapsed(undefined, start), "0:00");
  assert.equal(elapsed(T(0), start - 5000), "0:00", "a clock ahead of the page does not go negative");
});

test("a desktop or tablet page is scaled to the stage's width, never up, and fills the stage's height", () => {
  assert.deepEqual(fitFrame({ width: 640, height: 420 }, "desktop", "card"), { scale: 0.5, width: 1280, height: 840, x: 0, y: 0 });
  assert.deepEqual(fitFrame({ width: 417, height: 340 }, "tablet", "card"), { scale: 0.5, width: 834, height: 680, x: 0, y: 0 });
  // A frame is one scrollbar wider than its device, so a page that scrolls down keeps the device's full width.
  assert.deepEqual(fitFrame({ width: 648, height: 420 }, "desktop", "card", 16), { scale: 0.5, width: 1296, height: 840, x: 0, y: 0 });
  assert.equal(fitFrame({ width: 600, height: 420 }, "phone", "card", 16).width, 406);
  assert.deepEqual(fitFrame({ width: 560, height: 420 }, undefined, "card", 16), { scale: 1, width: 560, height: 420, x: 0, y: 0 }, "a natural page is not widened");
  const wide = fitFrame({ width: 2000, height: 420 }, "desktop", "card");
  assert.equal(wide.scale, 1, "never scaled up");
  assert.equal(wide.height, 420);
});

test("a phone shows its whole screen, centred, with 12 px around it", () => {
  const card = fitFrame({ width: 600, height: 420 }, "phone", "card");
  assert.equal(card.scale, (420 - 24) / 844);
  assert.equal(card.width, 390);
  assert.equal(card.height, 844);
  assert.equal(card.x, (600 - 390 * card.scale) / 2);
  assert.equal(card.y, 12);
  const short = fitFrame({ width: 500, height: 300 }, "phone", "full");
  assert.equal(short.scale, (300 - 24) / 844, "the height can limit it, in a wide enough stage");
  const narrow = fitFrame({ width: 200, height: 2000 }, "phone", "full");
  assert.equal(narrow.scale, (200 - 24) / 390, "the width can be the limit too");
  assert.equal(fitFrame({ width: 2000, height: 2000 }, "phone", "card").scale, 1);
  assert.deepEqual(fitFrame({ width: 800, height: 700 }, "phone", "full"), fitFrame({ width: 800, height: 700 }, "phone", "card"), "the same fit in the full window");
});

test("a phone in a card on a stage narrower than 480 is fitted to the width and scrolls inside its frame", () => {
  const phone = fitFrame({ width: 340, height: 340 }, "phone", "card");
  assert.equal(phone.scale, (340 - 24) / 390, "12 px of margin each side");
  assert.equal(phone.x, 12);
  assert.equal(phone.y, 12, "anchored at the top with the usual margin");
  assert.equal(phone.width, 390);
  assert.equal(phone.height, (340 - 12) / phone.scale, "as tall as the stage allows, so the page scrolls inside it");
  assert.ok(phone.scale > 0.8, "readable, not 0.37");
  // A phone window's own stage, which is what showed the problem.
  assert.ok(fitFrame({ width: 340, height: 340 }, "phone", "card").scale > 2 * ((340 - 24) / 844));
  // The device frame is still one scrollbar wider than the device, and the fit counts it.
  const bar = fitFrame({ width: 340, height: 340 }, "phone", "card", 16);
  assert.equal(bar.width, 406);
  assert.equal(bar.scale, (340 - 24) / 406);
  assert.equal(bar.x, 12);
  // Never scaled up: a stage just under the limit that has room to spare is centred at full size.
  const roomy = fitFrame({ width: 479, height: 400 }, "phone", "card");
  assert.equal(roomy.scale, 1);
  assert.equal(roomy.x, (479 - 390) / 2);
  assert.equal(roomy.y, 12);
  // From 480 up, and in the full window, the whole screen is shown as before.
  assert.equal(fitFrame({ width: 480, height: 420 }, "phone", "card").height, 844);
  assert.equal(fitFrame({ width: 340, height: 2000 }, "phone", "full").height, 844);
  assert.equal(fitFrame({ width: 340, height: 2000 }, "phone", "full").scale, (340 - 24) / 390);
  const zero = fitFrame({ width: 0, height: 0 }, "phone", "card");
  assert.ok(Number.isFinite(zero.scale) && Number.isFinite(zero.height), "an unmeasured stage gives numbers, not NaN");
});

test("in the full window a desktop or tablet is scaled to the width less 48, centred, 24 from the top", () => {
  const desktop = fitFrame({ width: 1000, height: 700 }, "desktop", "full");
  assert.equal(desktop.scale, (1000 - 48) / 1280);
  assert.equal(desktop.y, 24);
  assert.equal(desktop.x, (1000 - 1280 * desktop.scale) / 2);
  assert.equal(desktop.x, 24);
  assert.equal(desktop.height, (700 - 24) / desktop.scale);
  const big = fitFrame({ width: 1800, height: 900 }, "desktop", "full");
  assert.equal(big.scale, 1);
  assert.equal(big.x, (1800 - 1280) / 2);
  const tablet = fitFrame({ width: 600, height: 800 }, "tablet", "full");
  assert.equal(tablet.scale, (600 - 48) / 834);
});

test("with no device a page is natural: the stage's size in a card, at most 1280 wide and centred in the full window", () => {
  assert.deepEqual(fitFrame({ width: 560, height: 420 }, undefined, "card"), { scale: 1, width: 560, height: 420, x: 0, y: 0 });
  assert.deepEqual(fitFrame({ width: 1000, height: 700 }, undefined, "full"), { scale: 1, width: 952, height: 676, x: 24, y: 24 });
  assert.deepEqual(fitFrame({ width: 1800, height: 900 }, undefined, "full"), { scale: 1, width: 1280, height: 876, x: 260, y: 24 });
  const none = fitFrame({ width: 10, height: 10 }, undefined, "full");
  assert.ok(none.width >= 0 && none.height >= 0, "a room smaller than its margins does not go negative");
  const zero = fitFrame({ width: 0, height: 0 }, "desktop", "card");
  assert.ok(Number.isFinite(zero.scale) && Number.isFinite(zero.height), "an unmeasured stage gives numbers, not NaN");
});

test("the gateway's refusal is said as a sentence, never as JSON", () => {
  assert.equal(refusalSentence('{"ok":false,"error":"this file can no longer be read: it is not on disk and no copy was kept"}', 404), "This file can no longer be read: it is not on disk and no copy was kept.");
  assert.equal(refusalSentence('{"ok":false,"error":"Nothing here."}', 404), "Nothing here.");
  assert.equal(refusalSentence("<html>", 502), "The gateway could not give this page (it answered 502).");
  assert.equal(refusalSentence(undefined, 500), "The gateway could not give this page (it answered 500).");
  assert.equal(refusalSentence('{"ok":false}', 404), "The gateway could not give this page (it answered 404).");
  assert.ok(!refusalSentence('{"ok":false,"error":"x"}', 404).includes("{"));
});

test("a second load means a link took the frame away: it is put back, and a page that keeps reloading is left alone", () => {
  assert.equal(loadAction(1, 0), "page");
  assert.equal(loadAction(2, 0), "remount");
  let remounts = 0;
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    const action = loadAction(2, remounts);
    seen.push(action);
    if (action === "remount") remounts++;
  }
  assert.deepEqual(seen, ["remount", "remount", "remount", "leave", "leave", "leave"]);
  assert.equal(MAX_REMOUNTS, 3);
});

const versionOf = (workerId: string, f: WorkerFile, n: number): Version => ({ n, key: versionKey(workerId, f.id), workerId, file: f });

test("a version that arrives after the list was read is an arrival, and one already there when it was read is not", () => {
  const a = file("a.html", 10);
  const input = (versions: Version[], loaded: string[], ready = true, kind: CardKind = "ready") => ({ versions, loaded, ready, kind });

  // Nothing read yet: nothing to see, and no arrival.
  let track = advance(NOTHING_SEEN, input([], []));
  assert.equal(track.arrival, undefined);
  // The list is read and already holds v1: that is the baseline, so there is no reveal on a reloaded page.
  const loadedWith = advance(track, input([versionOf("w", a, 1)], ["w"]));
  assert.equal(loadedWith.arrival, undefined);
  assert.equal(loadedWith.said, undefined);
  assert.deepEqual(loadedWith.order, [versionKey("w", a.id)]);
  assert.equal(advance(loadedWith, input([versionOf("w", a, 1)], ["w"])), loadedWith, "nothing moved: the same object, so nothing re-renders");

  // The list is read empty, then v1 arrives while the page is on screen: a reveal, announced as the mockup being ready.
  track = advance(track, input([], ["w"], true, "building"));
  assert.equal(track.arrival, undefined);
  track = advance(track, input([versionOf("w", a, 1)], ["w"]));
  assert.deepEqual(track.arrival, { key: versionKey("w", a.id), frame: frameKey("w", a), n: 1, id: 1 });
  assert.deepEqual(track.said, { what: "first", n: 1, id: 1 });
  assert.equal(announcement(track.said!, "Settings page"), "Settings page mockup is ready");

  // v2 arrives: announced as a version.
  const b = file("b.html", 20);
  track = advance(track, input([versionOf("w", a, 1), versionOf("w", b, 2)], ["w"]));
  assert.equal(track.arrival?.n, 2);
  assert.equal(track.arrival?.id, 2);
  assert.deepEqual(track.said, { what: "version", n: 2, id: 2 });
  assert.equal(announcement(track.said!, "Settings page"), "Version 2 of Settings page is ready");

  // v1 declared again under the same name: its content moved, so that is an arrival again, with the same number.
  const again = { ...a, updatedAt: T(30) };
  track = advance(track, input([versionOf("w", again, 1), versionOf("w", b, 2)], ["w"]));
  assert.equal(track.arrival?.n, 1);
  assert.equal(track.arrival?.frame, frameKey("w", again));
  assert.equal(announcement(track.said!, "Settings page"), "Version 1 of Settings page is ready");
  assert.deepEqual(track.order, [versionKey("w", a.id), versionKey("w", b.id)], "no new number");
});

test("nothing is an arrival before the stream has replayed, and a worker's first list is a baseline whenever it is read", () => {
  const a = file("a.html", 10);
  const settled = advance(NOTHING_SEEN, { versions: [], loaded: ["w"], ready: false, kind: "building" });
  const replay = advance(settled, { versions: [versionOf("w", a, 1)], loaded: ["w"], ready: false, kind: "ready" });
  assert.equal(replay.arrival, undefined, "history is not revealed");
  assert.equal(replay.said, undefined);
  const next = advance(replay, { versions: [versionOf("w", a, 1)], loaded: ["w"], ready: true, kind: "ready" });
  assert.equal(next.arrival, undefined, "and is not revealed later either");

  // A worker handed the mockup over joins the chain: what its first list holds is a baseline, what comes after is an arrival.
  const b = file("b.html", 40);
  const joined = advance(next, { versions: [versionOf("w", a, 1), versionOf("x", b, 2)], loaded: ["w", "x"], ready: true, kind: "ready" });
  assert.equal(joined.arrival, undefined);
  const c = file("c.html", 50);
  const more = advance(joined, { versions: [versionOf("w", a, 1), versionOf("x", b, 2), versionOf("x", c, 3)], loaded: ["w", "x"], ready: true, kind: "ready" });
  assert.equal(more.arrival?.n, 3);
});

test("when the arrivals in one step are several, the newest is the one that is revealed", () => {
  const settled = advance(NOTHING_SEEN, { versions: [], loaded: ["w"], ready: true, kind: "building" });
  const a = file("a.html", 10);
  const b = file("b.html", 20);
  const next = advance(settled, { versions: [versionOf("w", a, 1), versionOf("w", b, 2)], loaded: ["w"], ready: true, kind: "ready" });
  assert.equal(next.arrival?.n, 2);
});

test("No mockup is announced when a live card reaches it, not when a page opens on it", () => {
  const live = advance(NOTHING_SEEN, { versions: [], loaded: ["w"], ready: true, kind: "building" });
  const none = advance(live, { versions: [], loaded: ["w"], ready: true, kind: "none" });
  assert.deepEqual(none.said, { what: "none", n: 0, id: 1 });
  assert.equal(announcement(none.said!, "Settings page"), "No mockup came back for Settings page");
  assert.equal(advance(none, { versions: [], loaded: ["w"], ready: true, kind: "none" }), none, "said once");
  const opened = advance(NOTHING_SEEN, { versions: [], loaded: ["w"], ready: true, kind: "none" });
  assert.equal(opened.said, undefined);
  const replay = advance(advance(NOTHING_SEEN, { versions: [], loaded: [], ready: false, kind: "building" }), { versions: [], loaded: ["w"], ready: false, kind: "none" });
  assert.equal(replay.said, undefined, "not while history replays");
});
