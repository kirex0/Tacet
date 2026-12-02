/** Headless mode in the web GUI, with no DOM: initial view, navigation and the composer. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { HEADLESS_NOTICE, initialView, navVisible, showComposer, type NavView } from "../gui/src/headless.js";

const VIEWS: NavView[] = ["conversation", "dashboard", "files", "rules", "schedules", "settings"];

test("headless opens on the Dashboard, native and older gateways on the Conversation", () => {
  assert.equal(initialView("headless"), "dashboard");
  assert.equal(initialView("native"), "conversation");
  assert.equal(initialView(undefined), "conversation");
});

test("headless hides only Schedules", () => {
  assert.deepEqual(VIEWS.filter((v) => navVisible(v, "headless")), ["conversation", "dashboard", "files", "rules", "settings"]);
  assert.deepEqual(VIEWS.filter((v) => navVisible(v, "native")), VIEWS);
  assert.deepEqual(VIEWS.filter((v) => navVisible(v, undefined)), VIEWS);
});

test("headless has no composer and says why", () => {
  assert.equal(showComposer("headless"), false);
  assert.equal(showComposer("native"), true);
  assert.equal(showComposer(undefined), true);
  assert.match(HEADLESS_NOTICE, /^Headless MCP mode is active — chat runs in your external agent\./);
});
