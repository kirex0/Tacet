/**
 * The web GUI's file viewer logic, with no DOM: which viewer a file gets, how lists are filtered and grouped,
 * what a link in a Markdown file may do, and the reducer's file, plan and report state.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GatewayEvent, WorkerFile, WorkerInfo } from "../src/core/types.js";
import { contentUrl, filterFiles, groupByTask, groupForInspector, parseDelimited, previewKind, resolveLink, viewerFor } from "../gui/src/files.js";
import { initial, reduce } from "../gui/src/reducer.js";

const file = (path: string, extra: Partial<WorkerFile> = {}): WorkerFile => {
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  const kind: WorkerFile["kind"] = (
    { md: "document", mmd: "diagram", svg: "diagram", png: "image", ts: "code", json: "data", csv: "data", html: "document", mp4: "media", pdf: "document" } as Record<string, WorkerFile["kind"]>
  )[ext] ?? "other";
  return {
    id: `id-${path}`,
    path,
    outside: false,
    change: "created",
    kind,
    sources: ["tool"],
    size: 100,
    binary: kind === "image" || kind === "media" || kind === "other" || ext === "pdf",
    added: null,
    removed: null,
    updatedAt: "2026-11-22T10:00:00.000Z",
    available: true,
    ...extra,
  };
};

test("viewerFor picks a viewer from the extension and what is known of the file", () => {
  assert.equal(viewerFor(file("docs/a.md")), "markdown");
  assert.equal(viewerFor(file("docs/a.MD")), "markdown");
  assert.equal(viewerFor(file("flow.mmd")), "mermaid");
  assert.equal(viewerFor(file("flow.svg")), "image");
  assert.equal(viewerFor(file("pic.png")), "image");
  assert.equal(viewerFor(file("src/a.ts")), "text");
  assert.equal(viewerFor(file("data.json")), "json");
  assert.equal(viewerFor(file("data.csv")), "table");
  assert.equal(viewerFor(file("index.html")), "html");
  assert.equal(viewerFor(file("clip.mp4")), "media");
  assert.equal(viewerFor(file("paper.pdf")), "pdf");
  assert.equal(viewerFor(file("blob.bin")), "card");
  assert.equal(viewerFor(file("blob.bin", { binary: true })), "card");
  assert.equal(viewerFor(file("notes.zzz", { kind: "code", binary: false })), "text");
  assert.equal(viewerFor(file("docs/a.md", { available: false })), "card");
  assert.equal(viewerFor(file("docs/a.md", { change: "deleted" })), "card");
  assert.equal(viewerFor(file("big.log", { kind: "code", binary: false, size: 3 * 1024 * 1024 })), "card");
  assert.equal(viewerFor(file("build/", { kind: "other", folder: true })), "card");
  assert.equal(viewerFor(file("model.ipynb", { kind: "data" })), "card");
});

test("previewKind draws HTML in the chat as well as images and diagrams", () => {
  assert.equal(previewKind("settings.html"), "html", "a mockup declared as content has a bare name");
  assert.equal(previewKind("mockups/Settings.HTM"), "html");
  assert.equal(previewKind("flow.svg"), "image");
  assert.equal(previewKind("flow.mmd"), "diagram");
  assert.equal(previewKind("notes.md"), undefined);
  assert.equal(previewKind("page.html.txt"), undefined);
});

test("filterFiles applies each filter and the name", () => {
  const list = [
    file("docs/a.md"),
    file("docs/plan.md", { artifact: { title: "The plan" } }),
    file("flow.svg"),
    file("pic.png"),
    file("src/a.ts"),
    file("data.json"),
    file("blob.bin"),
  ];
  const paths = (files: WorkerFile[]) => files.map((f) => f.path);
  assert.equal(filterFiles(list, "all", "").length, 7);
  assert.deepEqual(paths(filterFiles(list, "artifacts", "")), ["docs/plan.md"]);
  assert.deepEqual(paths(filterFiles(list, "documents", "")), ["docs/a.md", "docs/plan.md"]);
  assert.deepEqual(paths(filterFiles(list, "visuals", "")), ["flow.svg", "pic.png"]);
  assert.deepEqual(paths(filterFiles(list, "code", "")), ["src/a.ts", "data.json"]);
  assert.deepEqual(paths(filterFiles(list, "all", "PLAN")), ["docs/plan.md"]);
  assert.deepEqual(paths(filterFiles(list, "all", "the plan")), ["docs/plan.md"]);
  assert.deepEqual(paths(filterFiles(list, "documents", "src")), []);
});

test("groupForInspector sorts into the four groups and drops empty ones", () => {
  const groups = groupForInspector([file("src/a.ts"), file("blob.bin"), file("docs/a.md"), file("docs/plan.md", { artifact: { title: "Plan" } }), file("flow.svg")]);
  assert.deepEqual(
    groups.map((g) => [g.title, g.files.map((f) => f.path)]),
    [
      ["Artifacts", ["docs/plan.md"]],
      ["Documents and diagrams", ["docs/a.md", "flow.svg"]],
      ["Code and data", ["src/a.ts"]],
      ["Other", ["blob.bin"]],
    ],
  );
  assert.deepEqual(groupForInspector([]), []);
});

test("groupByTask groups by task then worker and leaves out workers with no files", () => {
  const worker = (id: string, taskId: string) => ({ id, taskId, agent: "claude", state: "running" }) as WorkerInfo;
  const groups = groupByTask([worker("w1", "T-1"), worker("w2", "T-1"), worker("w3", "T-2"), worker("w4", "T-3")], {
    w1: [file("a.ts")],
    w2: [file("b.ts"), file("c.ts")],
    w3: [file("d.ts")],
    w4: [],
  });
  assert.deepEqual(
    groups.map((g) => [g.task, g.workers.map((w) => [w.worker.id, w.files.length])]),
    [
      ["T-2", [["w3", 1]]],
      ["T-1", [["w1", 1], ["w2", 2]]],
    ],
  );
});

test("resolveLink allows http(s), same-worker files and nothing else", () => {
  const from = file("docs/guide.md");
  const files = [from, file("docs/img/a.png"), file("top.png"), file("docs/deep/b.png")];
  assert.deepEqual(resolveLink("https://x.test/a", from, files), { type: "external", url: "https://x.test/a" });
  assert.deepEqual(resolveLink("http://x.test/a?b=1#c", from, files), { type: "external", url: "http://x.test/a?b=1#c" });
  assert.deepEqual(resolveLink("./img/a.png", from, files), { type: "file", file: files[1] });
  assert.deepEqual(resolveLink("img/a.png", from, files), { type: "file", file: files[1] });
  assert.deepEqual(resolveLink("../top.png", from, files), { type: "file", file: files[2] });
  assert.deepEqual(resolveLink("/top.png", from, files), { type: "file", file: files[2] });
  assert.deepEqual(resolveLink("deep/b.png#frag", from, files), { type: "file", file: files[3] });
  assert.deepEqual(resolveLink("img/missing.png", from, files), { type: "none" });
  assert.deepEqual(resolveLink("../../etc/passwd", from, files), { type: "none" });
  assert.deepEqual(resolveLink("javascript:alert(1)", from, files), { type: "none" });
  assert.deepEqual(resolveLink("JavaScript:alert(1)", from, files), { type: "none" });
  assert.deepEqual(resolveLink("data:text/html,<b>x</b>", from, files), { type: "none" });
  assert.deepEqual(resolveLink("//evil.test/a.png", from, files), { type: "none" });
  assert.deepEqual(resolveLink("file:///etc/passwd", from, files), { type: "none" });
  assert.deepEqual(resolveLink("", from, files), { type: "none" });
  assert.deepEqual(resolveLink("#section", from, files), { type: "none" });
  assert.deepEqual(resolveLink("https://", from, files), { type: "none" });
});

test("resolveLink works from a file outside the worker's folder", () => {
  const from = file("/home/u/notes/a.md", { outside: true });
  const files = [from, file("/home/u/notes/pic.png"), file("/home/u/other.png")];
  assert.deepEqual(resolveLink("pic.png", from, files), { type: "file", file: files[1] });
  assert.deepEqual(resolveLink("../other.png", from, files), { type: "file", file: files[2] });
  assert.deepEqual(resolveLink("../../../../../x.png", from, files), { type: "none" });
});

test("contentUrl names the route and encodes the ids", () => {
  assert.equal(contentUrl("w1", "abc"), "/v1/workers/w1/files/abc");
  assert.equal(contentUrl("w1", "abc", "download"), "/v1/workers/w1/files/abc?download=1");
  assert.equal(contentUrl("w1", "abc", "preview"), "/v1/workers/w1/files/abc?preview=1");
  assert.equal(contentUrl("w 1", "a/b"), "/v1/workers/w%201/files/a%2Fb");
});

test("parseDelimited reads quoted fields and stops at the row limit", () => {
  assert.deepEqual(parseDelimited('a,b\n1,"x, y"\r\n"he said ""hi""",3\n', ",", 100), { rows: [["a", "b"], ["1", "x, y"], ['he said "hi"', "3"]], more: false });
  assert.deepEqual(parseDelimited("a\tb\n1\t2", "\t", 100).rows, [["a", "b"], ["1", "2"]]);
  const many = Array.from({ length: 10 }, (_, i) => `r${i}`).join("\n");
  const limited = parseDelimited(many, ",", 3);
  assert.equal(limited.rows.length, 3);
  assert.equal(limited.more, true);
  assert.deepEqual(parseDelimited("", ",", 3), { rows: [], more: false });
});

let seq = 0;
const event = (body: Record<string, unknown>) => ({ seq: ++seq, at: "2026-11-22T10:00:00.000Z", ...body }) as GatewayEvent;

test("the reducer keeps the sequence of each worker's latest worker.files event", () => {
  let state = reduce(initial, { type: "event", event: event({ type: "worker.files", workerId: "w1", total: 2, artifacts: 0 }) });
  const first = state.filesSeq["w1"];
  assert.equal(first, seq);
  state = reduce(state, { type: "event", event: event({ type: "worker.files", workerId: "w1", total: 3, artifacts: 1 }) });
  assert.equal(state.filesSeq["w1"], seq);
  assert.ok(state.filesSeq["w1"]! > first!);
  assert.equal(state.filesSeq["w2"], undefined);
});

test("the reducer keeps each worker's latest plan", () => {
  let state = reduce(initial, { type: "event", event: event({ type: "worker.update", workerId: "w1", update: { kind: "plan", entries: [{ content: "one", status: "pending" }] } }) });
  assert.deepEqual(state.plans["w1"], [{ content: "one", status: "pending" }]);
  state = reduce(state, { type: "event", event: event({ type: "worker.update", workerId: "w1", update: { kind: "plan", entries: [{ content: "one", status: "completed" }, { content: "two" }] } }) });
  assert.deepEqual(state.plans["w1"], [{ content: "one", status: "completed" }, { content: "two" }]);
  // Other updates leave it alone.
  state = reduce(state, { type: "event", event: event({ type: "worker.update", workerId: "w1", update: { kind: "text", text: "hi" } }) });
  assert.equal(state.plans["w1"]?.length, 2);
});

test("the reducer keeps at most the 20 newest reports, newest last", () => {
  let state = initial;
  for (let i = 1; i <= 21; i++) {
    state = reduce(state, { type: "event", event: event({ type: "worker.report", workerId: "w1", report: { status: "progress", summary: `report ${i}`, structured: true, at: "2026-11-22T10:00:00.000Z" } }) });
  }
  const reports = state.reports["w1"]!;
  assert.equal(reports.length, 20);
  assert.equal(reports[0]!.summary, "report 2");
  assert.equal(reports.at(-1)!.summary, "report 21");
});

test("an unknown event or a new field changes nothing and does not throw", () => {
  const state = reduce(initial, { type: "event", event: event({ type: "worker.from_the_future", workerId: "w1" }) });
  assert.deepEqual(state.filesSeq, {});
  assert.deepEqual(state.plans, {});
  assert.deepEqual(state.reports, {});
});
