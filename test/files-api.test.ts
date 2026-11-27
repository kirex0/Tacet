/**
 * The file routes: the list, the bytes of one file by id, a download, the diff, and what is refused.
 * A real gateway on a real port, with a stand-in agent that only sits in its turn.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentSession, StartSessionOptions } from "../src/adapters/adapter.js";
import type { AgentProfile, WorkerFile } from "../src/core/types.js";
import { Gateway } from "../src/gateway.js";
import { LocalTokenAuth } from "../src/providers/auth.js";
import { LocalProcessRunner } from "../src/providers/runner.js";
import { MemoryStorage } from "../src/providers/storage.js";

class Session implements AgentSession {
  readonly sessionId = "s1";
  readonly capabilities = { resume: false, needsLogin: false };
  readonly availableModels: string[] = [];
  readonly exited = new Promise<{ code: number | null }>(() => {});
  constructor(readonly options: StartSessionOptions) {}
  prompt() {
    return new Promise<{ stopReason: string }>(() => {});
  }
  async cancel() {}
  async close() {}
}
const sessions: Session[] = [];
const adapter: AgentAdapter = { start: async (options) => (sessions.push(new Session(options)), sessions.at(-1)!) };
const profiles: AgentProfile[] = [{ name: "alpha", agent: "alpha", command: "x" }];

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let root: string;
let repo: string;
let gateway: Gateway;
let auth: LocalTokenAuth;
let worker: { id: string; cwd: string };
const ids: Record<string, string> = {};
let linkId: string | undefined;

const get = (path: string, headers: Record<string, string> = {}, token: string | null = auth.token) =>
  fetch(`${gateway.url}${path}`, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const content = (name: string, query = "", headers: Record<string, string> = {}) => get(`/v1/workers/${worker.id}/files/${ids[name]}${query}`, headers);
const caller = () => ({ role: "worker" as const, workerId: worker.id });
const declare = async (name: string, title = name) => {
  const made = (await gateway.handleTool(caller(), "artifact", { title, path: name })) as { file_id: string };
  ids[name] = made.file_id;
};

before(async () => {
  root = mkdtempSync(join(tmpdir(), "tacet-files-api-"));
  repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "app.ts"), "export const app = 1;\n");
  writeFileSync(join(repo, ".gitignore"), ".tacet/\n");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-m", "init");

  auth = new LocalTokenAuth();
  gateway = new Gateway({
    auth,
    storage: new MemoryStorage(),
    runner: new LocalProcessRunner(),
    adapter,
    profiles,
    projectRoot: repo,
    defaultWorkerProfile: "alpha",
    availableProfiles: ["alpha"],
    rulesFile: join(repo, ".tacet", "rules.json"),
    watch: { repeatLimit: 0, silentMinutes: 0, maxTurnMinutes: 0, intervalMs: 1000, overlapEveryMs: 0 },
  });
  await gateway.listen();
  const started = await gateway.startWorker({ taskId: "API-1", brief: "x" });
  worker = { id: started.id, cwd: started.cwd };
  for (let i = 0; i < 100 && !(await gateway.listWorkers()).some((w) => w.id === worker.id && w.state !== "starting"); i++) await pause(20);

  const cwd = worker.cwd;
  writeFileSync(join(cwd, "app.ts"), "export const app = 2;\nexport const more = 1;\n");
  writeFileSync(join(cwd, "notes.md"), "# Notes\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  writeFileSync(join(cwd, "page.html"), "<h1>Hi</h1><script>window.pwned = 1</script>");
  writeFileSync(join(cwd, "flow.svg"), "<svg xmlns='http://www.w3.org/2000/svg' width='4' height='4'><script>1</script></svg>");
  writeFileSync(join(cwd, "pic.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]));
  writeFileSync(join(cwd, "paper.pdf"), Buffer.from("%PDF-1.4\n%\u0000\u0001"));
  writeFileSync(join(cwd, "blob.bin"), Buffer.from([0, 1, 2, 3, 4]));
  writeFileSync(join(cwd, "clip.mp4"), Buffer.alloc(100, 7));
  writeFileSync(join(cwd, "huge.txt"), Buffer.alloc(3 * 1024 * 1024, 97));
  for (const name of ["notes.md", "page.html", "flow.svg", "pic.png", "paper.pdf", "blob.bin", "clip.mp4", "huge.txt"]) await declare(name);
  // A file the agent reported writing, with nothing declared about it.
  await gateway.handleTool(caller(), "artifact", { title: "Plain", path: "app.ts" }).then((made) => (ids["app.ts"] = (made as { file_id: string }).file_id));

  // A folder in the worktree that is really somewhere else.
  const secret = join(root, "secret");
  mkdirSync(secret);
  writeFileSync(join(secret, "passwords.txt"), "hunter2\n");
  try {
    symlinkSync(secret, join(cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
    sessions.find((s) => s.options.cwd === worker.cwd)!.options.hooks.onUpdate({ kind: "tool", toolCallId: "link", toolKind: "edit", status: "completed", paths: [join(cwd, "linked", "passwords.txt")] });
    for (let i = 0; i < 100 && !gateway.listWorkerFiles(worker.id).files.some((f) => f.path === "linked/passwords.txt"); i++) await pause(20);
    linkId = gateway.listWorkerFiles(worker.id).files.find((f) => f.path === "linked/passwords.txt")?.id;
  } catch {
    // This platform cannot make the link; the test says so.
  }
});

after(async () => {
  await gateway.shutdown();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const NO_RUN = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

test("the list: every file, with its row", async () => {
  const response = await get(`/v1/workers/${worker.id}/files`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; result: { files: WorkerFile[]; truncated: boolean } };
  assert.equal(body.ok, true);
  assert.equal(body.result.truncated, false);
  const byPath = Object.fromEntries(body.result.files.map((f) => [f.path, f]));
  assert.equal(byPath["notes.md"]?.kind, "document");
  assert.equal(byPath["notes.md"]?.artifact?.title, "notes.md");
  assert.equal(byPath["pic.png"]?.kind, "image");
  assert.equal(byPath["blob.bin"]?.kind, "other");
  assert.equal(byPath["app.ts"]?.change, "modified");
  assert.equal(byPath["app.ts"]?.id, ids["app.ts"]);
});

test("a worker that is not known has no list to read", async () => {
  assert.equal((await get("/v1/workers/nobody/files")).status, 404);
  assert.equal((await get("/v1/workers/nobody/files/abc")).status, 404);
  assert.equal((await get("/v1/workers/nobody/files/abc/diff")).status, 404);
});

test("everything needs the session: no token, no file", async () => {
  assert.equal((await get(`/v1/workers/${worker.id}/files/${ids["notes.md"]}`, {}, null)).status, 401);
  assert.equal((await get(`/v1/workers/${worker.id}/files`, {}, "wrong")).status, 401);
  assert.equal((await get(`/v1/workers/${worker.id}/files/${ids["notes.md"]}`, { origin: "https://evil.example" })).status, 403);
});

test("Markdown comes back as plain text with a policy that allows nothing", async () => {
  const response = await content("notes.md");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "# Notes\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-security-policy"), NO_RUN);
  assert.equal(response.headers.get("content-disposition"), null);
});

test("HTML is plain text unless it is asked for as a sandboxed preview", async () => {
  const plain = await content("page.html");
  assert.equal(plain.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(plain.headers.get("content-security-policy"), NO_RUN);
  assert.match(await plain.text(), /<script>/);

  const preview = await content("page.html", "?preview=1");
  assert.equal(preview.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(preview.headers.get("content-security-policy"), "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'");
  assert.equal(preview.headers.get("x-content-type-options"), "nosniff");
  assert.equal(preview.headers.get("cache-control"), "no-store");

  const notHtml = await content("notes.md", "?preview=1");
  assert.equal(notHtml.headers.get("content-type"), "text/plain; charset=utf-8", "preview is for HTML only");
});

test("images, SVG and PDF have their own types; anything unknown is a download", async () => {
  const svg = await content("flow.svg");
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  assert.equal(svg.headers.get("content-security-policy"), NO_RUN);
  assert.equal(svg.headers.get("x-content-type-options"), "nosniff");

  const png = await content("pic.png");
  assert.equal(png.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await png.arrayBuffer())].slice(0, 4), [137, 80, 78, 71]);

  const pdf = await content("paper.pdf");
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.headers.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'", "no sandbox, or the browser's own viewer cannot open it");
  assert.equal(pdf.headers.get("x-content-type-options"), "nosniff");
  assert.equal(pdf.headers.get("cache-control"), "no-store");

  const bin = await content("blob.bin");
  assert.equal(bin.headers.get("content-type"), "application/octet-stream");
  assert.match(bin.headers.get("content-disposition") ?? "", /^attachment; filename="blob\.bin"/);
  assert.equal(bin.headers.get("content-security-policy"), NO_RUN);
});

test("download=1 makes any file an attachment, whole", async () => {
  const response = await content("notes.md", "?download=1");
  assert.match(response.headers.get("content-disposition") ?? "", /^attachment; filename="notes\.md"; filename\*=UTF-8''notes\.md$/);
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");

  const html = await content("page.html", "?download=1&preview=1");
  assert.equal(html.headers.get("content-type"), "text/plain; charset=utf-8", "a download is never rendered");

  const whole = await content("huge.txt", "?download=1");
  assert.equal(whole.headers.get("x-tacet-truncated"), null);
  assert.equal((await whole.arrayBuffer()).byteLength, 3 * 1024 * 1024);
});

test("inline text is cut at 2 MB and says so", async () => {
  const response = await content("huge.txt");
  assert.equal(response.headers.get("x-tacet-truncated"), "1");
  assert.equal(response.headers.get("content-length"), String(2 * 1024 * 1024));
  assert.equal((await response.arrayBuffer()).byteLength, 2 * 1024 * 1024);
});

test("video can be asked for a part of itself", async () => {
  const response = await content("clip.mp4", "", { range: "bytes=10-19" });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "bytes 10-19/100");
  assert.equal(response.headers.get("content-type"), "video/mp4");
  assert.equal((await response.arrayBuffer()).byteLength, 10);
  const whole = await content("clip.mp4");
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
});

test("an id that is not one of this worker's is 404, whatever it looks like", async () => {
  for (const bad of ["0123456789ab", "..%2F..%2Fetc%2Fpasswd", encodeURIComponent(join(worker.cwd, "app.ts")), "notes.md"]) {
    const response = await get(`/v1/workers/${worker.id}/files/${bad}`);
    assert.equal(response.status, 404, bad);
    assert.equal(((await response.json()) as { ok: boolean }).ok, false);
  }
});

test("the diff of a changed file against where the worker started", async () => {
  const response = await get(`/v1/workers/${worker.id}/files/${ids["app.ts"]}/diff`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; result: { diff: string; truncated: boolean } };
  assert.equal(body.result.truncated, false);
  assert.match(body.result.diff, /^-export const app = 1;$/m);
  assert.match(body.result.diff, /^\+export const more = 1;$/m);

  assert.equal((await get(`/v1/workers/${worker.id}/files/${ids["blob.bin"]}/diff`)).status, 404, "a binary file has none");
  assert.equal((await get(`/v1/workers/${worker.id}/files/0123456789ab/diff`)).status, 404);
});

test("a link inside the worktree that leads outside it is refused", async (t) => {
  if (!linkId) return t.skip("this platform cannot create the link");
  const response = await get(`/v1/workers/${worker.id}/files/${linkId}`);
  assert.equal(response.status, 404);
  assert.doesNotMatch(await response.text(), /hunter2/);
  const download = await get(`/v1/workers/${worker.id}/files/${linkId}?download=1`);
  assert.equal(download.status, 404);
});

test("a file recorded as outside the working directory is served only from its kept copy", async () => {
  const elsewhere = join(root, "elsewhere.txt");
  writeFileSync(elsewhere, "from outside\n");
  const made = (await gateway.handleTool(caller(), "artifact", { title: "Elsewhere", path: elsewhere })) as { file_id: string };
  const row = gateway.listWorkerFiles(worker.id).files.find((f) => f.id === made.file_id);
  assert.equal(row?.outside, true);
  const first = await get(`/v1/workers/${worker.id}/files/${made.file_id}`);
  assert.equal(await first.text(), "from outside\n");
  // Changed after it was copied: the page still gets the copy, until a refresh makes a new one.
  writeFileSync(elsewhere, "changed behind our back\n");
  const second = await get(`/v1/workers/${worker.id}/files/${made.file_id}`);
  assert.equal(await second.text(), "from outside\n");
});

test("a mockup given as content is previewed as a page, is shown as a block, and is written nowhere in the worktree", async () => {
  const page = `<!doctype html><title>Settings</title><style>button{color:teal}</style><p>Settings</p><button>Save</button><script>document.title = "ran"</script>`;
  const made = (await gateway.handleTool(caller(), "artifact", { title: "Settings page", content: page, name: "settings.html" })) as { file_id: string };
  assert.equal(gateway.listWorkerFiles(worker.id).files.find((f) => f.id === made.file_id)?.path, "settings.html");

  const preview = await get(`/v1/workers/${worker.id}/files/${made.file_id}?preview=1`);
  assert.equal(preview.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(preview.headers.get("content-security-policy"), "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'");
  assert.equal(await preview.text(), page);

  const shown = (await gateway.handleTool({ role: "conductor" }, "chat_block", { type: "artifact", data: { worker_id: worker.id, file_id: made.file_id } })) as { shown: boolean };
  assert.equal(shown.shown, true);

  assert.equal(existsSync(join(worker.cwd, "settings.html")), false);
  assert.doesNotMatch(git(worker.cwd, "status", "--porcelain"), /settings/);

  const revised = (await gateway.handleTool(caller(), "artifact", { title: "Settings page", content: page.replace("Save", "Save changes"), name: "settings-v2.html" })) as { file_id: string };
  assert.notEqual(revised.file_id, made.file_id);
  assert.equal(await (await get(`/v1/workers/${worker.id}/files/${made.file_id}?preview=1`)).text(), page, "the first card still shows the first version");
});
