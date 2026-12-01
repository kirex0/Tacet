import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * The `.tacet/local` folder `dir` lies in, if any. Local state (database, worktrees, copies) must never be committed,
 * while `.tacet/config.json` may be, so the folder hides itself instead of asking the project to ignore it.
 */
function localRootOf(dir: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    if (basename(at) === "local" && basename(dirname(at)) === ".tacet") return at;
    if (dirname(at) === at) return undefined;
  }
}

/** mkdir -p; and when the folder is inside `.tacet/local`, an all-ignoring .gitignore there unless one exists. */
export function mkdirLocal(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const root = localRootOf(dir);
  if (!root) return;
  const file = join(root, ".gitignore");
  try {
    if (!existsSync(file)) writeFileSync(file, "*\n", { flag: "wx" });
  } catch {
    // Lost a race, or the folder is read-only: an ignore file is a courtesy, not a reason to stop.
  }
}

export async function mkdirLocalAsync(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const root = localRootOf(dir);
  if (!root) return;
  await writeFile(join(root, ".gitignore"), "*\n", { flag: "wx" }).catch(() => {});
}
