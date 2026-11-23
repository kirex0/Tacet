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
import type { GatewayEvent, WorkerInfo } from "../src/core/types.js";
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
  override _write(_chunk: unknown, _encoding: string, done: () => void): void {
    this.writes++;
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
  const app = render(
    createElement(App, { gateway: stub.gateway, title: "test", caps: { depth: "truecolor", ascii: false }, background: "dark", signals: { reduced: false, ssh: false } }),
    { stdout: out as never, stdin: new FakeStdin() as never, patchConsole: false, exitOnCtrlC: false, incrementalRendering: true, maxFps: 15 },
  );
  // Let the first frames and the replay settle before anything is counted.
  await sleep(400);
  return { out, emit: stub.emit, stop: () => app.unmount() };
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
