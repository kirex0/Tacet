import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, realpath as realpathCallback, realpathSync, statSync } from "node:fs";
import { copyFile, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import type { WorkerFile } from "../core/types.js";
import { workerBase, workerFileChanges, workerFileDiff } from "../git/changes.js";
import { isCopiedWorktreePath, readWorktreeCopies } from "../git/bootstrap.js";
import { slug } from "../git/worktree.js";
import { mkdirLocalAsync } from "../git/local-dir.js";
import type { StorageProvider } from "../providers/storage.js";
import { fileKind } from "./kinds.js";
import { sweep } from "./sweep.js";

const run = promisify(execFile);
const realPath = promisify(realpathCallback.native);

/** Most files listed per worker, and the longest path taken in. */
export const MAX_FILES = 300;
const MAX_PATH = 1000;
/** Kept copies: per file and per worker. Past either, no copy is made and the row stays. */
const COPY_FILE_MAX = 5 * 1024 * 1024;
const COPY_WORKER_MAX = 50 * 1024 * 1024;
/** Text handed over as an artifact with no file behind it. */
const CONTENT_MAX = 1024 * 1024;
/** Sweeps and copies are given this long, and then left for the next time. */
const REFRESH_LIMIT_MS = 10_000;
const DIFF_MAX = 2 * 1024 * 1024;
/** Paths handed to one git command, so a long list stays under the command line limit. */
const CHUNK = 40;
const COPY_KINDS = new Set(["document", "diagram", "image", "data"]);

export interface TrackedWorker {
  id: string;
  taskId: string;
  cwd: string;
  branch?: string;
  baseCommit?: string;
  isolated: boolean;
  startedAt: string;
}

export type Located = { file: WorkerFile; from: { type: "path"; path: string } | { type: "git"; ref: string; path: string } };

export interface FileTrackerOptions {
  projectRoot: string;
  storage: StorageProvider;
  /** Where kept copies live: `<storeDir>/<workerId>/<fileId>`. */
  storeDir: string;
  /** Where the one line about a failure goes. A failure is never anything more than that. */
  log?: (workerId: string, line: string) => void;
}

/** A row as kept: the public file, plus what only Tacet needs to know about it. */
interface Row {
  file: WorkerFile;
  /** Text handed over with no file behind it; read only from its kept copy, never from the working directory. */
  virtual?: true;
  /** Git has said what happened to the file, so a guess from its age no longer applies. */
  decided?: true;
}

interface Copy {
  size: number;
  mtimeMs: number;
}

interface State {
  workerId: string;
  rows: Map<string, Row>;
  truncated: boolean;
  copies: Map<string, Copy>;
  /** The size each file had when its start was last looked at for text or bytes. Not stored. */
  sniffed: Map<string, number | null>;
  writing: Promise<void>;
  refreshing?: Promise<boolean>;
  again?: boolean;
}

interface Doc {
  workerId: string;
  rows: Row[];
  truncated: boolean;
  copies: Record<string, Copy>;
}

type Source = WorkerFile["sources"][number];

const isWindows = process.platform === "win32";
const forward = (path: string) => path.replace(/\\/g, "/");
// Some agents report Windows paths as file-URI pathnames ("/F:/x"); resolve() would read that as "F:\F:\x".
const unslashDrive = (path: string) => (isWindows ? path.replace(/^[\\/]([A-Za-z]:[\\/])/, "$1") : path);
const lower = (path: string) => (isWindows ? path.toLowerCase() : path);
const now = () => new Date().toISOString();

/**
 * One name per file: the same path spelled with backslashes, or in another case of the drive letter, is one file.
 * A path inside the working directory is named by where it is in it, so the name does not depend on where that is.
 */
const keyOfRow = (file: WorkerFile, virtual?: boolean) => (virtual ? `virtual:${file.path}` : file.outside ? `out:${lower(file.path)}` : `in:${lower(file.path)}`);
const idOf = (key: string) => createHash("sha1").update(key).digest("hex").slice(0, 12);

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function git(cwd: string, args: string[], timeout = REFRESH_LIMIT_MS): Promise<string> {
  const { stdout } = await run("git", ["-C", cwd, ...args], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout });
  return stdout;
}

/** Which of `paths` a git listing command names. Literal, so a glob character in a name means that character. */
async function listed(cwd: string, command: string[], paths: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < paths.length; i += CHUNK) {
    // A command that finds none exits non-zero; that is an answer, not a failure.
    const out = await git(cwd, ["--literal-pathspecs", ...command, "-z", "--", ...paths.slice(i, i + CHUNK)]).catch(() => "");
    for (const name of out.split("\0")) if (name) found.add(name);
  }
  return found;
}

/**
 * The list of files each worker made, merged from its tool calls, git, a sweep for what git does not show,
 * and what it declared on purpose; and the copies that keep documents readable once a worktree is gone.
 * It only ever reads a worker's directory.
 */
export class FileTracker {
  private readonly states = new Map<string, State>();
  private readonly roots = new Map<string, string[]>();

  constructor(private readonly options: FileTrackerOptions) {}

  /** Restores the lists an earlier run stored. A worker with none has an empty list. */
  async load(): Promise<void> {
    for (const doc of await this.options.storage.list<Doc>("files")) {
      if (!doc || typeof doc.workerId !== "string" || !Array.isArray(doc.rows)) continue;
      const state = this.stateOf(doc.workerId);
      for (const row of doc.rows) state.rows.set(keyOfRow(row.file, row.virtual), row);
      state.truncated = doc.truncated === true;
      for (const [id, copy] of Object.entries(doc.copies ?? {})) state.copies.set(id, copy);
    }
  }

  list(workerId: string): { files: WorkerFile[]; truncated: boolean } {
    const state = this.states.get(workerId);
    if (!state) return { files: [], truncated: false };
    return { files: this.files(state).map((f) => structuredClone(f)), truncated: state.truncated };
  }

  /** Waits for what has been recorded so far to be stored. */
  flush(workerId: string): Promise<void> {
    return this.states.get(workerId)?.writing ?? Promise.resolve();
  }

  /**
   * Records files a tool call wrote. Synchronous, and reads no more than a file's size and times,
   * so it can sit in the path of every update. True when the list changed.
   */
  noteTool(worker: TrackedWorker, paths: string[]): boolean {
    const state = this.stateOf(worker.id);
    const before = this.view(state);
    for (const path of paths) {
      try {
        if (typeof path !== "string" || path === "" || path.length > MAX_PATH || path.includes("\0")) continue;
        const abs = isAbsolute(unslashDrive(path)) ? resolve(unslashDrive(path)) : resolve(worker.cwd, path);
        if (abs.length > MAX_PATH) continue;
        try {
          if (statSync(abs).isDirectory()) continue;
        } catch {
          // Missing is a delete; any other trouble reads as missing below too.
        }
        const row = this.upsert(state, worker, abs, "tool");
        if (row) this.inspect(worker, row);
      } catch {
        // A path that cannot be looked at is not worth stopping the others for.
      }
    }
    if (this.view(state) === before) return false;
    this.save(state).catch(() => {});
    return true;
  }

  /**
   * Reads what git and the sweep say, and brings the copies up to date. Never throws, and gives up after ten seconds.
   * True when the list changed.
   */
  refresh(worker: TrackedWorker): Promise<boolean> {
    const state = this.stateOf(worker.id);
    // One pass at a time per worker; a request that comes in meanwhile earns one more pass.
    if (state.refreshing) {
      state.again = true;
      return state.refreshing;
    }
    const pass: Promise<boolean> = (async () => {
      let changed = false;
      do {
        state.again = false;
        changed = (await this.refreshOnce(worker, state)) || changed;
      } while (state.again);
      return changed;
    })().finally(() => {
      state.refreshing = undefined;
    });
    state.refreshing = pass;
    return pass;
  }

  /** Hands over something on purpose. Stored before it returns. Errors name the field and the rule. */
  async declare(worker: TrackedWorker, input: { title: string; path?: string; content?: string; name?: string; description?: string }): Promise<WorkerFile> {
    const title = input.title.trim();
    if (!title) throw new Error('"title" is required and must be a non-empty string');
    if (input.path !== undefined && input.content !== undefined) throw new Error('give either "path" or "content", not both');
    if (input.path === undefined && input.content === undefined) throw new Error('"path" or "content" is required: the file to show, or the text to show');
    const state = this.stateOf(worker.id);
    const artifact = { title, ...(input.description ? { description: input.description } : {}) };

    let row: Row;
    if (input.content !== undefined) {
      const name = input.name?.trim();
      if (!name) throw new Error('"name" is required with "content": the name to show it under, such as "flow.mmd"');
      if (name.length > 200 || /[\\/\0]/.test(name) || name === "." || name === "..") {
        throw new Error('"name" must be a plain file name with no folder in it, such as "flow.mmd"');
      }
      const bytes = Buffer.from(input.content, "utf8");
      if (bytes.length > CONTENT_MAX) throw new Error(`"content" must be at most 1 MB (it is ${bytes.length} bytes); write it to a file and give "path"`);
      row = this.room(state, `virtual:${name}`, name, false, "declared", true);
      row.virtual = true;
      const { kind } = fileKind(name, bytes.subarray(0, 8192));
      Object.assign(row.file, { kind, binary: false, change: "created", size: bytes.length, updatedAt: now(), available: true, artifact });
      await this.writeCopy(worker.id, row.file.id, bytes);
      state.copies.set(row.file.id, { size: bytes.length, mtimeMs: Date.now() });
    } else {
      const given = input.path!;
      if (!given.trim() || given.length > MAX_PATH || given.includes("\0")) throw new Error(`"path" must be a file path of at most ${MAX_PATH} characters`);
      const abs = isAbsolute(unslashDrive(given)) ? resolve(unslashDrive(given)) : resolve(worker.cwd, given);
      let found;
      try {
        found = statSync(abs);
      } catch {
        throw new Error(`"path" does not exist: ${given}. Give a file that exists, relative to ${forward(worker.cwd)} or absolute`);
      }
      if (found.isDirectory()) throw new Error(`"path" is a folder, not a file: ${given}. Declare the files in it, or put the text in "content"`);
      if (this.place(worker, abs).inside && !(await this.insideReal(worker, abs))) {
        throw new Error(`"path" resolves outside the working directory through a link: ${given}. Copy the file into the working directory first`);
      }
      row = this.upsert(state, worker, abs, "declared", true)!;
      this.inspect(worker, row);
      await this.decide(worker, row);
      row.file.artifact = artifact;
      await this.sniff(worker, state, row);
      await this.copyOne(worker, state, row);
      await this.settle(worker, row);
    }
    await this.save(state);
    return structuredClone(row.file);
  }

  /** Where a file's bytes can be read now, or undefined when they cannot. The id must be one of this worker's own. */
  async locate(worker: TrackedWorker, fileId: string): Promise<Located | undefined> {
    const row = this.find(worker.id, fileId);
    if (!row) return undefined;
    const file = structuredClone(row.file);
    const live = await this.liveFile(worker, row);
    if (live) return { file, from: { type: "path", path: live } };
    const copy = this.copyPath(worker.id, file.id);
    if (existsSync(copy)) return { file, from: { type: "path", path: copy } };
    const branch = await this.onBranch(worker, row);
    return branch ? { file, from: branch } : undefined;
  }

  /** The unified diff of an isolated worker's text file against where it started; undefined when there is none to show. */
  async diff(worker: TrackedWorker, fileId: string): Promise<{ diff: string; truncated: boolean } | undefined> {
    const row = this.find(worker.id, fileId);
    if (!row || !worker.isolated || !worker.branch || row.virtual || row.file.outside || row.file.binary || row.file.folder) return undefined;
    const path = row.file.path;
    let text: string;
    try {
      if (existsSync(worker.cwd)) {
        text = await workerFileDiff(this.options.projectRoot, { cwd: worker.cwd, branch: worker.branch, taskId: worker.taskId, baseCommit: worker.baseCommit }, path);
      } else {
        // The worktree is gone; what was committed on its branch can still be compared.
        if (!worker.baseCommit) return undefined;
        const base = await this.baseOf(worker);
        text = await git(this.options.projectRoot, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-renames", base, `refs/heads/${worker.branch}`, "--", path]);
      }
    } catch {
      return undefined;
    }
    if (!text) return undefined;
    return text.length > DIFF_MAX ? { diff: text.slice(0, DIFF_MAX), truncated: true } : { diff: text, truncated: false };
  }

  // ---- the list -----------------------------------------------------------

  private stateOf(workerId: string): State {
    let state = this.states.get(workerId);
    if (!state) {
      state = { workerId, rows: new Map(), truncated: false, copies: new Map(), sniffed: new Map(), writing: Promise.resolve() };
      this.states.set(workerId, state);
    }
    return state;
  }

  private find(workerId: string, fileId: string): Row | undefined {
    for (const row of this.states.get(workerId)?.rows.values() ?? []) if (row.file.id === fileId) return row;
    return undefined;
  }

  private files(state: State): WorkerFile[] {
    return [...state.rows.values()].map((r) => r.file).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /** What front ends see, as text, for telling whether a pass changed anything. */
  private view(state: State): string {
    return JSON.stringify({ files: this.files(state), truncated: state.truncated });
  }

  /** The directory roots a path is judged against: as given, and with links resolved. */
  private rootsOf(cwd: string): string[] {
    let roots = this.roots.get(cwd);
    if (!roots) {
      roots = [resolve(cwd)];
      try {
        const real = realpathSync.native(cwd);
        if (!roots.includes(real)) roots.push(real);
      } catch {
        // The directory is gone; the name it had is all there is.
      }
      this.roots.set(cwd, roots);
    }
    return roots;
  }

  private place(worker: TrackedWorker, abs: string): { inside: boolean; path: string } {
    for (const root of this.rootsOf(worker.cwd)) {
      if (isInside(root, abs)) return { inside: true, path: forward(relative(root, abs)) };
    }
    return { inside: false, path: forward(abs) };
  }

  /** The row for a key, made if need be. When the list is full, only `evict` may push something out; otherwise it throws. */
  private room(state: State, key: string, path: string, outside: boolean, source: Source, evict = false): Row {
    let row = state.rows.get(key);
    if (!row) {
      if (state.rows.size >= MAX_FILES) {
        const victim = evict ? [...state.rows.entries()].find(([, r]) => !r.file.artifact) : undefined;
        state.truncated = true;
        if (!victim) throw new Error("this worker's file list is full");
        state.rows.delete(victim[0]);
        state.copies.delete(victim[1].file.id);
      }
      const { kind, binary } = fileKind(path);
      row = { file: { id: idOf(key), path, outside, change: "modified", kind, sources: [source], size: null, binary, added: null, removed: null, updatedAt: now(), available: false } };
      state.rows.set(key, row);
    } else if (!row.file.sources.includes(source)) {
      row.file.sources.push(source);
    }
    return row;
  }

  /** The row for a path, made if need be. Undefined when the list is full. */
  private upsert(state: State, worker: TrackedWorker, abs: string, source: Source, evict = false): Row | undefined {
    const place = this.place(worker, abs);
    const key = place.inside ? `in:${lower(place.path)}` : `out:${lower(place.path)}`;
    try {
      return this.room(state, key, place.path, !place.inside, source, evict);
    } catch (error) {
      if (evict) throw error;
      return undefined;
    }
  }

  private pathOf(worker: TrackedWorker, row: Row): string {
    return row.file.outside ? row.file.path : join(worker.cwd, row.file.path);
  }

  /** Size, times and a first guess at what happened to a file, from one look at it. */
  private inspect(worker: TrackedWorker, row: Row): void {
    if (row.virtual || row.file.folder) return;
    const file = row.file;
    try {
      const st = statSync(this.pathOf(worker, row));
      if (!st.isFile()) return;
      file.size = st.size;
      file.updatedAt = new Date(st.mtimeMs).toISOString();
      if (file.change === "deleted") {
        // It is back, so what git said before no longer holds.
        file.change = "modified";
        delete row.decided;
      }
      if (!row.decided) {
        // Born after the worker began means it made the file. Git settles the rest at the next pass.
        const started = Date.parse(worker.startedAt) || 0;
        file.change = st.birthtimeMs > 0 && st.birthtimeMs >= started ? "created" : "modified";
      }
      file.available = true;
    } catch {
      if (file.change !== "deleted") file.updatedAt = now();
      file.change = "deleted";
      file.size = null;
      file.available = false;
    }
  }

  /** What this worker's own changes are measured from; "HEAD" for a worker with no stored base, as before. */
  private async baseOf(worker: TrackedWorker): Promise<string> {
    if (!worker.baseCommit || !worker.branch) return worker.baseCommit ?? "HEAD";
    return workerBase(this.options.projectRoot, { cwd: worker.cwd, branch: worker.branch, taskId: worker.taskId, baseCommit: worker.baseCommit }).catch(() => worker.baseCommit!);
  }

  /** Asks git whether a file was there at the start, which settles "created" or "modified" for one file. */
  private async decide(worker: TrackedWorker, row: Row): Promise<void> {
    const file = row.file;
    if (row.virtual || file.folder || file.outside || file.change === "deleted" || row.decided) return;
    const base = await this.baseOf(worker);
    const known = await listed(worker.cwd, ["ls-tree", "-r", "--name-only", base], [file.path]);
    file.change = known.has(file.path) ? "modified" : "created";
  }

  /** Looks at the start of a file with a name Tacet does not know, to tell text from bytes. Once per size. */
  private async sniff(worker: TrackedWorker, state: State, row: Row): Promise<void> {
    const file = row.file;
    if (row.virtual || file.folder || file.change === "deleted" || (file.kind !== "code" && file.kind !== "other")) return;
    if (state.sniffed.get(file.id) === file.size) return;
    // Through the same check as reading, so a link cannot make this open something outside.
    const from = file.outside ? this.pathOf(worker, row) : await this.liveFile(worker, row);
    if (!from) return;
    let handle;
    try {
      handle = await open(from, "r");
      const head = Buffer.alloc(8192);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      Object.assign(file, fileKind(file.path, head.subarray(0, bytesRead)));
      state.sniffed.set(file.id, file.size);
    } catch {
      // Unreadable for now (a file mid-write, or a lock): keep what the name says and look again next time.
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  // ---- refreshing ---------------------------------------------------------

  private async refreshOnce(worker: TrackedWorker, state: State): Promise<boolean> {
    const stop = { value: false };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolveLate) => {
      timer = setTimeout(() => resolveLate("late"), REFRESH_LIMIT_MS);
      timer.unref();
    });
    const work = this.read(worker, state, Date.now() + REFRESH_LIMIT_MS, stop);
    // If the clock wins, the work may still be running; it is told to stop and its failure is nobody's concern.
    work.catch(() => {});
    try {
      const result = await Promise.race([work, late]);
      if (result === "late") {
        stop.value = true;
        this.options.log?.(worker.id, "tacet: reading this worker's files took too long; the list will be brought up to date later");
        return false;
      }
      return result;
    } catch (error) {
      stop.value = true;
      this.options.log?.(worker.id, `tacet: could not read this worker's files (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async read(worker: TrackedWorker, state: State, deadline: number, stop: { value: boolean }): Promise<boolean> {
    if (!existsSync(worker.cwd)) return false;
    const started = new Date(Date.parse(worker.startedAt) || 0);
    const checkpoint = () => {
      if (stop.value || Date.now() > deadline) throw new Error("out of time");
    };

    // The two read different things and write nothing the other reads, so they run side by side.
    const [changes, swept, copiedWorktreePaths] = await Promise.all([
      worker.isolated && worker.branch
        ? workerFileChanges(this.options.projectRoot, { cwd: worker.cwd, branch: worker.branch, taskId: worker.taskId, baseCommit: worker.baseCommit }, MAX_FILES).catch(() => undefined)
        : undefined,
      sweep(worker.cwd, started, deadline),
      readWorktreeCopies(this.options.projectRoot, worker.cwd),
    ]);
    checkpoint();

    const before = this.view(state);
    const status = new Map<string, "added" | "modified" | "deleted">();
    const seen = new Set<string>();
    for (const found of changes?.files ?? []) {
      if (isCopiedWorktreePath(copiedWorktreePaths, found.path)) continue;
      const row = this.upsert(state, worker, join(worker.cwd, found.path), "git");
      if (!row) continue;
      seen.add(row.file.id);
      row.file.added = found.added;
      row.file.removed = found.removed;
      status.set(row.file.id, found.status);
      row.decided = true;
    }
    if (changes?.truncated) state.truncated = true;
    for (const found of swept) {
      if (isCopiedWorktreePath(copiedWorktreePaths, found.path)) continue;
      const row = this.upsert(state, worker, join(worker.cwd, found.path), "scan");
      if (!row) continue;
      seen.add(row.file.id);
      if (found.folder) Object.assign(row.file, { kind: "other", binary: false, folder: true, change: "created", size: null, available: false });
    }

    const rows = [...state.rows.values()].filter((r) => !r.virtual && !r.file.folder);
    for (const row of rows) this.inspect(worker, row);
    checkpoint();

    // What git says about each file settles what the guess from the file's age could not.
    const base = await this.baseOf(worker);
    const unsaid = rows.filter((r) => !r.file.outside && !status.has(r.file.id));
    const inBase = await listed(worker.cwd, ["ls-tree", "-r", "--name-only", base], unsaid.map((r) => r.file.path));
    for (const row of unsaid) {
      row.decided = true;
      if (row.file.change !== "deleted") row.file.change = inBase.has(row.file.path) ? "modified" : "created";
    }
    for (const row of rows) {
      const said = status.get(row.file.id);
      if (said) row.file.change = said === "added" ? "created" : said === "deleted" ? "deleted" : "modified";
      if (row.file.change === "deleted") {
        row.file.size = null;
        row.file.available = false;
      }
    }
    checkpoint();

    // A file made and removed again is not something the worker produced; nor, for an isolated worker, one put back as it was.
    const doomed = new Set<string>();
    const lookedAt = rows.filter((r) => !r.file.outside && !r.file.artifact);
    for (const row of lookedAt) if (row.file.change === "deleted" && !inBase.has(row.file.path) && status.get(row.file.id) !== "deleted") doomed.add(row.file.id);
    if (changes) {
      const quiet = lookedAt.filter((r) => r.file.change !== "deleted" && !seen.has(r.file.id));
      const ignored = await listed(worker.cwd, ["check-ignore"], quiet.map((r) => r.file.path));
      for (const row of quiet) if (!ignored.has(row.file.path)) doomed.add(row.file.id);
    }
    for (const [key, row] of state.rows) {
      if (!doomed.has(row.file.id)) continue;
      state.rows.delete(key);
      state.copies.delete(row.file.id);
      state.sniffed.delete(row.file.id);
    }
    checkpoint();

    for (const row of state.rows.values()) await this.sniff(worker, state, row);
    checkpoint();
    const copied = await this.copyAll(worker, state, checkpoint);
    for (const row of state.rows.values()) await this.settle(worker, row);
    checkpoint();

    if (stop.value) return false;
    const changed = this.view(state) !== before;
    if (changed || copied) await this.save(state);
    return changed;
  }

  /** Whether a row's bytes can still be read, for the list's `available`. */
  private async settle(worker: TrackedWorker, row: Row): Promise<void> {
    if (row.file.folder) return;
    row.file.available = Boolean(await this.liveFile(worker, row)) || existsSync(this.copyPath(worker.id, row.file.id)) || Boolean(await this.onBranch(worker, row));
  }

  // ---- copies -------------------------------------------------------------

  private copyPath(workerId: string, fileId: string): string {
    return join(this.options.storeDir, workerId, fileId);
  }

  private async writeCopy(workerId: string, fileId: string, bytes: Uint8Array): Promise<void> {
    const to = this.copyPath(workerId, fileId);
    await mkdirLocalAsync(dirname(to));
    const scratch = `${to}.part`;
    try {
      await writeFile(scratch, bytes);
      await rename(scratch, to);
    } catch (error) {
      await rm(scratch, { force: true }).catch(() => {});
      throw error;
    }
  }

  /** Which files get a kept copy: declared ones, ones outside the directory, and documents git does not hold. */
  private async copyAll(worker: TrackedWorker, state: State, checkpoint: () => void): Promise<boolean> {
    const candidates = [...state.rows.values()].filter((r) => !r.virtual && !r.file.folder && r.file.change !== "deleted");
    const undecided = candidates.filter((r) => !r.file.outside && !r.file.artifact && COPY_KINDS.has(r.file.kind));
    const tracked = await listed(worker.cwd, ["ls-files"], undecided.map((r) => r.file.path));
    let any = false;
    for (const row of candidates) {
      checkpoint();
      const wanted = row.file.outside || Boolean(row.file.artifact) || (COPY_KINDS.has(row.file.kind) && !tracked.has(row.file.path));
      if (wanted && (await this.copyOne(worker, state, row))) any = true;
    }
    return any;
  }

  /** Copies one file if it is new or has changed since. True when a copy was written. */
  private async copyOne(worker: TrackedWorker, state: State, row: Row): Promise<boolean> {
    const file = row.file;
    try {
      const from = file.outside ? this.pathOf(worker, row) : await this.liveFile(worker, row);
      if (!from) return false;
      const st = await stat(from);
      if (!st.isFile() || st.size > COPY_FILE_MAX) return false;
      const kept = state.copies.get(file.id);
      if (kept && kept.size === st.size && kept.mtimeMs === st.mtimeMs && existsSync(this.copyPath(worker.id, file.id))) return false;
      let used = 0;
      for (const [id, copy] of state.copies) if (id !== file.id) used += copy.size;
      if (used + st.size > COPY_WORKER_MAX) return false;
      const to = this.copyPath(worker.id, file.id);
      await mkdirLocalAsync(dirname(to));
      const scratch = `${to}.part`;
      try {
        await copyFile(from, scratch);
        await rename(scratch, to);
      } catch (error) {
        await rm(scratch, { force: true }).catch(() => {});
        throw error;
      }
      state.copies.set(file.id, { size: st.size, mtimeMs: st.mtimeMs });
      return true;
    } catch {
      // A file being written, locked or just gone is left for the next pass; a declaration still stands without its copy.
      return false;
    }
  }

  // ---- reading ------------------------------------------------------------

  /** Whether `abs`, with every link followed, is still inside the worker's directory. Returns its real path if so. */
  private async insideReal(worker: TrackedWorker, abs: string): Promise<string | undefined> {
    try {
      const real = await realPath(abs);
      const root = await realPath(worker.cwd);
      return isInside(root, real) ? real : undefined;
    } catch {
      return undefined;
    }
  }

  /** The file where it lives now, or undefined: gone, a folder, outside the directory (a copy is the only way to it), or reached through a link. */
  private async liveFile(worker: TrackedWorker, row: Row): Promise<string | undefined> {
    if (row.virtual || row.file.outside || row.file.folder) return undefined;
    const real = await this.insideReal(worker, join(worker.cwd, row.file.path));
    if (!real) return undefined;
    try {
      return (await stat(real)).isFile() ? real : undefined;
    } catch {
      return undefined;
    }
  }

  /** The file as committed on the worker's branch, or on its task's integration branch. */
  private async onBranch(worker: TrackedWorker, row: Row): Promise<{ type: "git"; ref: string; path: string } | undefined> {
    if (!worker.isolated || !worker.branch || row.virtual || row.file.outside || row.file.folder) return undefined;
    const path = row.file.path;
    for (const ref of [`refs/heads/${worker.branch}`, `refs/heads/tacet/${slug(worker.taskId)}`]) {
      const found = await git(this.options.projectRoot, ["cat-file", "-t", `${ref}:${path}`]).then(
        (type) => type.trim() === "blob",
        () => false,
      );
      if (found) return { type: "git", ref, path };
    }
    return undefined;
  }

  // ---- storing ------------------------------------------------------------

  private save(state: State): Promise<void> {
    const doc: Doc = { workerId: state.workerId, rows: [...state.rows.values()], truncated: state.truncated, copies: Object.fromEntries(state.copies) };
    const write = state.writing.then(() => this.options.storage.put("files", state.workerId, doc));
    // The next write waits for this one but is not poisoned by its failure; the caller of this one still sees it.
    state.writing = write.catch(() => {});
    return write;
  }
}

/** What opening a located file gives: its size, whether `limit` cut it short, and its bytes as a stream. */
export async function openLocated(located: Located, projectRoot: string, limit?: number): Promise<{ size: number; truncated: boolean; stream: Readable }> {
  const from = located.from;
  if (from.type === "path") {
    const size = (await stat(from.path)).size;
    const end = limit !== undefined && size > limit ? limit - 1 : undefined;
    const empty = size === 0 || limit === 0;
    return { size, truncated: end !== undefined, stream: empty ? Readable.from([]) : createReadStream(from.path, end === undefined ? undefined : { start: 0, end }) };
  }
  const spec = `${from.ref}:${from.path}`;
  const size = Number((await git(projectRoot, ["cat-file", "-s", spec])).trim());
  const child = spawn("git", ["-C", projectRoot, "cat-file", "blob", spec], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  const cap = limit ?? Infinity;
  async function* bytes() {
    let sent = 0;
    try {
      for await (const chunk of child.stdout) {
        const buffer = chunk as Buffer;
        if (sent + buffer.length > cap) {
          yield buffer.subarray(0, cap - sent);
          return;
        }
        sent += buffer.length;
        yield buffer;
      }
    } finally {
      child.kill();
    }
  }
  return { size, truncated: size > cap, stream: Readable.from(bytes()) };
}

/** The same, read whole into memory: for small things and tests. */
export async function readLocated(located: Located, projectRoot: string, limit?: number): Promise<{ size: number; truncated: boolean; bytes: Buffer }> {
  const { size, truncated, stream } = await openLocated(located, projectRoot, limit);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return { size, truncated, bytes: Buffer.concat(chunks) };
}
