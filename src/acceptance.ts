/**
 * What a conductor can say "done" means for one worker. Declarative only: Tacet runs commands that come
 * from the project's config and from nowhere else (see `runCheck`), so a condition can look at paths and
 * nothing more.
 */
import { statSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { AcceptCondition, AcceptResult } from "./core/types.js";

export type { AcceptCondition, AcceptResult };

const MAX_CONDITIONS = 10;
const MAX_GLOBS = 20;
const SHOWN = 3;

const slashes = (path: string) => path.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** `**` is any run of characters, `*` any run without "/", `?` one character that is not "/"; the rest is literal. */
function globRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      // "**/" also matches no folder at all, so "src/**/x.ts" covers "src/x.ts" as people expect.
      const whole = glob[i + 2] === "/" && (i === 0 || glob[i - 1] === "/");
      source += whole ? "(?:.*/)?" : ".*";
      i += whole ? 2 : 1;
    } else if (c === "*") source += "[^/]*";
    else if (c === "?") source += "[^/]";
    else source += c.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "s");
}

/** True when the whole path matches the glob. Both may use either slash; the comparison is case-sensitive. */
export function globMatches(glob: string, path: string): boolean {
  return globRegExp(slashes(glob)).test(slashes(path));
}

function relativePath(value: unknown, where: string): string {
  if (!nonEmpty(value)) throw new Error(`${where} must be a non-empty string`);
  const path = slashes(value.trim());
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) throw new Error(`${where} must be a relative path inside the working directory, not "${value}"`);
  if (path.split("/").includes("..")) throw new Error(`${where} must not leave the working directory ("..") in "${value}"`);
  return path;
}

/** Reads `accept` as the conductor passes it. Throws a message that names the field and the rule it broke. */
export function parseAccept(value: unknown): AcceptCondition[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error('"accept" must be an array of conditions, such as [{ "file": "docs/plan.md" }]');
  if (value.length < 1 || value.length > MAX_CONDITIONS) throw new Error(`"accept" must hold 1 to ${MAX_CONDITIONS} conditions (got ${value.length})`);
  return value.map((item, i): AcceptCondition => {
    const at = `accept[${i}]`;
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error(`${at} must be an object with one of "file", "changed" or "only"`);
    const keys = Object.keys(item);
    const kind = keys[0];
    if (keys.length !== 1 || (kind !== "file" && kind !== "changed" && kind !== "only")) {
      throw new Error(`${at} must have exactly one of "file", "changed" or "only" (got ${keys.length ? keys.map((k) => `"${k}"`).join(", ") : "none"})`);
    }
    const field = (item as Record<string, unknown>)[kind];
    if (kind === "file") return { file: relativePath(field, `${at}.file`) };
    if (kind === "changed") {
      if (!nonEmpty(field)) throw new Error(`${at}.changed must be a non-empty string, a glob such as "src/**"`);
      return { changed: slashes(field.trim()) };
    }
    if (!Array.isArray(field) || field.length < 1 || field.length > MAX_GLOBS || !field.every(nonEmpty)) {
      throw new Error(`${at}.only must be a list of 1 to ${MAX_GLOBS} non-empty globs, such as ["src/**"]`);
    }
    return { only: field.map((g: string) => slashes(g.trim())) };
  });
}

/** The plain-words name of a condition, as shown in results and in what a worker is told. */
export function describeCondition(c: AcceptCondition): string {
  return "file" in c ? `file ${c.file} exists` : "changed" in c ? `changed a file matching ${c.changed}` : `changed only files matching ${c.only.join(", ")}`;
}

const list = (files: string[]) => `${files.slice(0, SHOWN).join(", ")}${files.length > SHOWN ? `, and ${files.length - SHOWN} more` : ""}`;

/**
 * Checks each condition. `changedFiles` is what the worker changed, or undefined when it has no worktree
 * of its own: `changed` and `only` then fail, since passing them would be a guess.
 */
export function evaluateAccept(conditions: AcceptCondition[], context: { cwd: string; changedFiles: string[] | undefined; whyBlind?: string }): AcceptResult[] {
  const changed = context.changedFiles?.map(slashes);
  const blind = context.whyBlind ?? "it has no worktree of its own, so its changes cannot be told apart";
  return conditions.map((c): AcceptResult => {
    const condition = describeCondition(c);
    const result = (passed: boolean, detail?: string): AcceptResult => ({ condition, passed, ...(detail ? { detail } : {}) });
    if ("file" in c) {
      const full = resolve(context.cwd, c.file);
      // Parsing refuses "..", but a stored condition is checked again here: nothing outside the directory is looked at.
      if (full !== resolve(context.cwd) && !full.startsWith(resolve(context.cwd) + sep)) return result(false, "the path is outside the working directory");
      try {
        return statSync(full).isFile() ? result(true) : result(false, "it exists but is not a file");
      } catch {
        return result(false, "no such file in the worker's working directory");
      }
    }
    if (!changed) return result(false, blind);
    if ("changed" in c) {
      if (changed.length === 0) return result(false, "the worker changed no files");
      return changed.some((f) => globMatches(c.changed, f)) ? result(true) : result(false, `none of its ${changed.length} changed file(s) match`);
    }
    const outside = changed.filter((f) => !c.only.some((g) => globMatches(g, f)));
    return outside.length === 0 ? result(true) : result(false, `changed outside those folders: ${list(outside)}`);
  });
}
