/**
 * A card that goes unanswered is announced on a webhook; one that is answered in time is not.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter } from "../src/adapters/adapter.js";
import type { GatewayEvent } from "../src/core/types.js";
import { Gateway, type GatewayOptions } from "../src/gateway.js";
import { notifyFormat, notifyRequest } from "../src/notify.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

let dir: string;
let server: Server;
let hook: string;
let answer = 200;
let received: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
let gateway: Gateway;
let events: GatewayEvent[];
const conductor = { role: "conductor" as const };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, label: string) => {
  for (let i = 0; i < 200 && !what(); i++) await pause(25);
  assert.ok(what(), `timed out waiting for: ${label}`);
};
const noAgents: AgentAdapter = {
  start: async () => {
    throw new Error("no agent runs in this test");
  },
};

async function fresh(overrides: Partial<GatewayOptions> = {}): Promise<void> {
  await gateway?.shutdown();
  received = [];
  events = [];
  answer = 200;
  gateway = new Gateway({
    auth: new LocalTokenAuth(),
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter: noAgents,
    profiles: [],
    projectRoot: join(dir, "shop-api"),
    availableProfiles: [],
    rulesFile: join(dir, "rules.json"),
    schedulesFile: join(dir, "schedules.json"),
    notify: { url: hook, afterSeconds: 0.15 },
    ...overrides,
  });
  await gateway.listen();
  await gateway.subscribe((event) => events.push(event));
}

const raise = () => gateway.handleTool(conductor, "card_raise", { title: "Ship on Friday?", body: "The migration `DROP TABLE carts` is in this release.", options: ["Yes", "No"] }) as Promise<{ card: string }>;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "tacet-notify-"));
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.writeHead(answer).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  hook = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
});
after(async () => {
  await gateway.shutdown();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("a card nobody answers is announced once, by title only", async () => {
  await fresh();
  const { card } = await raise();
  await pause(60);
  assert.equal(received.length, 0, "not before the delay");
  await until(() => received.length === 1, "the notification");
  assert.deepEqual(JSON.parse(received[0]!.body), { source: "tacet", title: "Ship on Friday?", kind: "conductor", project: "shop-api" });
  await until(() => events.some((e) => e.type === "notify.sent" && e.cardId === card && e.sent), "the gateway to record it");
  await pause(300);
  assert.equal(received.length, 1);
});

test("a card answered in time is not announced; the card's text is sent only when asked for", async () => {
  await fresh();
  const { card } = await raise();
  await gateway.answerCard(card, { optionId: "o1" });
  await pause(350);
  assert.equal(received.length, 0);

  await fresh({ notify: { url: hook, afterSeconds: 0.05, includeBody: true, format: "slack" } });
  await raise();
  await until(() => received.length === 1, "the notification");
  assert.deepEqual(JSON.parse(received[0]!.body), { text: "*Tacet · shop-api*\nShip on Friday?\nThe migration `DROP TABLE carts` is in this release." });
});

test("a receiver that fails does not disturb anything, and the failure is recorded", async () => {
  await fresh();
  answer = 500;
  const { card } = await raise();
  await until(() => events.some((e) => e.type === "notify.sent" && !e.sent), "the failure");
  const failure = events.find((e) => e.type === "notify.sent")!;
  assert.deepEqual(failure.type === "notify.sent" && [failure.sent, failure.error], [false, "the receiver answered 500"]);
  await gateway.answerCard(card, { optionId: "o2" });
  assert.equal(gateway.listCards().length, 0);

  await fresh({ notify: undefined });
  await raise();
  await pause(250);
  assert.equal(received.length, 0, "nothing is sent unless it is configured");
});

test("each kind of receiver gets the request it expects", () => {
  const notice = { title: "Worker ab12 may be stuck", kind: "stuck", project: "café" };
  assert.equal(notifyFormat("https://hooks.slack.com/services/T/B/x"), "slack");
  assert.equal(notifyFormat("https://discord.com/api/webhooks/1/x"), "discord");
  assert.equal(notifyFormat("https://ntfy.sh/my-topic"), "ntfy");
  assert.equal(notifyFormat("https://example.invalid/hook"), "json");
  assert.equal(notifyFormat("https://example.invalid/hook", "ntfy"), "ntfy");

  assert.deepEqual(JSON.parse(notifyRequest("u", "discord", notice).body), { content: "**Tacet · café**\nWorker ab12 may be stuck" });
  const ntfy = notifyRequest("u", "ntfy", notice);
  assert.deepEqual([ntfy.body, ntfy.headers.title, ntfy.headers.tags], ["Worker ab12 may be stuck", "Tacet - caf-", "bell"]);
});
