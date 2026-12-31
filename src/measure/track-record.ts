/**
 * How well each agent does each kind of work in this project, and which one to give the next piece to.
 * Pure: everything is worked out from the workers there have been. People are shown counts, never percentages.
 */
import { isOpen, type ChoiceWhy, type WorkerInfo, type WorkKind } from "../core/types.js";

/** Results an agent needs before it is compared. */
const ENOUGH = 5;
/** Only this many of an agent's latest results count, so an old record fades. */
const WINDOW = 30;
/** An agent started this often without `ENOUGH` results (its work is never checked) stops holding the others back. */
const STUCK = 10;
/** One job in this many decided from the record goes to an agent that is not in the lead. */
const RETRY_EVERY = 10;

export interface Tally {
  clean: number;
  counted: number;
  /** Still working, with no result yet. */
  open: number;
  started: number;
}

export interface Candidate {
  name: string;
  /** Workers it has running, of any kind. */
  active: number;
}

/** The conductor's own choice of agent. */
export interface AgentPick {
  profile: string;
  reason?: string;
}

const NOTHING: Tally = { clean: 0, counted: 0, open: 0, started: 0 };
const KIND_NAME: Record<WorkKind, string> = { frontend: "Frontend", backend: "Backend", tests: "Test", docs: "Docs", bugfix: "Bug-fix", refactor: "Refactoring" };

/** Whether the work went right the first time. Undefined when nothing judged it, or it cannot be put down to this agent. */
function result(w: WorkerInfo): "clean" | "not_clean" | undefined {
  const m = w.measure;
  if (!m || w.continues || w.handedTo || m.handedOff || m.failure === "login" || m.failure === "limit") return undefined;
  if (m.failure === "crash") return "not_clean";
  // Sent back because its work failed, and it never got as far as a second report.
  if (m.checks === undefined && !isOpen(w) && (m.sentBack?.checks ?? 0) + (m.sentBack?.accept ?? 0) > 0) return "not_clean";
  const checked = m.checks !== undefined && m.checks !== "not_checked";
  // A review with no clear verdict says nothing about the work.
  const review = m.reviews?.first === "unclear" ? undefined : m.reviews?.first;
  if (!checked && !review) return undefined;
  const sentBack = Object.values(m.sentBack ?? {}).some((n) => (n ?? 0) > 0);
  return (checked && m.checks !== "passed_first") || review === "changes_requested" || sentBack ? "not_clean" : "clean";
}

/** One tally per profile that has worked on this kind. */
export function tallies(workers: WorkerInfo[], kind: WorkKind): Map<string, Tally> {
  const all = new Map<string, Tally>();
  const latestFirst = workers.filter((w) => w.kind === kind && !w.reviewOf).sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  for (const w of latestFirst) {
    const tally = all.get(w.profile) ?? { ...NOTHING };
    all.set(w.profile, tally);
    tally.started++;
    const came = result(w);
    if (!came) {
      if (isOpen(w)) tally.open++;
    } else if (tally.counted < WINDOW) {
      tally.counted++;
      if (came === "clean") tally.clean++;
    }
  }
  return all;
}

const enough = (tally: Tally | undefined): tally is Tally => (tally?.counted ?? 0) >= ENOUGH;
/** Higher share first; compared by cross-multiplying, so nothing is rounded. */
const byShare = (a: Tally, b: Tally): number => b.clean * a.counted - a.clean * b.counted;

/** Whom the conductor may pick while Tacet is learning: those still short of results, or everyone when nobody is. */
export function offered(candidates: Candidate[], record: Map<string, Tally>): string[] {
  const short = candidates.filter(({ name }) => {
    const { counted, open, started } = record.get(name) ?? NOTHING;
    return counted + open < ENOUGH && started < STUCK;
  });
  return (short.length > 0 ? short : candidates).map((c) => c.name);
}

/** The best agent and those within 20 percentage points of it. Empty until two agents have enough results to compare. */
export function leadingGroup(candidates: Candidate[], record: Map<string, Tally>): string[] {
  const known = candidates.flatMap(({ name }) => {
    const tally = record.get(name);
    return enough(tally) ? [{ name, tally }] : [];
  });
  if (known.length < 2) return [];
  const best = known.map((k) => k.tally).sort(byShare)[0]!;
  return known.filter(({ tally }) => 5 * (best.clean * tally.counted - tally.clean * best.counted) <= best.counted * tally.counted).map((k) => k.name);
}

/** The agent for the next piece of work. Undefined when there is nothing to go on: neither a kind nor a usable pick. */
export function chooseAgent(input: { workers: WorkerInfo[]; kind?: WorkKind; candidates: Candidate[]; pick?: AgentPick }): { profile: string; why: ChoiceWhy } | undefined {
  const { workers, kind, candidates, pick } = input;
  if (candidates.length === 0) return undefined;
  if (!kind) return pick && candidates.some((c) => c.name === pick.profile) ? { profile: pick.profile, why: "pick" } : undefined;

  const record = tallies(workers, kind);
  const results = (name: string): number => (record.get(name)?.counted ?? 0) + (record.get(name)?.open ?? 0);
  // Sorting is stable, so candidates that tie on both keep the order they came in.
  const first = (names: string[]): string =>
    candidates.filter((c) => names.includes(c.name)).sort((a, b) => a.active - b.active || results(a.name) - results(b.name))[0]!.name;

  const group = leadingGroup(candidates, record);
  if (group.length === 0) {
    const open = offered(candidates, record);
    if (pick && open.includes(pick.profile)) return { profile: pick.profile, why: "pick" };
    return { profile: first(open), why: "learning" };
  }
  const outside = candidates.map((c) => c.name).filter((name) => !group.includes(name));
  const decided = workers.filter((w) => w.kind === kind && (w.choice?.why === "lead" || w.choice?.why === "retry")).length;
  if (outside.length > 0 && decided % RETRY_EVERY === RETRY_EVERY - 1) {
    return { profile: outside.sort((a, b) => results(a) - results(b))[0]!, why: "retry" };
  }
  return { profile: first(group), why: "lead" };
}

const counts = (tally: Tally): string => `${tally.clean} of ${tally.counted}`;

/**
 * Why this agent, in a sentence or two. `workers` are those there were when it was chosen and `among` the agents it was chosen from.
 * `away` are the other agents that are set up, each with why it could not be chosen ("is out of usage").
 */
export function choiceText(input: { workers: WorkerInfo[]; among: string[]; away?: Array<{ name: string; why: string }>; kind?: WorkKind; label: string; profile: string; why: ChoiceWhy; pick?: AgentPick }): string {
  const { workers, among, away = [], kind, label, profile, why, pick } = input;
  const started = `Started "${label}" on ${profile}`;
  const reason = pick?.reason?.replace(/[.\s]+$/, "");
  const picked = `${started}, the conductor's choice${reason ? `: ${reason}` : ""}.`;
  if (!kind) return why === "pick" ? picked : `${started}.`;

  const record = tallies(workers, kind);
  const own = record.get(profile);
  // A better agent that was passed over has to be explained, or the choice looks wrong.
  const missed = away
    .flatMap(({ name, why: reason }) => {
      const tally = record.get(name);
      return enough(tally) && (!enough(own) || byShare(tally, own) < 0) ? [{ name, reason, tally }] : [];
    })
    .sort((a, b) => byShare(a.tally, b.tally))[0];
  const but = missed ? ` ${missed.name} has a better record, ${counts(missed.tally)}, but ${missed.reason}.` : "";
  if (why === "pick" || why === "learning") {
    const work = KIND_NAME[kind].toLowerCase();
    return `${why === "pick" ? picked : `${started}.`} Not enough ${work} results ${missed ? "to compare the agents that can work now" : "yet to compare agents"}.${but}`;
  }
  const best = [...record].filter(([name, tally]) => name !== profile && among.includes(name) && enough(tally)).sort(([, a], [, b]) => byShare(a, b))[0];
  if (why === "retry") return `${started}, to see how it does now.${best ? ` ${KIND_NAME[kind]} work: ${best[0]} leads with ${counts(best[1])} clean.` : ""}`;
  return `${started}. ${KIND_NAME[kind]} work: ${counts(own ?? NOTHING)} clean${best ? `, against ${counts(best[1])} for ${best[0]}` : ""}.${but}`;
}

/** An agent's record for a kind of work, for the card that asks which agent to use. */
export function recordLine(kind: WorkKind, tally: Tally | undefined): string {
  const n = tally?.counted ?? 0;
  const what = n === 0 ? "no results yet" : enough(tally) ? `${counts(tally)} clean` : `only ${n} result${n === 1 ? "" : "s"} so far`;
  return `${KIND_NAME[kind]} work: ${what}`;
}
