/**
 * Acceptance conditions are declarative: a file that must exist, a change that must be made, a boundary the change must stay in.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { evaluateAccept, globMatches, parseAccept } from "../src/acceptance.js";

test("globs: ** crosses slashes, * and ? do not, the rest is literal and the whole path must match", () => {
  assert.equal(globMatches("src/auth/**", "src/auth/login.ts"), true);
  assert.equal(globMatches("src/auth/**", "src/auth/deep/er/login.ts"), true);
  assert.equal(globMatches("src/auth/**", "src/other/login.ts"), false);
  assert.equal(globMatches("src/**/x.ts", "src/x.ts"), true, '"**/" matches no folder too');
  assert.equal(globMatches("src/**/x.ts", "src/a/b/x.ts"), true);
  assert.equal(globMatches("**/x.ts", "x.ts"), true);
  assert.equal(globMatches("src/**/x.ts", "src/ax.ts"), false);
  assert.equal(globMatches("src/*.ts", "src/a.ts"), true);
  assert.equal(globMatches("src/*.ts", "src/sub/a.ts"), false);
  assert.equal(globMatches("a?c", "abc"), true);
  assert.equal(globMatches("a?c", "a/c"), false);
  assert.equal(globMatches("*.md", "README.md.bak"), false, "the whole path must match");
  assert.equal(globMatches("src/a.ts", "x/src/a.ts"), false);
  assert.equal(globMatches("SRC/*.ts", "src/a.ts"), false, "case-sensitive");
});

test("globs: regular-expression characters in a pattern are literal", () => {
  assert.equal(globMatches("a+b.ts", "a+b.ts"), true);
  assert.equal(globMatches("a+b.ts", "aab.ts"), false);
  assert.equal(globMatches("a.b", "axb"), false);
  assert.equal(globMatches("(x)/[y]/{z}^$|.ts", "(x)/[y]/{z}^$|.ts"), true);
  assert.equal(globMatches("(x)", "x"), false);
});

test("globs: a Windows path is compared with forward slashes", () => {
  assert.equal(globMatches("src/auth/**", "src\\auth\\login.ts"), true);
  assert.equal(globMatches("src\\auth\\*.ts", "src/auth/login.ts"), true);
});

test("parseAccept: absent is no conditions, valid input is kept and tidied", () => {
  assert.equal(parseAccept(undefined), undefined);
  assert.equal(parseAccept(null), undefined);
  assert.deepEqual(parseAccept([{ file: "docs\\plan.md" }, { file: "./a/b.md" }, { changed: "src/auth/**" }, { only: ["src/auth/**", "test\\**"] }]), [
    { file: "docs/plan.md" },
    { file: "a/b.md" },
    { changed: "src/auth/**" },
    { only: ["src/auth/**", "test/**"] },
  ]);
});

test("parseAccept: every invalid shape is refused with the field and the rule", () => {
  const bad: Array<[unknown, RegExp]> = [
    ["docs/plan.md", /"accept" must be an array/],
    [[], /1 to 10/],
    [Array.from({ length: 11 }, () => ({ file: "a" })), /1 to 10/],
    [["x"], /accept\[0\] must be an object/],
    [[{}], /accept\[0\] must have exactly one of/],
    [[{ file: "a", changed: "b" }], /accept\[0\] must have exactly one of/],
    [[{ nope: "a" }], /accept\[0\] must have exactly one of/],
    [[{ file: "" }], /accept\[0\]\.file must be a non-empty string/],
    [[{ file: 3 }], /accept\[0\]\.file must be a non-empty string/],
    [[{ file: "/etc/passwd" }], /accept\[0\]\.file must be a relative path/],
    [[{ file: "C:\\x\\y" }], /accept\[0\]\.file must be a relative path/],
    [[{ file: "C:x" }], /accept\[0\]\.file must be a relative path/],
    [[{ file: "\\\\server\\share" }], /accept\[0\]\.file must be a relative path/],
    [[{ file: "../x" }], /must not leave the working directory/],
    [[{ file: "a/../../x" }], /must not leave the working directory/],
    [[{ file: "a\\..\\..\\x" }], /must not leave the working directory/],
    [[{ changed: "" }], /accept\[0\]\.changed must be a non-empty string/],
    [[{ changed: 4 }], /accept\[0\]\.changed must be a non-empty string/],
    [[{ only: "src/**" }], /accept\[0\]\.only must be a list of 1 to 20/],
    [[{ only: [] }], /accept\[0\]\.only must be a list of 1 to 20/],
    [[{ only: Array.from({ length: 21 }, () => "a") }], /accept\[0\]\.only must be a list of 1 to 20/],
    [[{ only: ["a", ""] }], /accept\[0\]\.only must be a list of 1 to 20/],
    [[{ only: ["a", 3] }], /accept\[0\]\.only must be a list of 1 to 20/],
  ];
  for (const [value, message] of bad) assert.throws(() => parseAccept(value), message, JSON.stringify(value));
});

test("a file inside the directory is allowed even when its name contains dots", () => {
  assert.deepEqual(parseAccept([{ file: "a/..b/c..d" }]), [{ file: "a/..b/c..d" }]);
});

test("evaluateAccept: file, changed and only, with a reason for each failure", () => {
  const cwd = mkdtempSync(join(tmpdir(), "tacet-accept-"));
  try {
    mkdirSync(join(cwd, "docs"));
    mkdirSync(join(cwd, "adir"));
    writeFileSync(join(cwd, "docs", "plan.md"), "x");
    const results = evaluateAccept(
      [{ file: "docs/plan.md" }, { file: "docs/missing.md" }, { file: "adir" }, { changed: "src/**" }, { changed: "docs/**" }, { only: ["src/**"] }, { only: ["src/**", "docs/**"] }],
      { cwd, changedFiles: ["src/a.ts", "docs/plan.md", "x/y.ts", "x/z.ts", "x/w.ts", "x/v.ts"] },
    );
    assert.deepEqual(
      results.map((r) => [r.condition, r.passed]),
      [
        ["file docs/plan.md exists", true],
        ["file docs/missing.md exists", false],
        ["file adir exists", false],
        ["changed a file matching src/**", true],
        ["changed a file matching docs/**", true],
        ["changed only files matching src/**", false],
        ["changed only files matching src/**, docs/**", false],
      ],
    );
    assert.match(results[1]!.detail!, /no such file/);
    assert.match(results[2]!.detail!, /not a file/);
    assert.match(results[5]!.detail!, /docs\/plan\.md, x\/y\.ts, x\/z\.ts/);
    assert.match(results[5]!.detail!, /and 2 more/);
    assert.equal(results[0]!.detail, undefined);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("evaluateAccept: nothing changed passes only, fails changed; no worktree fails both safe", () => {
  const cwd = mkdtempSync(join(tmpdir(), "tacet-accept-"));
  try {
    const none = evaluateAccept([{ only: ["src/**"] }, { changed: "src/**" }], { cwd, changedFiles: [] });
    assert.deepEqual(none.map((r) => r.passed), [true, false]);
    assert.match(none[1]!.detail!, /changed no files/);

    writeFileSync(join(cwd, "a.md"), "x");
    const blind = evaluateAccept([{ file: "a.md" }, { only: ["**"] }, { changed: "**" }], { cwd, changedFiles: undefined });
    assert.deepEqual(blind.map((r) => r.passed), [true, false, false]);
    assert.equal(blind[1]!.detail, "it has no worktree of its own, so its changes cannot be told apart");
    assert.equal(blind[2]!.detail, "it has no worktree of its own, so its changes cannot be told apart");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
