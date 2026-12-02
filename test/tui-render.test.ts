/**
 * The terminal UI rendered for real by Ink, into a fake terminal, with a stub gateway.
 * These are the spec's two "nothing moves" rules, checked by counting what is written, not by reading the helpers.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import { render } from "ink";
import { createElement } from "react";
import type { GatewayEvent, WorkerFile, WorkerInfo } from "../src/core/types.js";
import { DEFAULT_APPEARANCE, type AppearanceState } from "../src/theme/appearance.js";
import { parseTheme } from "../src/theme/schema.js";
import { App, type TuiGateway } from "../src/tui/app.js";

const tacet = parseTheme("tacet", readFileSync("themes/tacet.json", "utf8")).theme!;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeStdout extends Writable {
  columns = 100;
  rows = 30;
  isTTY = true;
  writes = 0;
  /** Everything written, for tests that read the screen. */
  text = "";
  override _write(chunk: unknown, _encoding: string, done: () => void): void {
    this.writes++;
    this.text += String(chunk);
    done();
  }
}
class FakeStdin extends PassThrough {
  isTTY = true;
  setRawMode(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
}

const worker = (state: WorkerInfo["state"], extra: Partial<WorkerInfo> = {}): WorkerInfo =>
  ({ id: "w1", taskId: "T-1", agent: "claude", state, turns: 1, ...extra }) as WorkerInfo;

/** The file lists the stub gateway answers with, by worker id. */
const lists: Record<string, WorkerFile[]> = {};

function stubGateway(replay: GatewayEvent[]) {
  let listener: ((event: GatewayEvent) => void) | undefined;
  const state: AppearanceState = { appearance: { ...DEFAULT_APPEARANCE }, theme: { id: "tacet", file: tacet } };
  const gateway = {
    subscribe: async (l: (event: GatewayEvent) => void) => {
      listener = l;
      for (const event of replay) l(event);
      return () => {};
    },
    chat: () => {},
    clearConversation: async () => ({ cleared: false }),
    answerCard: async () => {},
    snapshot: async () => ({ models: { conductor: { profile: null, model: null }, workers: {} } }) as never,
    listModels: async () => [],
    listModelChoices: async () => [],
    setModels: async () => ({}) as never,
    listSchedules: () => [],
    listScheduleRuns: () => [],
    runScheduleNow: async () => ({}) as never,
    setSchedulePaused: async () => ({}) as never,
    workflowCommands: async () => ({ workflows: [], agent: null }),
    stopWorker: async () => {},
    listWorkerFiles: (workerId: string) => ({ files: lists[workerId] ?? [], truncated: false }),
    listThemes: () => [],
    getAppearance: () => state,
    setAppearance: () => state,
    onAppearance: () => () => {},
    loginLink: () => "",
    shutdown: async () => {},
  } satisfies TuiGateway;
  return { gateway, emit: (event: GatewayEvent) => listener?.(event) };
}

const OLD = "2000-01-01T00:00:00.000Z";
let seq = 0;
const event = (body: object, at = new Date().toISOString()) => ({ ...body, seq: ++seq, at }) as GatewayEvent;

async function mount(replay: GatewayEvent[], options: { sleepAfterMs?: number; ascii?: boolean; whole?: boolean } = {}) {
  const out = new FakeStdout();
  const stub = stubGateway(replay);
  const stdin = new FakeStdin();
  const app = render(
    createElement(App, { gateway: stub.gateway, title: "test", caps: { depth: "truecolor", ascii: options.ascii ?? false }, background: "dark", signals: { reduced: false, ssh: false }, ...(options.sleepAfterMs === undefined ? {} : { sleepAfterMs: options.sleepAfterMs }) }),
    // Said outright: under CI Ink assumes nobody is watching and writes only the last frame, and these tests count frames.
    { stdout: out as never, stdin: stdin as never, patchConsole: false, exitOnCtrlC: false, incrementalRendering: !options.whole, maxFps: 15, interactive: true },
  );
  // Let the first frames and the replay settle before anything is counted.
  await sleep(400);
  return { out, emit: stub.emit, stop: () => app.unmount(), stdin };
}

test("at calm with no active worker and an idle conductor, nothing is written for 600 ms", async () => {
  const ui = await mount([]);
  try {
    const before = ui.out.writes;
    await sleep(600);
    assert.equal(ui.out.writes, before, "a quiet screen is never repainted");
  } finally {
    ui.stop();
  }
});

test("the harness sees frames while a worker runs, so the quiet checks mean something", async () => {
  const ui = await mount([]);
  try {
    ui.emit(event({ type: "worker.started", worker: worker("running") }));
    await sleep(150);
    const before = ui.out.writes;
    await sleep(600);
    assert.ok(ui.out.writes - before >= 3, `expected the worker glyph to animate, saw ${ui.out.writes - before} writes`);
  } finally {
    ui.stop();
  }
});

test("a worker that finished before the UI mounted gets no flourish", async () => {
  const done = worker("idle", { lastReport: { status: "done", summary: "", structured: true, at: OLD } });
  const ui = await mount([event({ type: "worker.started", worker: worker("running") }, OLD), event({ type: "worker.ended", worker: done }, OLD)]);
  try {
    const before = ui.out.writes;
    await sleep(600);
    assert.equal(ui.out.writes, before, "no flourish frames for old history");
  } finally {
    ui.stop();
  }
});

test("a worker that finishes while the UI is open gets a flourish that then stops", async () => {
  const ui = await mount([event({ type: "worker.started", worker: worker("running") }, OLD)]);
  try {
    // The running worker animates; end it, then the flourish plays and settles within its 1.2 s.
    const done = worker("idle", { lastReport: { status: "done", summary: "", structured: true, at: new Date().toISOString() } });
    ui.emit(event({ type: "worker.ended", worker: done }, new Date(Date.now() + 50).toISOString()));
    await sleep(300);
    const during = ui.out.writes;
    await sleep(300);
    assert.ok(ui.out.writes > during, "the flourish is drawn");
    await sleep(1400);
    const settled = ui.out.writes;
    await sleep(500);
    assert.equal(ui.out.writes, settled, "and then the screen is quiet again");
  } finally {
    ui.stop();
  }
});

const file = (path: string, extra: Partial<WorkerFile> = {}): WorkerFile => ({
  id: `id-${path}`,
  path,
  outside: false,
  change: "created",
  kind: "code",
  sources: ["tool"],
  size: 10,
  binary: false,
  added: null,
  removed: null,
  updatedAt: OLD,
  available: true,
  ...extra,
});

/** Types one line the way a person does: a key at a time, then Enter. */
async function type(ui: Awaited<ReturnType<typeof mount>>, line: string) {
  for (const char of line) {
    ui.stdin.write(char);
    await sleep(5);
  }
  ui.stdin.write(String.fromCharCode(13));
  await sleep(250);
}
/** What was drawn, without the colour codes. */
const plain = (text: string) => text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[a-zA-Z]`, "g"), "");

test("/files lists each worker's files, artifacts first, with kind, change and path", async () => {
  lists["w1"] = [
    file("src/auth.ts", { change: "modified" }),
    file("docs/plan.md", { kind: "document", artifact: { title: "Auth plan" } }),
    file("old.txt", { kind: "document", change: "deleted" }),
  ];
  lists["w2"] = [];
  const ui = await mount([event({ type: "worker.started", worker: worker("running") }, OLD), event({ type: "worker.started", worker: worker("running", { id: "w2", taskId: "T-2" }) }, OLD)]);
  try {
    await type(ui, "/files");
    const screen = plain(ui.out.text);
    const artifact = screen.lastIndexOf("docs/plan.md");
    const code = screen.lastIndexOf("src/auth.ts");
    assert.ok(artifact > 0 && code > 0, "both files are listed");
    assert.ok(artifact < code, "the artifact comes first");
    assert.match(screen.slice(artifact - 40), /document\s+created/);
    assert.match(screen.slice(code - 40), /code\s+modified/);
    assert.match(screen, /document\s+deleted\s+old\.txt/);
    assert.ok(!screen.includes("T-2 ·"), "a worker with no files is not listed");
  } finally {
    ui.stop();
  }
});

test("/files <worker> limits the list to one worker, and an unknown worker gets the same message /stop gives", async () => {
  lists["w1"] = [file("src/a.ts")];
  lists["w2"] = [file("src/b.ts")];
  const ui = await mount([event({ type: "worker.started", worker: worker("running") }, OLD), event({ type: "worker.started", worker: worker("running", { id: "w2", taskId: "T-2" }) }, OLD)]);
  try {
    await type(ui, "/files w2");
    let screen = plain(ui.out.text);
    assert.ok(screen.includes("src/b.ts"));
    assert.ok(!screen.includes("src/a.ts"));
    await type(ui, "/files nope");
    screen = plain(ui.out.text);
    assert.ok(screen.includes('no worker "nope"'));
  } finally {
    ui.stop();
  }
});

// The mascot. Incremental rendering writes only the cells that changed, which splits a frame, so the tests that look for whole frames
// mount with `whole` (every changed screen is written complete). The quiet checks keep the incremental mode the real UI uses.
const WAITING = "┣━•━•━┫";
const BOW = "ᵕ";
const drawnSince = (ui: Awaited<ReturnType<typeof mount>>, mark: number) => plain(ui.out.text.slice(mark));
const ended = (state: WorkerInfo["state"], extra: Partial<WorkerInfo> = {}, id = "w1") =>
  event({ type: "worker.ended", worker: worker(state, { id, ...extra }) }, new Date(Date.now() + 50).toISOString());
const doneReport = { lastReport: { status: "done" as const, summary: "", structured: true, at: OLD } };

test("the waiting face is on screen after mount, and the ASCII one when the terminal has no box drawing", async () => {
  const ui = await mount([], { whole: true });
  const plainUi = await mount([], { ascii: true, whole: true });
  try {
    assert.ok(plain(ui.out.text).includes(WAITING));
    assert.ok(plain(plainUi.out.text).includes("|-o-o-|"));
    assert.match(plain(ui.out.text), /┣━•━•━┫ {4}conductor idle · 0 running · 0 cards/, "the status follows the face");
  } finally {
    ui.stop();
    plainUi.stop();
  }
});

test("while a worker runs he conducts with a baton", async () => {
  const ui = await mount([], { whole: true });
  try {
    const mark = ui.out.text.length;
    ui.emit(event({ type: "worker.started", worker: worker("running") }));
    await sleep(1100);
    const drawn = drawnSince(ui, mark);
    assert.ok(drawn.includes(`${WAITING}/`) && drawn.includes("\\" + WAITING), "the baton swings both ways");
  } finally {
    ui.stop();
  }
});

test("while the conductor thinks with no workers he paces", async () => {
  const ui = await mount([], { whole: true });
  try {
    const mark = ui.out.text.length;
    ui.emit(event({ type: "conductor.state", state: "thinking" }));
    await sleep(1100);
    const drawn = drawnSince(ui, mark);
    assert.ok(drawn.includes("┣•━•━━┫") && drawn.includes("┣━━•━•┫"), "the eyes go left and right");
  } finally {
    ui.stop();
  }
});

test("a worker ending done live makes him bow once, then the screen is quiet", async () => {
  const ui = await mount([event({ type: "worker.started", worker: worker("running") }, OLD)], { whole: true });
  try {
    const mark = ui.out.text.length;
    ui.emit(ended("idle", doneReport));
    await sleep(900);
    assert.ok(drawnSince(ui, mark).includes(BOW), "the bow frame is drawn");
    await sleep(1500);
    const settled = ui.out.writes;
    await sleep(600);
    assert.equal(ui.out.writes, settled, "and then it is quiet again");
  } finally {
    ui.stop();
  }
});

test("no bow for a failed worker, a replayed done, or a done while another worker still runs", async () => {
  const failed = await mount([event({ type: "worker.started", worker: worker("running") }, OLD)], { whole: true });
  const replayed = await mount([event({ type: "worker.started", worker: worker("running") }, OLD), event({ type: "worker.ended", worker: worker("idle", doneReport) }, OLD)], { whole: true });
  const other = await mount([event({ type: "worker.started", worker: worker("running") }, OLD), event({ type: "worker.started", worker: worker("running", { id: "w2", taskId: "T-2" }) }, OLD)], { whole: true });
  try {
    const marks = [failed, replayed, other].map((ui) => ui.out.text.length);
    failed.emit(ended("failed", { error: "x" }));
    other.emit(ended("idle", doneReport));
    await sleep(1000);
    [failed, replayed, other].forEach((ui, i) => assert.ok(!drawnSince(ui, marks[i]!).includes(BOW), ["failed", "replayed", "other still running"][i]!));
  } finally {
    failed.stop();
    replayed.stop();
    other.stop();
  }
});

test("after the quiet spell he falls asleep with one repaint, and a key wakes him", async () => {
  const ui = await mount([], { sleepAfterMs: 600, whole: true });
  try {
    const mark = ui.out.text.length;
    await sleep(500);
    assert.ok(drawnSince(ui, mark).includes("┣━-━-━┫ zZ"), "asleep with his z's");
    const asleep = ui.out.writes;
    await sleep(600);
    assert.equal(ui.out.writes, asleep, "falling asleep is one repaint; the timer does not keep redrawing");
    const woke = ui.out.text.length;
    ui.stdin.write("x");
    await sleep(250);
    assert.ok(drawnSince(ui, woke).includes(WAITING), "the waiting face is back");
  } finally {
    ui.stop();
  }
});

test("a sleep timer that fires a moment early is set again, so he still falls asleep", async () => {
  // Node can fire a timer a millisecond before the clock says it is due. Here every timer near the quiet spell does, by 3 ms.
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms?: number) => real(run, ms !== undefined && ms > 450 && ms <= 600 ? ms - 3 : ms)) as typeof setTimeout;
  try {
    const ui = await mount([], { sleepAfterMs: 600, whole: true });
    try {
      const mark = ui.out.text.length;
      await sleep(500);
      assert.ok(drawnSince(ui, mark).includes("┣━-━-━┫ zZ"), "asleep with his z's");
    } finally {
      ui.stop();
    }
  } finally {
    globalThis.setTimeout = real;
  }
});

test("chat renders single-column without vertical box borders, styles markdown code, and toggles workers strip", async () => {
  const ui = await mount(
    [
      event({ type: "worker.started", worker: worker("running", { taskId: "rebuild-auth" }) }, OLD),
      event({ type: "chat.message", from: "conductor", text: "There is a card asking to merge into `main`." }, OLD),
    ],
    { whole: true },
  );
  try {
    const screen = plain(ui.out.text);
    const chatLine = screen.split(/\r?\n/).find((line) => line.includes("There is a card asking to merge into main."));
    assert.ok(chatLine, "markdown inline code is rendered without raw backticks");
    assert.ok(!chatLine!.includes("│"), "chat line has no vertical box borders");
    assert.ok(!chatLine!.includes("rebuild-auth"), "worker text does not sit beside chat text on the same row");
    assert.ok(screen.includes("rebuild-auth"), "worker still appears in the stacked workers strip");

    const mark = ui.out.text.length;
    await type(ui, "/workers hide");
    const afterHide = drawnSince(ui, mark);
    assert.ok(afterHide.includes("workers strip: hidden"));
  } finally {
    ui.stop();
  }
});

test("sticky live conductor tool line shows while thinking and clears when idle", async () => {
  const ui = await mount([], { whole: true });
  try {
    const mark = ui.out.text.length;
    ui.emit(event({ type: "conductor.state", state: "thinking" }));
    ui.emit(event({ type: "conductor.tool", title: "worker_list", status: "in_progress" }));
    await sleep(250);
    const during = drawnSince(ui, mark);
    assert.ok(during.includes("worker_list (in_progress)"), "live tool line is shown while thinking");

    const afterMark = ui.out.text.length;
    ui.emit(event({ type: "conductor.state", state: "idle" }));
    await sleep(250);
    const afterIdle = drawnSince(ui, afterMark);
    assert.ok(!afterIdle.includes("worker_list (in_progress)"), "live tool line clears when conductor returns to idle");
  } finally {
    ui.stop();
  }
});
