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

async function mount(replay: GatewayEvent[]) {
  const out = new FakeStdout();
  const stub = stubGateway(replay);
  const stdin = new FakeStdin();
  const app = render(
    createElement(App, { gateway: stub.gateway, title: "test", caps: { depth: "truecolor", ascii: false }, background: "dark", signals: { reduced: false, ssh: false } }),
    // Said outright: under CI Ink assumes nobody is watching and writes only the last frame, and these tests count frames.
    { stdout: out as never, stdin: stdin as never, patchConsole: false, exitOnCtrlC: false, incrementalRendering: true, maxFps: 15, interactive: true },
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
