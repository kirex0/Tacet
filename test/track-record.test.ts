import { test } from "node:test";
import assert from "node:assert/strict";
import { WORK_KINDS, type WorkerInfo, type WorkerMeasure, type WorkKind } from "../src/core/types.js";
import { chooseAgent, choiceText, leadingGroup, offered, recordLine, tallies, type Candidate } from "../src/measure/track-record.js";

let made = 0;
/** An ended worker, one second after the last one made. */
function worker(profile: string, measure?: WorkerMeasure, extra: Partial<WorkerInfo> = {}): WorkerInfo {
  made++;
  return {
    id: `w${made}`, taskId: "T", profile, agent: profile, cwd: "/x", isolated: true, state: "stopped", turns: 1, tags: [], kind: "frontend",
    startedAt: new Date(1_700_000_000_000 + made * 1000).toISOString(), ...(measure ? { measure } : {}), ...extra,
  };
}
const clean: WorkerMeasure = { checks: "passed_first" };
const poor: WorkerMeasure = { checks: "failed" };
const many = (profile: string, good: number, bad = 0, kind: WorkKind = "frontend"): WorkerInfo[] => [
  ...Array.from({ length: good }, () => worker(profile, clean, { kind })),
  ...Array.from({ length: bad }, () => worker(profile, poor, { kind })),
];
const agents = (...names: string[]): Candidate[] => names.map((name) => ({ name, active: 0 }));
const choose = (workers: WorkerInfo[], candidates: Candidate[], pick?: { profile: string; reason?: string }) => chooseAgent({ workers, kind: "frontend", candidates, ...(pick ? { pick } : {}) });

test("the kinds of work are a fixed list", () => {
  assert.deepEqual([...WORK_KINDS], ["frontend", "backend", "tests", "docs", "bugfix", "refactor"]);
});

test("what is clean, what is not, and what is not counted", () => {
  const cases: Array<[string, WorkerMeasure, Partial<WorkerInfo>, number, number]> = [
    ["passed first", clean, {}, 1, 1],
    ["passed after a fix", { checks: "passed_after_fix" }, {}, 0, 1],
    ["failed", poor, {}, 0, 1],
    ["not checked", { checks: "not_checked" }, {}, 0, 0],
    ["sent back for a rule", { ...clean, sentBack: { rule: 1 } }, {}, 0, 1],
    ["changes requested", { ...clean, reviews: { rounds: 2, first: "changes_requested", last: "approved" } }, {}, 0, 1],
    ["only reviewed, approved", { checks: "not_checked", reviews: { rounds: 1, first: "approved", last: "approved" } }, {}, 1, 1],
    ["review unclear, checks passed", { ...clean, reviews: { rounds: 1, first: "unclear", last: "unclear" } }, {}, 1, 1],
    ["review unclear, not checked", { checks: "not_checked", reviews: { rounds: 1, first: "unclear", last: "unclear" } }, {}, 0, 0],
    ["crashed", { failure: "crash" }, { state: "failed" }, 0, 1],
    ["login", { ...poor, failure: "login" }, { state: "failed" }, 0, 0],
    ["out of credit", { ...poor, failure: "limit" }, { state: "failed" }, 0, 0],
    ["handed on", { ...poor, handedOff: true }, { handedTo: "w0" }, 0, 0],
    ["took over", clean, { continues: "w0" }, 0, 0],
    ["sent back for its checks and then stopped", { sentBack: { checks: 1 } }, {}, 0, 1],
    ["sent back for a condition and then stopped", { sentBack: { accept: 1 } }, {}, 0, 1],
    ["sent back for its checks and still working on them", { sentBack: { checks: 1 } }, { state: "running" }, 0, 0],
    ["a reviewer", clean, { reviewOf: "w0" }, 0, 0],
  ];
  for (const [name, measure, extra, good, counted] of cases) {
    const tally = tallies([worker("a", measure, extra)], "frontend").get("a");
    assert.deepEqual([tally?.clean ?? 0, tally?.counted ?? 0], [good, counted], name);
  }
});

test("workers from an earlier version, and other kinds, count for nothing", () => {
  const old = worker("a", undefined);
  delete old.kind;
  assert.equal(tallies([old, ...many("a", 3, 0, "docs")], "frontend").size, 0);
});

test("only the latest 30 results are used, whatever order they come in", () => {
  const list = [...many("a", 0, 10), ...many("a", 30)].reverse();
  const tally = tallies(list, "frontend").get("a")!;
  assert.deepEqual([tally.clean, tally.counted], [30, 30]);
});

test("Tacet is still learning until two agents have five results", () => {
  const two = agents("a", "b");
  assert.deepEqual(leadingGroup(two, tallies([...many("a", 5), ...many("b", 4)], "frontend")), []);
  assert.deepEqual(leadingGroup(two, tallies([...many("a", 5), ...many("b", 0, 5)], "frontend")), ["a"]);
});

test("the leading group takes in agents within 20 points, and exactly 20 is within", () => {
  const group = (workers: WorkerInfo[]) => leadingGroup(agents("a", "b"), tallies(workers, "frontend"));
  assert.deepEqual(group([...many("a", 5), ...many("b", 4, 1)]), ["a", "b"]);
  assert.deepEqual(group([...many("a", 10), ...many("b", 7, 3)]), ["a"]);
  assert.deepEqual(group([...many("a", 7, 3), ...many("b", 9, 1)]), ["a", "b"]);
});

test("an agent with five results is not offered while another has fewer", () => {
  const record = tallies([...many("a", 5), ...many("b", 1)], "frontend");
  assert.deepEqual(offered(agents("a", "b"), record), ["b"]);
  assert.deepEqual(offered(agents("a"), record), ["a"], "alone, it is all there is");
});

test("open workers count towards the five, so several started at once are spread", () => {
  const open = Array.from({ length: 5 }, () => worker("a", undefined, { state: "running" }));
  assert.deepEqual(offered(agents("a", "b"), tallies(open, "frontend")), ["b"]);
});

test("ten starts without five results stops holding the others back", () => {
  const unchecked = (n: number) => Array.from({ length: n }, () => worker("b", { checks: "not_checked" }));
  assert.deepEqual(offered(agents("a", "b"), tallies([...many("a", 5), ...unchecked(9)], "frontend")), ["b"]);
  assert.deepEqual(offered(agents("a", "b"), tallies([...many("a", 5), ...unchecked(10)], "frontend")), ["a", "b"]);
});

test("while learning a pick wins, unless it is not offered or not known", () => {
  assert.deepEqual(choose([], agents("a", "b"), { profile: "b" }), { profile: "b", why: "pick" });
  assert.deepEqual(choose(many("a", 5), agents("a", "b"), { profile: "a" }), { profile: "b", why: "learning" });
  assert.deepEqual(choose([], agents("a", "b"), { profile: "nope" }), { profile: "a", why: "learning" });
});

test("with no pick the least busy is chosen, then the one with the fewest results", () => {
  assert.equal(choose([], [{ name: "a", active: 1 }, { name: "b", active: 0 }])!.profile, "b");
  assert.equal(choose(many("a", 2), agents("a", "b"))!.profile, "b");
});

test("once the record decides, a pick is ignored", () => {
  assert.deepEqual(choose([...many("a", 0, 5), ...many("b", 5)], agents("a", "b"), { profile: "a" }), { profile: "b", why: "lead" });
});

test("every tenth job decided from the record goes outside the group, to the fewest results", () => {
  const record = [...many("a", 20), ...many("b", 0, 6), ...many("c", 0, 1)];
  const decided = (n: number) => record.map((w, i) => (i < n ? { ...w, choice: { why: "lead" as const, text: "" } } : w));
  assert.deepEqual(choose(decided(8), agents("a", "b", "c")), { profile: "a", why: "lead" });
  assert.deepEqual(choose(decided(9), agents("a", "b", "c")), { profile: "c", why: "retry" });
  assert.deepEqual(choose(decided(10), agents("a", "b", "c")), { profile: "a", why: "lead" });
  const even = [...many("a", 6), ...many("b", 6)].map((w, i) => (i < 9 ? { ...w, choice: { why: "lead" as const, text: "" } } : w));
  assert.equal(choose(even, agents("a", "b"))!.why, "lead", "nobody is outside the group");
});

test("without a kind a pick is used, and without either nothing is chosen", () => {
  assert.deepEqual(chooseAgent({ workers: [], candidates: agents("a", "b"), pick: { profile: "b" } }), { profile: "b", why: "pick" });
  assert.equal(chooseAgent({ workers: [], candidates: agents("a", "b"), pick: { profile: "nope" } }), undefined);
  assert.equal(chooseAgent({ workers: [], candidates: agents("a", "b") }), undefined);
  assert.equal(chooseAgent({ workers: [], kind: "docs", candidates: [] }), undefined);
});

test("the sentences say why, in counts", () => {
  const workers = [...many("codex", 9, 2), ...many("claude-code", 6, 4), ...many("kiro", 2)];
  const label = "Login form";
  const among = ["codex", "claude-code", "kiro"];
  assert.equal(choiceText({ workers, among, kind: "frontend", label, profile: "codex", why: "lead" }), 'Started "Login form" on codex. Frontend work: 9 of 11 clean, against 6 of 10 for claude-code.');
  assert.equal(choiceText({ workers, among, kind: "frontend", label, profile: "kiro", why: "retry" }), 'Started "Login form" on kiro, to see how it does now. Frontend work: codex leads with 9 of 11 clean.');
  const pick = { profile: "kiro", reason: "it knows this UI library" };
  assert.equal(choiceText({ workers, among, kind: "frontend", label, profile: "kiro", why: "pick", pick }), 'Started "Login form" on kiro, the conductor\'s choice: it knows this UI library. Not enough frontend results yet to compare agents.');
  assert.equal(choiceText({ workers, among, kind: "frontend", label, profile: "kiro", why: "learning" }), 'Started "Login form" on kiro. Not enough frontend results yet to compare agents.');
  assert.equal(choiceText({ workers, among, label, profile: "kiro", why: "pick", pick }), 'Started "Login form" on kiro, the conductor\'s choice: it knows this UI library.');
  assert.equal(choiceText({ workers, among, label, profile: "kiro", why: "pick", pick: { profile: "kiro" } }), 'Started "Login form" on kiro, the conductor\'s choice.');
  assert.equal(choiceText({ workers, among, label, profile: "kiro", why: "pick", pick: { profile: "kiro", reason: "it is quick." } }), 'Started "Login form" on kiro, the conductor\'s choice: it is quick.');
});

test("an agent's record in a line", () => {
  const tally = (counted: number, good = counted) => ({ clean: good, counted, open: 0, started: counted });
  assert.equal(recordLine("frontend", tally(11, 9)), "Frontend work: 9 of 11 clean");
  assert.equal(recordLine("bugfix", tally(2)), "Bug-fix work: only 2 results so far");
  assert.equal(recordLine("tests", tally(1)), "Test work: only 1 result so far");
  assert.equal(recordLine("refactor", undefined), "Refactoring work: no results yet");
});

test("the sentence compares only agents that could have been chosen, and says why a better one was not", () => {
  const workers = [...many("a", 5), ...many("b", 1, 4), ...many("c", 0, 5), ...many("gone", 9)];
  const about = { workers, kind: "frontend" as const, label: "Login form", profile: "b" };
  assert.equal(
    choiceText({ ...about, why: "lead", among: ["b", "c"], away: [{ name: "a", why: "is out of usage" }] }),
    'Started "Login form" on b. Frontend work: 1 of 5 clean, against 0 of 5 for c. a has a better record, 5 of 5, but is out of usage.',
  );
  assert.equal(
    choiceText({ ...about, why: "learning", among: ["b"], away: [{ name: "a", why: "is out of usage" }] }),
    'Started "Login form" on b. Not enough frontend results to compare the agents that can work now. a has a better record, 5 of 5, but is out of usage.',
  );
  assert.equal(choiceText({ ...about, why: "lead", among: ["b", "c"], away: [] }), 'Started "Login form" on b. Frontend work: 1 of 5 clean, against 0 of 5 for c.');
  assert.doesNotMatch(choiceText({ ...about, profile: "a", why: "lead", among: ["a", "b"], away: [{ name: "c", why: "is out of usage" }] }), /out of usage/, "a worse one needs no excuse");
});
