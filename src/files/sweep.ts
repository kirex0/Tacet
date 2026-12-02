import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { isCopiedWorktreePath, readWorktreeCopiesForCwd } from "../git/bootstrap.js";

const run = promisify(execFile);

export interface Swept {
  /** Relative to the working directory, with forward slashes. */
  path: string;
  /** True for a row that stands for a whole folder too large to list. */
  folder?: boolean;
}

/** Folders that hold what tools produce, not what a worker wrote. Never looked into. */
const SKIP = new Set([".git", ".tacet", "node_modules", "dist", "build", "out", "target", ".venv", "venv", "__pycache__", ".next", ".cache", "coverage"]);

const MAX_DEPTH = 6;
const MAX_PER_DIRECTORY = 200;
const MAX_TOTAL = 500;
/** Names looked at in one directory before it counts as too big, whatever their age. */
const MAX_LOOKED_AT = 2000;

/** The deadline passed: what was found so far stands. */
class OutOfTime extends Error {}
/** A folder went past a bound: it is shown as one row. */
class Overflow extends Error {}

async function git(cwd: string, args: string[], timeout: number): Promise<string> {
  // Without this, `git status` refreshes the worker's own index file, and a worker's index is not ours to write.
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  const { stdout } = await run("git", ["-C", cwd, ...args], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, env, timeout });
  return stdout;
}

/**
 * The untracked and ignored files a worker wrote since it started: what neither its tool calls nor `git diff` report,
 * such as a PNG a script put in an ignored folder. Bounded in depth, breadth and total, and read-only.
 * A folder that goes past a bound is one row, not expanded. A directory that is not a repository has none.
 */
export async function sweep(cwd: string, since: Date, deadline = Date.now() + 10_000): Promise<Swept[]> {
  const left = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new OutOfTime();
    return ms;
  };
  const sinceMs = since.getTime();
  let listing: string;
  let prefix: string;
  let copied: string[];
  try {
    [prefix, listing, copied] = await Promise.all([
      git(cwd, ["rev-parse", "--show-prefix"], left()).then((s) => s.trim()),
      git(cwd, ["status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all", "--", "."], left()),
      readWorktreeCopiesForCwd(cwd),
    ]);
  } catch {
    return [];
  }

  const rows = new Map<string, Swept>();
  const collapsed = new Set<string>();
  const perDirectory = new Map<string, number>();
  const folderRow = (path: string) => {
    for (const key of [...rows.keys()]) if (key.startsWith(`${path}/`)) rows.delete(key);
    collapsed.add(path);
    rows.set(path, { path, folder: true });
  };
  const inCollapsed = (path: string) => {
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) if (collapsed.has(path.slice(0, slash))) return true;
    return false;
  };
  const skipped = (path: string) => path.split("/").some((segment) => SKIP.has(segment)) || isCopiedWorktreePath(copied, path);

  /** A file the listing named, kept when it is new enough and its folder is not too crowded. */
  const addFile = async (path: string): Promise<void> => {
    if (rows.size >= MAX_TOTAL || skipped(path) || inCollapsed(path)) return;
    try {
      const stat = await lstat(join(cwd, path));
      if (!stat.isFile() || stat.mtimeMs < sinceMs) return;
    } catch {
      // Gone since it was listed, or not ours to read.
      return;
    }
    const slash = path.lastIndexOf("/");
    const dir = slash === -1 ? "" : path.slice(0, slash);
    const count = (perDirectory.get(dir) ?? 0) + 1;
    perDirectory.set(dir, count);
    if (dir && count > MAX_PER_DIRECTORY) folderRow(dir);
    else rows.set(path, { path });
  };

  /** Walks one ignored folder. Throws `Overflow` when it must be shown as a single row instead. */
  const walk = async (dir: string, depth: number, budget: { left: number }): Promise<Swept[]> => {
    left();
    const found: Swept[] = [];
    let names;
    try {
      names = await readdir(join(cwd, dir), { withFileTypes: true });
    } catch {
      return found;
    }
    if (names.length > MAX_LOOKED_AT) throw new Overflow();
    const folders: string[] = [];
    let counted = 0;
    for (const entry of names) {
      if (SKIP.has(entry.name)) continue;
      const path = `${dir}/${entry.name}`;
      if (isCopiedWorktreePath(copied, path)) continue;
      if (entry.isDirectory()) {
        folders.push(path);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        if ((await lstat(join(cwd, path))).mtimeMs < sinceMs) continue;
      } catch {
        continue;
      }
      if (++counted > MAX_PER_DIRECTORY || --budget.left < 0) throw new Overflow();
      found.push({ path });
    }
    for (const path of folders) {
      if (depth >= MAX_DEPTH) {
        // Too deep to open: a folder that changed recently is one row.
        try {
          if ((await lstat(join(cwd, path))).mtimeMs >= sinceMs) found.push({ path, folder: true });
        } catch {
          // gone
        }
        continue;
      }
      try {
        found.push(...(await walk(path, depth + 1, budget)));
      } catch (error) {
        if (!(error instanceof Overflow)) throw error;
        found.push({ path, folder: true });
      }
    }
    return found;
  };

  const records = listing.split("\0");
  const budget = { left: MAX_TOTAL };
  try {
    for (let i = 0; i < records.length; i++) {
      const record = records[i] ?? "";
      if (record.length < 4) continue;
      const status = record.slice(0, 2);
      // A rename or copy is followed by the name it came from, which is not a record of its own.
      if (status[0] === "R" || status[0] === "C") i++;
      if (status !== "??" && status !== "!!") continue;
      const full = record.slice(3);
      if (!full.startsWith(prefix)) continue;
      const path = full.slice(prefix.length);
      left();
      if (path.endsWith("/")) {
        const dir = path.slice(0, -1);
        if (!dir || skipped(dir) || inCollapsed(dir) || rows.size >= MAX_TOTAL) continue;
        try {
          for (const row of await walk(dir, 0, budget)) if (!rows.has(row.path)) rows.set(row.path, row);
        } catch (error) {
          if (!(error instanceof Overflow)) throw error;
          // Only worth a row if something in it is recent: the folder's own time moves when files are added.
          try {
            if ((await lstat(join(cwd, dir))).mtimeMs >= sinceMs) folderRow(dir);
          } catch {
            // gone
          }
        }
      } else {
        await addFile(path);
      }
    }
  } catch (error) {
    // Out of time: what was found is still true.
    if (!(error instanceof OutOfTime)) throw error;
  }
  return [...rows.values()];
}
