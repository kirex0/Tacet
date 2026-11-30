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

test("a negation is not understood: a message that says not kiro, and names no other agent, still matches kiro", () => {
  assert.equal(namedProfile("not kiro, please", usable), "kiro");
  assert.equal(namedProfile("not kiro, use codex", usable), undefined);
});

test("a profile name with regex characters does not break the match", () => {
  assert.equal(namedProfile("use a.b today", [{ name: "a.b", agent: "x" }]), "a.b");
  assert.equal(namedProfile("use axb today", [{ name: "a.b", agent: "x" }]), undefined);
  assert.equal(namedProfile("use c++ today", [{ name: "c++", agent: "cpp" }]), "c++");
});
