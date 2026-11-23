/**
 * Terminal detection: colour depth, ASCII mode, motion hints and the background-colour query.
 */
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { detectCapabilities, isTerminalReply, motionSignals, queryBackground } from "../src/theme/detect.js";

const depth = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform = "linux") => detectCapabilities(env, platform).depth;
const ascii = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform = "linux") => detectCapabilities(env, platform).ascii;

test("colour depth", () => {
  assert.equal(depth({ NO_COLOR: "1", COLORTERM: "truecolor" }), "none");
  assert.equal(depth({ COLORTERM: "truecolor" }), "truecolor");
  assert.equal(depth({ COLORTERM: "24bit" }), "truecolor");
  assert.equal(depth({ WT_SESSION: "x" }), "truecolor");
  assert.equal(depth({ TERM: "xterm-256color" }), "256");
  assert.equal(depth({ TERM: "xterm" }), "16");
  assert.equal(depth({ NO_COLOR: "" }), "16");
});

test("ASCII mode", () => {
  assert.equal(ascii({ TACET_ASCII: "1" }), true);
  assert.equal(ascii({ TERM: "dumb" }), true);
  assert.equal(ascii({ TERM: "linux" }), true);
  assert.equal(ascii({}, "win32"), true);
  assert.equal(ascii({ WT_SESSION: "x" }, "win32"), false);
  assert.equal(ascii({ TERM_PROGRAM: "vscode" }, "win32"), false);
  assert.equal(ascii({ TACET_ASCII: "0", TERM: "dumb" }), false);
  assert.equal(ascii({ TERM: "xterm" }, "linux"), false);
});

test("motion signals", () => {
  assert.deepEqual(motionSignals({}), { reduced: false, ssh: false });
  assert.equal(motionSignals({ NO_MOTION: "1" }).reduced, true);
  assert.equal(motionSignals({ REDUCE_MOTION: "1" }).reduced, true);
  assert.equal(motionSignals({ TERM: "dumb" }).reduced, true);
  assert.equal(motionSignals({ SSH_CONNECTION: "a b c d" }).ssh, true);
  assert.equal(motionSignals({ SSH_TTY: "/dev/pts/0" }).ssh, true);
});

type FakeIn = PassThrough & { isTTY: boolean; isRaw?: boolean; setRawMode: (on: boolean) => unknown; raw: boolean[] };
const fakeTty = (): { input: FakeIn; output: NodeJS.WriteStream; written: string[] } => {
  const input = new PassThrough() as FakeIn;
  input.isTTY = true;
  input.raw = [];
  input.setRawMode = (on) => { input.raw.push(on); input.isRaw = on; return input; };
  const written: string[] = [];
  const output = Object.assign(new PassThrough(), { isTTY: true }) as unknown as NodeJS.WriteStream;
  output.on("data", (c: Buffer) => written.push(c.toString()));
  return { input, output, written };
};

test("background reply is parsed", async () => {
  const a = fakeTty();
  const light = queryBackground(a.input as unknown as NodeJS.ReadStream, a.output, {}, 500);
  a.input.write("\x1b]11;rgb:ffff/ffff/ffff\x07");
  assert.equal(await light, "light");
  assert.ok(a.written.join("").includes("\x1b]11;?\x07"));

  const b = fakeTty();
  const dark = queryBackground(b.input as unknown as NodeJS.ReadStream, b.output, {}, 500);
  b.input.write("\x1b]11;rgb:0000/0000/0000\x1b\\");
  assert.equal(await dark, "dark");
});

test("no reply resolves undefined after the timeout and leaves the input as it found it", async () => {
  const { input, output } = fakeTty();
  input.pause();
  assert.equal(await queryBackground(input as unknown as NodeJS.ReadStream, output, {}, 20), undefined);
  assert.equal(input.listenerCount("data"), 0);
  assert.equal(input.isPaused(), true);
  assert.equal(input.isRaw, false);
  assert.deepEqual(input.raw, [true, false]);
});

test("a reply restores raw mode to its previous state", async () => {
  const { input, output } = fakeTty();
  input.isRaw = true;
  const p = queryBackground(input as unknown as NodeJS.ReadStream, output, {}, 500);
  input.write("\x1b]11;rgb:0000/0000/0000\x07");
  await p;
  assert.equal(input.isRaw, true);
  assert.equal(input.listenerCount("data"), 0);
});

test("COLORFGBG is the fallback", async () => {
  const a = fakeTty();
  assert.equal(await queryBackground(a.input as unknown as NodeJS.ReadStream, a.output, { COLORFGBG: "0;15" }, 20), "light");
  const b = fakeTty();
  assert.equal(await queryBackground(b.input as unknown as NodeJS.ReadStream, b.output, { COLORFGBG: "15;0" }, 20), "dark");
});

test("not a TTY resolves undefined at once", async () => {
  const input = new PassThrough();
  const output = new PassThrough() as unknown as NodeJS.WriteStream;
  assert.equal(await queryBackground(input as unknown as NodeJS.ReadStream, output, {}, 5000), undefined);
});

test("a late reply is recognised", () => {
  assert.equal(isTerminalReply("\x1b]11;rgb:1e1e/1e1e/1e1e\x07"), true);
  assert.equal(isTerminalReply("]11;rgb:1e1e/1e1e/1e1e"), true);
  assert.equal(isTerminalReply("rgb is a colour"), false);
  assert.equal(isTerminalReply("hello"), false);
});

test("a fresh stdin that was never resumed is not left flowing", async () => {
  const { input, output } = fakeTty();
  assert.equal(input.readableFlowing, null);
  await queryBackground(input as unknown as NodeJS.ReadStream, output, {}, 20);
  assert.notEqual(input.readableFlowing, true);
});

test("a reply split across chunks waits for its terminator", async () => {
  const { input, output } = fakeTty();
  let settled = false;
  const answer = queryBackground(input as unknown as NodeJS.ReadStream, output, {}, 500).then((a) => ((settled = true), a));
  input.write("\x1b]11;rgb:ffff/ffff/f");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(settled, false);
  input.write("fff\x07");
  assert.equal(await answer, "light");
});

test("an empty last COLORFGBG field is no answer, not dark", async () => {
  const a = fakeTty();
  assert.equal(await queryBackground(a.input as unknown as NodeJS.ReadStream, a.output, { COLORFGBG: "0;" }, 20), undefined);
});

test("a stream that throws on raw mode or write gives no answer and is left as found", async () => {
  const raw = fakeTty();
  raw.input.setRawMode = () => {
    throw new Error("EIO");
  };
  raw.input.pause();
  assert.equal(await queryBackground(raw.input as unknown as NodeJS.ReadStream, raw.output, {}, 20), undefined);
  assert.equal(raw.input.listenerCount("data"), 0);
  assert.equal(raw.input.isPaused(), true);

  const write = fakeTty();
  write.output.write = (() => {
    throw new Error("EPIPE");
  }) as never;
  write.input.pause();
  assert.equal(await queryBackground(write.input as unknown as NodeJS.ReadStream, write.output, {}, 5000), undefined);
  assert.equal(write.input.listenerCount("data"), 0);
  assert.equal(write.input.isPaused(), true);
  assert.equal(write.input.isRaw, false);
});
