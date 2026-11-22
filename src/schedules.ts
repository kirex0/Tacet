import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Something the conductor is sent on a timer, as if the human had typed it. */
export interface Schedule {
  name: string;
  /** What the conductor is asked to do each time. */
  prompt: string;
  /** An interval such as "30m", "2h" or "1d". Either this or `at`. */
  every?: string;
  /** A time of day, "HH:MM", in the machine's local time. */
  at?: string;
  /** With `at`: the days it runs on, "mon" to "sun". Left out: every day. */
  days?: string[];
  /** A paused schedule never fires on the timer. "Run now" still works. */
  paused?: boolean;
  createdAt: string;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const UNIT: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
/** Shorter than this and a schedule is a loop, not a schedule. */
const SHORTEST = 5 * 60_000;

export function everyMs(every: string): number {
  const match = /^(\d+)\s*(m|h|d)$/.exec(every.trim().toLowerCase());
  if (!match) throw new Error(`"every" must be a number and a unit, such as "30m", "2h" or "1d" (got "${every}")`);
  const ms = Number(match[1]) * UNIT[match[2]!]!;
  if (ms < SHORTEST) throw new Error('"every" must be at least 5 minutes');
  return ms;
}

function timeOfDay(at: string): { hours: number; minutes: number } {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(at.trim());
  if (!match) throw new Error(`"at" must be a time of day as HH:MM, such as "09:00" (got "${at}")`);
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

/** Checks a schedule the conductor proposed and puts it in its stored form. */
export function parseSchedule(input: { name: string; prompt: string; every?: string; at?: string; days?: string[] }): Omit<Schedule, "createdAt"> {
  const name = input.name.trim();
  if (!/^[\w][\w .-]{0,59}$/.test(name)) throw new Error('"name" must be 1 to 60 letters, digits, spaces, dots, dashes or underscores');
  if (Boolean(input.every) === Boolean(input.at)) throw new Error('give either "every" (an interval such as "2h") or "at" (a time of day such as "09:00"), not both');
  if (input.every) {
    everyMs(input.every);
    if (input.days?.length) throw new Error('"days" only applies together with "at"');
    return { name, prompt: input.prompt, every: input.every.trim().toLowerCase().replace(/\s+/g, "") };
  }
  const { hours, minutes } = timeOfDay(input.at!);
  const days = [...new Set((input.days ?? []).map((d) => d.trim().toLowerCase().slice(0, 3)))];
  const unknown = days.find((d) => !DAYS.includes(d));
  if (unknown) throw new Error(`"days" must be from mon, tue, wed, thu, fri, sat, sun (got "${unknown}")`);
  return {
    name,
    prompt: input.prompt,
    at: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`,
    days: days.length && days.length < 7 ? DAYS.filter((d) => days.includes(d)) : undefined,
  };
}

export function describeSchedule(schedule: Pick<Schedule, "every" | "at" | "days">): string {
  if (schedule.every) {
    const [, count, unit] = /^(\d+)(m|h|d)$/.exec(schedule.every)!;
    const word = { m: "minute", h: "hour", d: "day" }[unit!]!;
    return count === "1" ? `every ${word}` : `every ${count} ${word}s`;
  }
  return `at ${schedule.at}${schedule.days ? ` on ${schedule.days.join(", ")}` : " every day"}`;
}

/**
 * Whether a schedule should run now, given when it last ran.
 * A time of day that passed while the gateway was down still runs once, later the same day; it never runs twice for one day.
 */
export function isDue(schedule: Schedule, lastRun: string | undefined, now: Date): boolean {
  const since = new Date(lastRun ?? schedule.createdAt).getTime();
  if (schedule.every) return now.getTime() - since >= everyMs(schedule.every);
  const { hours, minutes } = timeOfDay(schedule.at!);
  const today = new Date(now);
  today.setHours(hours, minutes, 0, 0);
  if (schedule.days && !schedule.days.includes(DAYS[now.getDay()]!)) return false;
  return now.getTime() >= today.getTime() && since < today.getTime();
}

/**
 * The first instant at which `isDue` is true, or undefined while paused.
 * Already due: `now`. Kept beside `isDue` because the two must agree.
 */
export function nextDue(schedule: Schedule, lastRun: string | undefined, now: Date): Date | undefined {
  if (schedule.paused) return undefined;
  const since = new Date(lastRun ?? schedule.createdAt).getTime();
  if (schedule.every) return new Date(Math.max(since + everyMs(schedule.every), now.getTime()));
  const { hours, minutes } = timeOfDay(schedule.at!);
  // isDue looks at today only, so a day that has passed is never a candidate.
  for (let ahead = 0; ahead <= 7; ahead += 1) {
    const day = new Date(now);
    day.setDate(day.getDate() + ahead);
    day.setHours(hours, minutes, 0, 0);
    if (schedule.days && !schedule.days.includes(DAYS[day.getDay()]!)) continue;
    if (since >= day.getTime()) continue;
    return new Date(Math.max(day.getTime(), now.getTime()));
  }
  return undefined;
}

/** Schedules live in a JSON file in the project, beside the rules, so a team can commit and share them. */
export class ScheduleStore {
  private schedules: Schedule[] = [];

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as { schedules?: Schedule[] };
      this.schedules = Array.isArray(parsed.schedules) ? parsed.schedules : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`could not read ${this.file}: ${(error as Error).message}`);
      this.schedules = [];
    }
  }

  list(): Schedule[] {
    return this.schedules.map((s) => ({ ...s }));
  }

  /** Adds a schedule, replacing one of the same name. */
  async set(schedule: Omit<Schedule, "createdAt">): Promise<Schedule> {
    const saved: Schedule = { ...schedule, createdAt: new Date().toISOString() };
    this.schedules = [...this.schedules.filter((s) => s.name.toLowerCase() !== schedule.name.toLowerCase()), saved];
    await this.save();
    return saved;
  }

  async setPaused(name: string, paused: boolean): Promise<Schedule | undefined> {
    const found = this.schedules.find((s) => s.name.toLowerCase() === name.trim().toLowerCase());
    if (!found) return undefined;
    // Left out rather than false, so an unpaused file looks as it always did.
    if (paused) found.paused = true;
    else delete found.paused;
    await this.save();
    return { ...found };
  }

  async remove(name: string): Promise<boolean> {
    const before = this.schedules.length;
    this.schedules = this.schedules.filter((s) => s.name.toLowerCase() !== name.trim().toLowerCase());
    if (this.schedules.length === before) return false;
    await this.save();
    return true;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, `${JSON.stringify({ schedules: this.schedules }, null, 2)}\n`, "utf8");
  }
}
