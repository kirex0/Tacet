import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

test("npm test runs every test file", () => {
  const script = (JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> }).scripts.test!;
  const listed = new Set(script.split(" ").filter((word) => word.endsWith(".test.ts")));
  const files = readdirSync("test").filter((name) => name.endsWith(".test.ts")).map((name) => `test/${name}`);
  assert.deepEqual(files.filter((file) => !listed.has(file)), [], "add these to the test script in package.json");
  assert.deepEqual([...listed].filter((file) => !files.includes(file)), [], "these are listed but do not exist");
});
