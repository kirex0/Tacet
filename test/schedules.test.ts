/**
 * The conductor is sent a prompt on a timer, but only for schedules the human has confirmed.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { describeSchedule, isDue, parseSchedule, type Schedule } from "../src/schedules.js";

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(readonly options: StartSessionOptions) {}
  async prompt(text: string) {
    this.prompts.push(text);
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  async start(options: StartSessionOptions) {
    const session = new Session(options);
    this.sessions.push(session);
    return session;
  }
}

const profiles: AgentProfile[] = [{ name: "boss", agent: "boss", command: "x" }];
let dir: string;
let world: World;
let storage: MemoryStorage;
let gateway: Gateway;
const conductor = { role: "conductor" as const };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const told = () => world.sessions.flatMap((s) => s.prompts).join("\n");
const count = (text: string) => told().split(text).length - 1;

function make(): Gateway {
  return new Gateway({
    auth: new LocalTokenAuth(),
    storage,
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: dir,
    conductorProfile: "boss",
    availableProfiles: ["boss"],
    rulesFile: join(dir, "rules.json"),
    schedulesFile: join(dir, "schedules.json"),
    scheduleTickMs: 3_600_000,
  });
}

async function fresh(): Promise<void> {
  await gateway?.shutdown();
  rmSync(join(dir, "schedules.json"), { force: true });
  world = new World();
  storage = new MemoryStorage();
  gateway = make();
  await gateway.listen();
}

const schedule = (args: Record<string, unknown>) => gateway.handleTool(conductor, "schedule_set", args) as Promise<{ pending_card: string }>;
const hours = (n: number) => new Date(Date.now() + n * 3_600_000);

before(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-sched-"));
});
after(async () => {
  await gateway.shutdown();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("when a schedule is due", () => {
  const made = "2026-03-02T08:00:00"; // a Monday, local time
  const every: Schedule = { name: "audit", prompt: "p", every: "2h", createdAt: new Date(made).toISOString() };
  assert.equal(isDue(every, undefined, new Date("2026-03-02T09:59:00")), false, "counted from when it was made");
  assert.equal(isDue(every, undefined, new Date("2026-03-02T10:00:00")), true);
  assert.equal(isDue(every, new Date("2026-03-02T10:00:00").toISOString(), new Date("2026-03-02T11:30:00")), false);
  assert.equal(isDue(every, new Date("2026-03-02T10:00:00").toISOString(), new Date("2026-03-02T12:00:00")), true);

  const daily: Schedule = { name: "prs", prompt: "p", at: "09:00", days: ["mon", "tue", "wed", "thu", "fri"], createdAt: new Date(made).toISOString() };
  assert.equal(isDue(daily, undefined, new Date("2026-03-02T08:59:00")), false);
  assert.equal(isDue(daily, undefined, new Date("2026-03-02T09:00:00")), true);
  assert.equal(isDue(daily, new Date("2026-03-02T09:00:10").toISOString(), new Date("2026-03-02T17:00:00")), false, "once a day");
  assert.equal(isDue(daily, new Date("2026-03-02T09:00:10").toISOString(), new Date("2026-03-03T11:40:00")), true, "missed while stopped: runs later that day");
  assert.equal(isDue(daily, new Date("2026-03-06T09:00:10").toISOString(), new Date("2026-03-07T12:00:00")), false, "not on a Saturday");
  const late: Schedule = { ...daily, createdAt: new Date("2026-03-02T15:00:00").toISOString() };
  assert.equal(isDue(late, undefined, new Date("2026-03-02T16:00:00")), false, "made after today's time: starts tomorrow");
  assert.equal(isDue(late, undefined, new Date("2026-03-03T09:00:00")), true);
});

test("what is accepted as a schedule, and how it is described", () => {
  assert.equal(describeSchedule(parseSchedule({ name: "a", prompt: "p", every: "30 M" })), "every 30 minutes");
  assert.equal(describeSchedule(parseSchedule({ name: "a", prompt: "p", every: "1d" })), "every day");
  assert.equal(describeSchedule(parseSchedule({ name: "a", prompt: "p", at: "9:05" })), "at 09:05 every day");
  assert.equal(describeSchedule(parseSchedule({ name: "a", prompt: "p", at: "17:30", days: ["Friday", "mon"] })), "at 17:30 on mon, fri");
  assert.throws(() => parseSchedule({ name: "a", prompt: "p", every: "1m" }), /at least 5 minutes/);
  assert.throws(() => parseSchedule({ name: "a", prompt: "p", every: "soon" }), /a number and a unit/);
  assert.throws(() => parseSchedule({ name: "a", prompt: "p", at: "25:00" }), /time of day as HH:MM/);
  assert.throws(() => parseSchedule({ name: "a", prompt: "p" }), /either "every" .* or "at"/);
  assert.throws(() => parseSchedule({ name: "a", prompt: "p", every: "2h", at: "09:00" }), /not both/);
  assert.throws(() => parseSchedule({ name: "a", prompt: "p", at: "09:00", days: ["someday"] }), /"days" must be from mon/);
});

test("a schedule does nothing until the human confirms it; then the conductor is sent its prompt when due, once", async () => {
  await fresh();
  const asked = await schedule({ name: "PR check", prompt: "Check the open pull requests and list what needs the human.", every: "2h" });
  const [card] = gateway.listCards();
  assert.deepEqual([card!.id, card!.kind, card!.title, card!.allowText], [asked.pending_card, "schedule", "Run this on a schedule?", false]);
  assert.match(card!.body, /\*\*PR check\*\* · every 2 hours\n\nEach time, the conductor is sent:\n\nCheck the open pull requests/);
  gateway.runSchedules(hours(5));
  await pause(60);
  assert.equal(world.sessions.length, 0, "an unconfirmed schedule never runs");

  await gateway.answerCard(card!.id, { optionId: "accept" });
  assert.match(readFileSync(join(dir, "schedules.json"), "utf8"), /"name": "PR check"/);
  await until(() => /accepted the schedule "PR check" \(every 2 hours\)/.test(told()), "the conductor to hear it was accepted");

  gateway.runSchedules(hours(1));
  await pause(60);
  assert.equal(count("is due"), 0, "not before its time");
  gateway.runSchedules(hours(2.1));
  gateway.runSchedules(hours(2.2));
  await until(() => count('The schedule "PR check" (every 2 hours) is due.') === 1, "the prompt");
  assert.match(told(), /Do it as you would if they had just asked:\nCheck the open pull requests and list what needs the human\./);
  await pause(60);
  assert.equal(count("is due"), 1, "one run per interval, however often it is checked");
  gateway.runSchedules(hours(4.2));
  await until(() => count("is due") === 2, "the next run");

  const listed = (await gateway.handleTool(conductor, "schedule_list", {})) as { schedules: Array<{ name: string; when: string; last_run: string | null }> };
  assert.deepEqual(listed.schedules.map((s) => [s.name, s.when, typeof s.last_run]), [["PR check", "every 2 hours", "string"]]);
});

test("a declined schedule is not saved; a removed one stops at once; a restart does not repeat a run", async () => {
  await fresh();
  await schedule({ name: "nightly", prompt: "Run the audit.", every: "1d" });
  await gateway.answerCard(gateway.listCards()[0]!.id, { optionId: "reject" });
  assert.deepEqual(gateway.listSchedules(), []);

  await schedule({ name: "audit", prompt: "Run the audit.", every: "1h" });
  await gateway.answerCard(gateway.listCards()[0]!.id, { optionId: "accept" });
  gateway.runSchedules(hours(1.5));
  await until(() => count("is due") === 1, "the first run");

  // The same storage and files, a new process: the run it already made is remembered.
  await gateway.shutdown();
  world = new World();
  gateway = make();
  await gateway.listen();
  assert.deepEqual(gateway.listSchedules().map((s) => s.name), ["audit"]);
  gateway.runSchedules(hours(1.6));
  await pause(80);
  assert.equal(count("is due"), 0);

  // Changing one asks again, under a title that says so.
  await schedule({ name: "Audit", prompt: "Run the audit and fix what is safe.", every: "6h" });
  assert.equal(gateway.listCards()[0]!.title, 'Change the schedule "Audit"?');
  await gateway.answerCard(gateway.listCards()[0]!.id, { optionId: "accept" });
  assert.deepEqual(gateway.listSchedules().map((s) => [s.name, s.when]), [["Audit", "every 6 hours"]]);

  assert.deepEqual(await gateway.handleTool(conductor, "schedule_remove", { name: "audit" }), { removed: true });
  gateway.runSchedules(hours(48));
  await pause(80);
  assert.equal(count("is due"), 0);
  await assert.rejects(gateway.handleTool(conductor, "schedule_remove", { name: "audit" }), /no schedule named "audit"/);
});
