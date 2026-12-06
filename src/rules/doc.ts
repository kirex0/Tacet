import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Rule, WorkerInfo } from "../core/types.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileAtBase, workerBase } from "../git/changes.js";

const run = promisify(execFile);

/** Most characters of a rule's file given to a worker. */
export const DOC_LIMIT = 20_000;

/** A relative path with forward slashes, no "..", not absolute, not empty. Throws naming what is wrong. */
export function parseDoc(doc: string): string {
  const path = doc.trim().replace(/\\/g, "/");
  if (path === "") throw new Error("doc must not be empty");
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) throw new Error("doc must be a path inside the project, not an absolute one");
  if (path.split("/").includes("..")) throw new Error('doc must stay inside the project; it may not contain ".."');
  return path;
}

export interface DocText {
  content: string;
  truncated: boolean;
  from: "base" | "project";
}

const cut = (content: string, from: DocText["from"]): DocText =>
  content.length > DOC_LIMIT ? { content: content.slice(0, DOC_LIMIT), truncated: true, from } : { content, truncated: false, from };

async function isRegularAtBase(projectRoot: string, worker: Parameters<typeof workerBase>[1], path: string): Promise<boolean> {
  try {
    const base = await workerBase(projectRoot, worker);
    const { stdout } = await run("git", ["ls-tree", base, "--", path], { cwd: projectRoot });
    const [mode, type] = stdout.split("\t")[0]!.split(" ");
    return type === "blob" && (mode === "100644" || mode === "100755");
  } catch {
    return false;
  }
}

/**
 * The file as it was at the commit the worker's branch started from, else the project folder's copy.
 * Undefined when neither has it as a regular file inside the project.
 */
export async function readRuleDoc(
  projectRoot: string,
  worker: Pick<WorkerInfo, "cwd" | "branch" | "baseCommit" | "isolated" | "taskId"> | undefined,
  doc: string,
): Promise<DocText | undefined> {
  let path: string;
  try {
    path = parseDoc(doc);
  } catch {
    return undefined;
  }
  if (worker?.baseCommit && worker.branch) {
    const at = { cwd: worker.cwd, branch: worker.branch, taskId: worker.taskId, baseCommit: worker.baseCommit };
    // Only a regular file counts: git shows a folder as a listing and a symlink as its target's name.
    if (await isRegularAtBase(projectRoot, at, path)) {
      const atBase = await fileAtBase(projectRoot, at, path);
      if (atBase !== undefined) return cut(atBase, "base");
    }
  }
  try {
    const real = await realpath(join(projectRoot, path));
    const inside = relative(await realpath(projectRoot), real);
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return undefined;
    if (!(await stat(real)).isFile()) return undefined;
    return cut(await readFile(real, "utf8"), "project");
  } catch {
    return undefined;
  }
}

/** The title, else the id. */
export function ruleName(rule: Pick<Rule, "id" | "title">): string {
  return rule.title ?? rule.id;
}

/** By id first, then by title without regard to case. Throws when nothing matches, or when a title matches more than one, listing their ids. */
export function findRule(rules: Rule[], name: string): Rule {
  const wanted = name.trim();
  const byId = rules.find((r) => r.id === wanted);
  if (byId) return byId;
  const same = rules.filter((r) => r.title !== undefined && r.title.trim().toLowerCase() === wanted.toLowerCase());
  if (same.length === 1) return same[0]!;
  if (same.length > 1) throw new Error(`more than one rule is titled "${wanted}"; ask for one by its id: ${same.map((r) => r.id).join(", ")}`);
  throw new Error(`no rule has the id or title "${wanted}"`);
}
