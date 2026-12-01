import assert from "node:assert/strict";
import { test } from "node:test";
import { namedProfile } from "../src/policy/named-agent.js";

const usable = [
  { name: "claude-code", agent: "claude-code" },
  { name: "kiro", agent: "kiro" },
  { name: "codex", agent: "codex" },
  { name: "fast", agent: "opencode" },
];

test("an agent named as a whole word is found, in any case", () => {
  assert.equal(namedProfile("have a kiro worker write the notes API", usable), "kiro");
  assert.equal(namedProfile("Have KIRO do it.", usable), "kiro");
  assert.equal(namedProfile("kiro, please", usable), "kiro");
  assert.equal(namedProfile("(codex)", usable), "codex");
});

test("a longer word is not the agent", () => {
  assert.equal(namedProfile("ask kirov to do it", usable), undefined);
  assert.equal(namedProfile("a kirogram", usable), undefined);
  assert.equal(namedProfile("kiro-style naming", usable), undefined);
});

test("a profile name with a dash is one name", () => {
  assert.equal(namedProfile("use claude-code for this", usable), "claude-code");
  assert.equal(namedProfile("use claude for this", usable), undefined);
});

test("a profile is named by its agent name too", () => {
  assert.equal(namedProfile("let opencode write it", usable), "fast");
  assert.equal(namedProfile("let fast write it", usable), "fast");
});

test("two agents named, or none, name nothing", () => {
  assert.equal(namedProfile("kiro or codex, either", usable), undefined);
  assert.equal(namedProfile("write the notes API", usable), undefined);
  assert.equal(namedProfile("", usable), undefined);
});

test("an agent that is not usable is not matched, and does not count as a second name", () => {
  assert.equal(namedProfile("have gemini write it", usable), undefined);
  assert.equal(namedProfile("have kiro write it, not gemini", usable), "kiro");
});

test("a negated name is not named: the one agent ruled out does not get the work", () => {
  assert.equal(namedProfile("not kiro, please", usable), undefined);
  assert.equal(namedProfile("Not Kiro", usable), undefined);
  assert.equal(namedProfile("never use kiro", usable), undefined);
  assert.equal(namedProfile("without the kiro worker", usable), undefined);
  assert.equal(namedProfile("anything but kiro", usable), undefined);
  assert.equal(namedProfile("instead of kiro", usable), undefined);
  assert.equal(namedProfile("rather than using kiro", usable), undefined);
  assert.equal(namedProfile("do not use kiro", usable), undefined);
  assert.equal(namedProfile("don't use kiro", usable), undefined);
  assert.equal(namedProfile("dont kiro", usable), undefined);
  assert.equal(namedProfile("skip kiro, avoid kiro", usable), undefined);
});

test("what is left after the negated names is named, as before", () => {
  assert.equal(namedProfile("not kiro, use codex", usable), "codex");
  assert.equal(namedProfile("use kiro, not codex", usable), "kiro");
  assert.equal(namedProfile("kiro is fine. Do not use codex.", usable), "kiro");
  assert.equal(namedProfile("not kiro and not codex", usable), undefined);
  assert.equal(namedProfile("kiro or codex, but not codex", usable), undefined); // the first codex is not negated
});

test("one occurrence that is not negated is enough to name it", () => {
  assert.equal(namedProfile("use kiro, not kiro-style naming", usable), "kiro");
  assert.equal(namedProfile("no, kiro is not what I want. kiro it is", usable), "kiro");
});

test("a negation holds only inside its sentence and its reach", () => {
  assert.equal(namedProfile("Not today. Kiro please", usable), "kiro");
  assert.equal(namedProfile("no more questions; kiro", usable), "kiro");
  assert.equal(namedProfile("not\nkiro", usable), "kiro");
  // A comma, or more than two filler words, ends the reach.
  assert.equal(namedProfile("not, kiro", usable), "kiro");
  assert.equal(namedProfile("not a to the kiro", usable), "kiro");
  // Words that only contain a negation are not one.
  assert.equal(namedProfile("a note about kiro", usable), "kiro");
  assert.equal(namedProfile("I know kiro", usable), "kiro");
});

test("a negation never adds a name", () => {
  assert.equal(namedProfile("not gemini", usable), undefined);
  assert.equal(namedProfile("do not use anything", usable), undefined);
  assert.equal(namedProfile("not kiro, not codex, not claude-code", usable), undefined);
});

test("double negation is not understood: it reads as ruling the agent out, so the person gets the card", () => {
  assert.equal(namedProfile("don't avoid kiro", usable), undefined);
});

test("a profile name with regex characters does not break the match", () => {
  assert.equal(namedProfile("use a.b today", [{ name: "a.b", agent: "x" }]), "a.b");
  assert.equal(namedProfile("use axb today", [{ name: "a.b", agent: "x" }]), undefined);
  assert.equal(namedProfile("use c++ today", [{ name: "c++", agent: "cpp" }]), "c++");
});
