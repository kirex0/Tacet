/**
 * Every time a schedule fires, a record is kept of what the conductor and its workers did, and the human can read it back.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, GatewayEvent, ScheduleInfo, ScheduleRun } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";
import { isDue, nextDue, type Schedule } from "../src/schedules.js";

type Boss = (prompt: string, session: Session) => Promise<void>;

class Session implements AgentSession {
  readonly sessionId = `s-${Math.random().toString(36).slice(2, 8)}`;
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  readonly prompts: string[] = [];
  constructor(
    readonly options: StartSessionOptions,
    private readonly world: World,
  ) {}
  say(text: string): void {
    this.options.hooks.onUpdate({ kind: "text", text });
  }
  async prompt(text: string) {
    this.prompts.push(text);
    if (this.options.profile.name === "boss") await this.world.boss(text, this);
    else this.say("Checked everything. Two things need attention.");
    return { stopReason: "end_turn" };
  }
  async cancel() {}
  async close() {}
}

class World implements AgentAdapter {
  sessions: Session[] = [];
  boss: Boss = async (_prompt, session) => session.say("All quiet.");
  async start(options: StartSessionOptions) {
    const session = new Session(options, this);
    this.sessions.push(session);
    return session;
  }
}

const profiles: AgentProfile[] = [
  { name: "alpha", agent: "alpha", command: "x" },
  { name: "boss", agent: "boss", command: "x" },
];
let dir: string;
let world: World;
let storage: MemoryStorage;
let gateway: Gateway;
let auth: LocalTokenAuth;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 240 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const hours = (n: number) => new Date(Date.now() + n * 3_600_000);

function make(): Gateway {
  return new Gateway({
    auth,
    storage,
    runner: new LocalProcessRunner(),
    adapter: world,
    profiles,
    projectRoot: dir,
    conductorProfile: "boss",
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha", "boss"],
    rulesFile: join(dir, "rules.json"),
    schedulesFile: join(dir, "schedules.json"),
    scheduleTickMs: 3_600_000,
  });
}

async function fresh(): Promise<void> {
  await gateway?.shutdown();
  rmSync(join(dir, "schedules.json"), { force: true });
  auth = new LocalTokenAuth();
  world = new World();
  storage = new MemoryStorage();
  events = [];
  gateway = make();
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

/** Stops this gateway and starts another on the same storage and schedule file, as a restart does. */
async function restart(): Promise<void> {
  await gateway.shutdown();
  gateway = make();
  await gateway.listen();
}

/** A schedule the human has confirmed, as it would be in real use. */
async function addSchedule(name: string, extra: Record<string, unknown> = { every: "1h" }): Promise<void> {
  const asked = (await gateway.handleTool(conductor, "schedule_set", { name, prompt: `Do the ${name}`, ...extra })) as { pending_card: string };
  await gateway.answerCard(asked.pending_card, { optionId: "accept" });
}

const runs = (name?: string) => gateway.listScheduleRuns(name);
const info = (name: string): ScheduleInfo => gateway.listSchedules().find((s) => s.name === name)!;
const run = (name: string) => runs(name)[0]!;
const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

before(() => {
  dir = mkdtempSync(join(tmpdir(), "tacet-runs-"));
});
after(async () => {
  await gateway.shutdown();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("firing creates a run; the conductor's reply is recorded; it goes from running to done", async () => {
  await fresh();
  await addSchedule("morning check");
  const held = gate();
  world.boss = async (_prompt, session) => {
    await held.opened;
    session.say("Nothing is broken.");
  };

  gateway.runSchedules(hours(2));
  const started = run("morning check");
  assert.equal(started.status, "running");
  assert.equal(started.trigger, "timer");
  assert.equal(started.id.length, 6);
  assert.match(started.prompt, /The schedule "morning check" \(every hour\) is due/);
  assert.match(started.prompt, /Do the morning check/);
  assert.deepEqual(started.replies, []);
  assert.equal(info("morning check").runs, 1);
  assert.equal(info("morning check").lastRunStatus, "running");

  held.open();
  await until(() => run("morning check").status === "done", "the run to finish");
  const done = run("morning check");
  assert.deepEqual(done.replies, ["Nothing is broken."]);
  assert.ok(done.endedAt);
  assert.equal(info("morning check").lastRunStatus, "done");
  assert.ok(events.some((e) => e.type === "schedule.ran" && e.name === "morning check" && e.run === done.id));
  assert.ok(events.some((e) => e.type === "schedule.run" && e.run.id === done.id && e.run.status === "done"));
  assert.deepEqual(await gateway.snapshot().then((s) => s.schedules.map((x) => x.lastRunStatus)), ["done"]);
});

test("a worker started in the scheduled turn belongs to the run, with its report, and the reaction to that report too", async () => {
  await fresh();
  await addSchedule("pr sweep");
  world.boss = async (prompt, session) => {
    if (prompt.includes("is due")) {
      await gateway.handleTool(conductor, "worker_start", { task: "SWEEP-1", brief: "look at the open pull requests" });
      session.say("Started a worker.");
    } else if (prompt.includes("[worker ")) session.say("The worker found two things.");
  };

  gateway.runSchedules(hours(2));
  await until(() => run("pr sweep").replies.length === 2, "the conductor to react to the report");
  await until(() => run("pr sweep").status === "done", "the run to finish");
  const finished = run("pr sweep");
  assert.deepEqual(finished.replies, ["Started a worker.", "The worker found two things."]);
  assert.equal(finished.workers.length, 1);
  const [entry] = finished.workers;
  assert.equal(entry!.taskId, "SWEEP-1");
  assert.equal(entry!.agent, "alpha");
  assert.equal(entry!.report?.status, "done");
  assert.match(entry!.report!.summary, /Two things need attention/);
  const worker = (await gateway.listWorkers()).find((w) => w.id === entry!.id)!;
  assert.equal(worker.scheduleRun, finished.id);

  // A worker the human starts, or one the conductor starts outside a scheduled turn, is not part of any run.
  const outside = await gateway.startWorker({ taskId: "OTHER-1", brief: "something else" });
  assert.equal(outside.scheduleRun, undefined);
  await until(() => gateway.readWorker(outside.id).worker.state === "idle", "the other worker to finish");
  assert.equal(run("pr sweep").workers.length, 1);
});

test("while a worker is still going the run is running, even when the conductor is idle", async () => {
  await fresh();
  await addSchedule("slow sweep");
  world.boss = async (prompt, session) => {
    if (prompt.includes("is due")) {
      await gateway.handleTool(conductor, "worker_start", { task: "SLOW-1", brief: "take your time" });
      session.say("Started a worker.");
    }
  };
  const held = gate();
  const original = world.start.bind(world);
  world.start = async (options) => {
    const session = await original(options);
    if (options.profile.name === "alpha") {
      session.prompt = async () => {
        await held.opened;
        session.say("Finished.");
        return { stopReason: "end_turn" };
      };
    }
    return session;
  };

  gateway.runSchedules(hours(2));
  await until(() => run("slow sweep").replies.length === 1, "the first turn to end");
  await pause(60);
  assert.equal(run("slow sweep").status, "running", "the worker is still working");
  held.open();
  await until(() => run("slow sweep").status === "done", "the run to finish");
});

test("a card raised during the run makes it need the human; answering it moves it on", async () => {
  await fresh();
  await addSchedule("deploy check");
  world.boss = async (prompt, session) => {
    if (prompt.includes("is due")) {
      await gateway.handleTool(conductor, "card_raise", { title: "Roll back the release?", options: ["Roll back", "Leave it"] });
      session.say("Asked the human about the release.");
    } else if (prompt.includes("The human answered your card")) session.say("Understood, leaving it.");
  };

  gateway.runSchedules(hours(2));
  await until(() => run("deploy check").status === "needs_you", "the run to wait on the card");
  const card = gateway.listCards().find((c) => c.title === "Roll back the release?")!;
  assert.equal(card.scheduleRun, run("deploy check").id);
  assert.equal(run("deploy check").endedAt, undefined);

  await gateway.answerCard(card.id, { optionId: "o2" });
  await until(() => run("deploy check").status === "done", "the run to finish after the answer");
  assert.deepEqual(run("deploy check").replies, ["Asked the human about the release.", "Understood, leaving it."]);
});

test("one turn that consumes several runs' prompts gives each its reply", async () => {
  await fresh();
  await addSchedule("first");
  await addSchedule("second");
  const held = gate();
  let busy = true;
  world.boss = async (prompt, session) => {
    // The conductor is in the middle of a chat turn when both schedules fire, so their prompts queue behind it.
    if (busy && prompt.includes("hello")) await held.opened;
    session.say(prompt.includes("is due") ? "Did both." : "Hello.");
  };

  gateway.chat("hello");
  await until(() => world.sessions.some((s) => s.prompts.some((p) => p.includes("hello"))), "the chat turn to begin");
  gateway.runSchedules(hours(2));
  assert.equal(run("first").status, "running");
  busy = false;
  held.open();
  await until(() => run("first").status === "done" && run("second").status === "done", "both runs to finish");
  assert.deepEqual(run("first").replies, ["Did both."], "the chat turn's reply is not part of either run");
  assert.deepEqual(run("second").replies, ["Did both."]);
  const prompts = world.sessions.flatMap((s) => s.prompts);
  assert.equal(prompts.filter((p) => p.includes("is due")).length, 1, "one turn carried both prompts");
});

test("a conductor that fails leaves the run failed, with the error", async () => {
  await fresh();
  await addSchedule("fragile");
  world.boss = async () => {
    throw new Error("the agent process crashed");
  };

  gateway.runSchedules(hours(2));
  await until(() => run("fragile").status === "failed", "the run to fail");
  assert.equal(run("fragile").error, "the agent process crashed");
  assert.ok(run("fragile").endedAt);
  assert.equal(info("fragile").lastRunStatus, "failed");
});

test("run now works on a paused schedule and leaves the timer alone; pause stops the timer; resume does not replay", async () => {
  await fresh();
  await addSchedule("hourly");
  const before = info("hourly");
  assert.equal(before.paused, false);
  assert.ok(before.nextDue);

  const paused = await gateway.setSchedulePaused("hourly", true);
  assert.equal(paused.paused, true);
  assert.equal(paused.nextDue, undefined);
  gateway.runSchedules(hours(5));
  await pause(50);
  assert.equal(runs("hourly").length, 0, "a paused schedule does not fire");

  const manual = await gateway.runScheduleNow("hourly");
  assert.equal(manual.trigger, "manual");
  assert.match(manual.prompt, /The human asked for the schedule "hourly" \(every hour\) to run now/);
  await until(() => run("hourly").status === "done", "the manual run to finish");
  assert.equal(info("hourly").lastRun, undefined, "run now does not move the timer's clock");
  assert.equal(info("hourly").paused, true);

  const resumed = await gateway.setSchedulePaused("hourly", false);
  assert.equal(resumed.paused, false);
  assert.ok(resumed.lastRun, "resuming starts the clock from now");
  gateway.runSchedules(new Date(Date.now() + 60_000));
  assert.equal(runs("hourly").length, 1, "the hours it was paused are not made up");
  gateway.runSchedules(hours(2));
  assert.equal(runs("hourly").length, 2, "after an hour it fires again");
  assert.equal(run("hourly").trigger, "timer");

  await assert.rejects(gateway.setSchedulePaused("nope", true), /no schedule named "nope"/);
  await assert.rejects(gateway.runScheduleNow("nope"), /no schedule named "nope"/);
});

test("the conductor's tools: schedule_runs, schedule_pause, schedule_resume and the extra fields in schedule_list", async () => {
  await fresh();
  await addSchedule("audit");
  await addSchedule("lint");
  await gateway.runScheduleNow("audit");
  await until(() => run("audit").status === "done", "the run to finish");
  const asked = (await gateway.handleTool(conductor, "schedule_pause", { name: "lint" })) as { paused: boolean; next_due: string | null };
  assert.deepEqual([asked.paused, asked.next_due], [true, null]);

  const list = (await gateway.handleTool(conductor, "schedule_list", {})) as { schedules: Array<Record<string, unknown>> };
  const audit = list.schedules.find((s) => s.name === "audit")!;
  assert.equal(audit.paused, false);
  assert.equal(audit.last_run_status, "done");
  assert.equal(typeof audit.next_due, "string");
  assert.equal(list.schedules.find((s) => s.name === "lint")!.paused, true);

  const result = (await gateway.handleTool(conductor, "schedule_runs", { name: "audit" })) as { runs: Array<{ status: string; replies: string[]; trigger: string }> };
  assert.equal(result.runs.length, 1);
  assert.deepEqual([result.runs[0]!.status, result.runs[0]!.trigger, result.runs[0]!.replies], ["done", "manual", ["All quiet."]]);
  const all = (await gateway.handleTool(conductor, "schedule_runs", {})) as { runs: unknown[] };
  assert.equal(all.runs.length, 1);

  await assert.rejects(gateway.handleTool(conductor, "schedule_runs", { limit: 21 }), /"limit" must be a whole number from 1 to 20/);
  await assert.rejects(gateway.handleTool(conductor, "schedule_runs", { name: "ghost" }), /no schedule named "ghost"/);
  const resumed = (await gateway.handleTool(conductor, "schedule_resume", { name: "lint" })) as { paused: boolean };
  assert.equal(resumed.paused, false);
  await assert.rejects(gateway.handleTool(conductor, "schedule_pause", { name: "ghost" }), /no schedule named "ghost"/);
});

test("nextDue is the first instant isDue turns true, for both kinds of schedule and paused ones", () => {
  const every: Schedule = { name: "e", prompt: "p", every: "2h", createdAt: new Date(2026, 4, 4, 8, 0).toISOString() };
  const lastRun = new Date(2026, 4, 4, 9, 0).toISOString();
  const noon = new Date(2026, 4, 4, 10, 0);
  const next = nextDue(every, lastRun, noon)!;
  assert.equal(next.getTime(), new Date(2026, 4, 4, 11, 0).getTime());
  assert.equal(isDue(every, lastRun, next), true);
  assert.equal(isDue(every, lastRun, new Date(next.getTime() - 1)), false);
  // Overdue: due now.
  const late = new Date(2026, 4, 4, 15, 0);
  assert.equal(nextDue(every, lastRun, late)!.getTime(), late.getTime());
  assert.equal(nextDue({ ...every, paused: true }, lastRun, noon), undefined);

  const daily: Schedule = { name: "d", prompt: "p", at: "09:00", days: ["mon", "tue", "wed", "thu", "fri"], createdAt: new Date(2026, 4, 1, 0, 0).toISOString() };
  // Mon 4 May 2026 is a Monday.
  const cases: Array<[Date, string | undefined]> = [
    [new Date(2026, 4, 4, 7, 0), undefined], // before 09:00 on a Monday: today at 09:00
    [new Date(2026, 4, 4, 9, 30), new Date(2026, 4, 4, 9, 10).toISOString()], // ran this morning: Tuesday
    [new Date(2026, 4, 4, 9, 30), undefined], // not yet run today: due now
    [new Date(2026, 4, 8, 12, 0), new Date(2026, 4, 8, 9, 5).toISOString()], // Friday, ran: next is Monday
    [new Date(2026, 4, 9, 12, 0), undefined], // Saturday: next is Monday
  ];
  for (const [now, last] of cases) {
    const due = nextDue(daily, last, now)!;
    assert.equal(isDue(daily, last, due), true, `due at ${due.toString()} (from ${now.toString()})`);
    if (due.getTime() > now.getTime()) assert.equal(isDue(daily, last, new Date(due.getTime() - 1)), false, `not due just before ${due.toString()}`);
  }
  assert.equal(nextDue(daily, new Date(2026, 4, 8, 9, 5).toISOString(), new Date(2026, 4, 8, 12, 0))!.getTime(), new Date(2026, 4, 11, 9, 0).getTime());
});

test("only the newest 30 runs of a schedule are kept; removing a schedule removes its runs; runs survive a restart", async () => {
  await fresh();
  await addSchedule("busy");
  await addSchedule("other");
  for (let i = 0; i < 32; i++) await gateway.runScheduleNow("busy");
  await gateway.runScheduleNow("other");
  await until(() => runs().every((r) => r.status === "done"), "every run to finish");
  assert.equal(runs("busy").length, 30);
  assert.equal(info("busy").runs, 30);
  assert.equal(runs("other").length, 1);
  assert.equal((await storage.list("scheduleRuns")).length, 31, "the deleted ones are gone from storage too");

  const before = runs();
  await restart();
  assert.deepEqual(runs(), before, "the same runs, in the same order, after a restart");
  assert.equal(info("busy").lastRunStatus, "done");

  assert.equal(await gateway.removeSchedule("busy"), true);
  assert.equal(runs("busy").length, 0);
  assert.equal(runs("other").length, 1);
  assert.equal((await storage.list("scheduleRuns")).length, 1);
});

test("a run left running by a process that stopped is worked out again when it starts", async () => {
  await fresh();
  await addSchedule("interrupted");
  await gateway.runScheduleNow("interrupted");
  await until(() => run("interrupted").status === "done", "the run to finish");
  const finished = run("interrupted");
  await gateway.shutdown();
  // As stored if the process had gone away mid-run, with nothing left that could finish it.
  const { endedAt: _gone, ...rest } = finished;
  await storage.put("scheduleRuns", finished.id, { ...rest, status: "running" });
  gateway = make();
  await gateway.listen();
  await until(() => run("interrupted").status === "done", "the stale run to be settled");
  assert.ok(run("interrupted").endedAt);
});

test("API: schedules, their runs, run now, pause, resume and remove", async () => {
  await fresh();
  await addSchedule("morning check");
  const call = async (method: string, path: string) => {
    const response = await fetch(`${gateway.url}${path}`, { method, headers: { authorization: `Bearer ${auth.token}` } });
    return { status: response.status, body: (await response.json()) as { ok: boolean; result?: any; error?: string } };
  };
  const path = (suffix = "") => `/v1/schedules/${encodeURIComponent("morning check")}${suffix}`;

  const list = await call("GET", "/v1/schedules");
  assert.equal(list.status, 200);
  assert.equal(list.body.result.length, 1);
  assert.deepEqual(
    { name: list.body.result[0].name, paused: list.body.result[0].paused, runs: list.body.result[0].runs },
    { name: "morning check", paused: false, runs: 0 },
  );
  assert.equal(typeof list.body.result[0].nextDue, "string");

  const started = await call("POST", path("/run"));
  assert.equal(started.status, 200);
  const created = started.body.result as ScheduleRun;
  assert.equal(created.trigger, "manual");
  assert.equal(created.schedule, "morning check");
  await until(() => run("morning check").status === "done", "the run to finish");

  const history = await call("GET", path("/runs"));
  assert.equal(history.status, 200);
  assert.deepEqual(
    history.body.result.map((r: ScheduleRun) => [r.id, r.status, r.replies]),
    [[created.id, "done", ["All quiet."]]],
  );

  const paused = await call("POST", path("/pause"));
  assert.equal(paused.status, 200);
  assert.equal(paused.body.result.paused, true);
  assert.equal(paused.body.result.nextDue, undefined);
  const resumed = await call("POST", path("/resume"));
  assert.equal(resumed.body.result.paused, false);
  assert.equal(typeof resumed.body.result.nextDue, "string");

  for (const [method, suffix] of [["GET", "/runs"], ["POST", "/run"], ["POST", "/pause"], ["POST", "/resume"], ["DELETE", ""]] as const) {
    const missing = await call(method, `/v1/schedules/${encodeURIComponent("no such")}${suffix}`);
    assert.equal(missing.status, 404, `${method} ${suffix}`);
    assert.match(missing.body.error!, /no schedule named "no such"/);
  }

  const removed = await call("DELETE", path());
  assert.deepEqual([removed.status, removed.body.result], [200, { removed: true }]);
  assert.deepEqual((await call("GET", "/v1/schedules")).body.result, []);
  assert.equal(runs().length, 0);
  assert.equal((await call("POST", "/v1/schedules")).status, 404, "there is no way to create a schedule here");
});
