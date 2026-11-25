/** The settings files in docs/hosted-mode.md, so the guide's examples keep loading. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadServerSettings } from "../src/server/settings.js";

const guide = readFileSync(new URL("../docs/hosted-mode.md", import.meta.url), "utf8");
const examples = [...guide.matchAll(/<!-- settings -->\s*```json\r?\n([\s\S]*?)\r?\n```/g)].map((m) => m[1]!);
const dir = mkdtempSync(join(tmpdir(), "tacet-hosted-guide-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("the guide marks a settings example for each way of signing in", () => {
  assert.ok(examples.length >= 5, `docs/hosted-mode.md has ${examples.length} marked settings examples`);
});

examples.forEach((text, index) => {
  test(`settings example ${index + 1} in docs/hosted-mode.md loads`, () => {
    const file = join(dir, `example-${index}.json`);
    writeFileSync(file, text);
    const parsed = JSON.parse(text) as { sessionSecretEnv?: string; auth?: { login?: { clientSecretEnv?: string } } };
    // Every variable an example names is supplied, as a long enough value.
    const env: NodeJS.ProcessEnv = {};
    for (const name of [parsed.sessionSecretEnv, parsed.auth?.login?.clientSecretEnv]) if (name) env[name] = "x".repeat(40);
    const settings = loadServerSettings(file, env);
    assert.ok(settings.publicUrl.startsWith("http"));
  });
});
