/**
 * Loads theme files from the built-in, user and project folders, applies precedence, watches for
 * changes, and keeps the user's appearance choices. Node-only: the pure theme modules know nothing of files.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, watch, writeFileSync, rmSync, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_APPEARANCE, parseAppearance, resolvePalette, type Appearance, type AppearanceState } from "./appearance.js";
import { modesOf } from "./resolve.js";
import { parseTheme, type ThemeFile, type ThemeProblem } from "./schema.js";

export interface ThemeEntry { id: string; name: string; description?: string; source: "builtin" | "user" | "project"; modes: Array<"dark" | "light">; hasScene: boolean; file?: ThemeFile; problems?: ThemeProblem[];
  /** Set with `problems` when the file that failed is not the one in use, so a surface can say "your forest.json could not be loaded; using the built-in". */
  brokenSource?: "builtin" | "user" | "project" }
export interface ThemeStoreOptions { builtinDir?: string; userDir?: string; projectDir?: string; /** Left out: choices are kept in memory only. */ appearanceFile?: string; /** Read appearanceFile once at start and never write it: a throwaway run starts from the saved look. */ readOnly?: boolean; watch?: boolean }

// The same two levels up from src/theme/ under tsx and from dist/theme/ when built.
export const builtinThemesDir = () => fileURLToPath(new URL("../../themes", import.meta.url));
export const userThemesDir = () => join(homedir(), ".tacet", "themes");
export const appearancePath = () => join(homedir(), ".tacet", "appearance.json");

type Source = ThemeEntry["source"];
// Later sources replace earlier ones.
const SOURCES: Source[] = ["builtin", "user", "project"];
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DEBOUNCE_MS = 200;
const POLL_MS = 2000;
const FALLBACK_ID = "tacet";

interface Slot { source: Source; id: string; good?: ThemeFile; problems?: ThemeProblem[] }

export class ThemeStore {
  private readonly dirs: Array<{ source: Source; dir: string }>;
  private readonly appearanceFile: string | undefined;
  private readonly slots = new Map<string, Slot>();
  private readonly listeners = new Set<(state: AppearanceState, note?: string) => void>();
  private readonly watchers: FSWatcher[] = [];
  private timer: NodeJS.Timeout | undefined;
  private poll: NodeJS.Timeout | undefined;
  private appearance: Appearance = { ...DEFAULT_APPEARANCE };
  private entries: ThemeEntry[] = [];
  private readonly readOnly: boolean;
  // Files already broken at start were noted before anyone could listen; the first listener is told.
  private pendingNote: string | undefined;

  constructor(options: ThemeStoreOptions = {}) {
    this.dirs = [
      { source: "builtin", dir: options.builtinDir ?? builtinThemesDir() },
      { source: "user", dir: options.userDir ?? userThemesDir() },
      ...(options.projectDir ? [{ source: "project" as const, dir: options.projectDir }] : []),
    ];
    this.appearanceFile = options.appearanceFile;
    this.readOnly = options.readOnly === true;
    const noted = this.scan();
    if (noted.length > 0) this.pendingNote = noted.join("; ");
    this.readAppearance();
    if (options.watch) this.startWatching();
  }

  list(): ThemeEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  state(): AppearanceState {
    const wanted = this.entries.find((e) => e.id === this.appearance.theme && e.file);
    const chosen = wanted ?? this.entries.find((e) => e.id === FALLBACK_ID && e.file);
    if (!chosen?.file) throw new Error(`the built-in "${FALLBACK_ID}" theme could not be loaded`);
    // A palette that points at nothing that loaded is not used, and what was saved is left as it is, so it returns with the file.
    return { appearance: { ...this.appearance }, theme: { id: chosen.id, file: chosen.file }, palette: resolvePalette(this.appearance, this.entries) };
  }

  setAppearance(change: Partial<Appearance>): AppearanceState {
    const next: Appearance = { ...this.appearance, ...change };
    // A theme that cannot be loaded is not chosen; the other fields still apply.
    if (change.theme !== undefined && !this.entries.some((e) => e.id === change.theme && e.file)) next.theme = this.appearance.theme;
    // Likewise a palette that does not exist. A theme that is merely broken right now is left chosen, so it returns with its file.
    if (change.palette !== undefined && next.palette !== "theme" && !resolvePalette(next, this.entries)) next.palette = this.appearance.palette;
    // Deleting the custom palette in use puts the theme's own colours back.
    if (next.palette.startsWith("custom:") && !resolvePalette(next, this.entries)) next.palette = "theme";
    this.writeAppearance(next);
    this.appearance = next;
    const state = this.state();
    this.notify(state);
    return state;
  }

  onChange(listener: (state: AppearanceState, note?: string) => void): () => void {
    this.listeners.add(listener);
    if (this.pendingNote !== undefined) {
      const note = this.pendingNote;
      this.pendingNote = undefined;
      try {
        listener(this.state(), note);
      } catch {
        // As in notify: a bad listener is its own problem.
      }
    }
    return () => void this.listeners.delete(listener);
  }

  reload(): void {
    const before = this.signature();
    const noted = this.scan();
    // A read-only store keeps the choices made during the run; the file was read once at start.
    if (!this.readOnly) this.readAppearance();
    const note = noted.length > 0 ? noted.join("; ") : undefined;
    if (note !== undefined || this.signature() !== before) this.notify(this.state(), note);
  }

  close(): void {
    clearTimeout(this.timer);
    clearInterval(this.poll);
    this.poll = undefined;
    for (const w of this.watchers.splice(0)) w.close();
    this.listeners.clear();
  }

  private signature(): string {
    const s = this.state();
    // The list is part of it: a theme file arriving, leaving or breaking changes what a surface can offer.
    const list = this.entries.map((e) => [e.id, e.source, e.name, e.description, e.modes, e.hasScene, e.problems, e.brokenSource]);
    return JSON.stringify([s.appearance, s.theme, list]);
  }

  private notify(state: AppearanceState, note?: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(state, note);
      } catch {
        // One bad listener must not starve the others.
      }
    }
  }

  /** Re-reads every folder. Returns a note for each file whose problems are new since the last scan. */
  private scan(): string[] {
    const notes: string[] = [];
    const seen = new Set<string>();
    for (const { source, dir } of this.dirs) {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith(".json")) continue;
        const id = name.slice(0, -".json".length);
        if (!ID.test(id)) continue;
        const key = `${source}:${id}`;
        let text: string;
        try {
          text = readFileSync(join(dir, name), "utf8");
        } catch {
          // Likely caught mid-save; whatever was served before stays.
          if (this.slots.has(key)) seen.add(key);
          continue;
        }
        seen.add(key);
        const slot = this.slots.get(key) ?? { source, id };
        let theme: ThemeFile | undefined;
        let errors: ThemeProblem[];
        try {
          ({ theme, errors } = parseTheme(id, text));
        } catch (e) {
          // parseTheme is written not to throw; if it ever does, that one file is refused and the rest still load.
          errors = [{ path: "file", message: `could not be checked: ${e instanceof Error ? e.message : String(e)}` }];
        }
        const earlier = JSON.stringify(slot.problems ?? null);
        if (theme) {
          slot.good = theme;
          delete slot.problems;
        } else {
          slot.problems = errors;
        }
        this.slots.set(key, slot);
        if (slot.problems && JSON.stringify(slot.problems) !== earlier) {
          const first = slot.problems[0];
          const more = slot.problems.length > 1 ? ` (and ${slot.problems.length - 1} more)` : "";
          notes.push(`${name}: ${first ? `${first.path}: ${first.message}` : "could not be loaded"}${more}`);
        }
      }
    }
    for (const key of [...this.slots.keys()]) if (!seen.has(key)) this.slots.delete(key);
    this.entries = this.resolve();
    return notes;
  }

  private resolve(): ThemeEntry[] {
    const byId = new Map<string, Slot[]>();
    for (const slot of this.slots.values()) byId.set(slot.id, [...(byId.get(slot.id) ?? []), slot]);
    const out: ThemeEntry[] = [];
    for (const [id, slots] of byId) {
      // Highest precedence first; a file that never loaded does not hide a working one below it.
      slots.sort((a, b) => SOURCES.indexOf(b.source) - SOURCES.indexOf(a.source));
      const slot = slots.find((s) => s.good) ?? slots[0]!;
      const entry: ThemeEntry = { id, name: slot.good?.name ?? id, source: slot.source, modes: slot.good ? modesOf(slot.good) : [], hasScene: slot.good?.scene !== undefined };
      if (slot.good?.description !== undefined) entry.description = slot.good.description;
      if (slot.good) entry.file = slot.good;
      // The file a person most recently meant to use, even when a lower one is what actually loads.
      const broken = slots.slice(0, slots.indexOf(slot) + 1).find((s) => s.problems);
      if (broken?.problems) {
        entry.problems = broken.problems;
        entry.brokenSource = broken.source;
      }
      out.push(entry);
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  // Unreadable or garbled settings change nothing and are never rewritten; the next save replaces them.
  private readAppearance(): void {
    if (!this.appearanceFile) return;
    let text: string;
    try {
      text = readFileSync(this.appearanceFile, "utf8");
    } catch {
      return;
    }
    try {
      this.appearance = parseAppearance(JSON.parse(text));
    } catch {
      /* keep what we have */
    }
  }

  // Written beside the target and renamed, so a crash never leaves half a file.
  private writeAppearance(value: Appearance): void {
    if (!this.appearanceFile || this.readOnly) return;
    const tmp = `${this.appearanceFile}.${process.pid}.tmp`;
    mkdirSync(dirname(this.appearanceFile), { recursive: true });
    try {
      writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
      renameSync(tmp, this.appearanceFile);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  }

  private startWatching(): void {
    const missing = new Set(this.dirs.map((d) => d.dir));
    if (this.appearanceFile && !this.readOnly) missing.add(dirname(this.appearanceFile));
    const attach = (): boolean => {
      for (const dir of [...missing]) {
        try {
          const w = watch(dir, () => this.later());
          w.on("error", () => {});
          this.watchers.push(w);
          missing.delete(dir);
        } catch {
          // Not there yet; the poll below picks it up when it appears.
        }
      }
      return missing.size === 0;
    };
    if (attach()) return;
    // Folders such as ~/.tacet/themes are created while Tacet runs, and a missing folder cannot be watched.
    this.poll = setInterval(() => {
      const before = missing.size;
      if (attach()) {
        clearInterval(this.poll);
        this.poll = undefined;
      }
      // Files may have landed between the folder appearing and the watcher attaching.
      if (missing.size < before) this.later();
    }, POLL_MS);
    this.poll.unref();
  }

  // Runs from timers, where a throw would take the process down.
  private later(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try {
        this.reload();
      } catch {
        // The next change retries.
      }
    }, DEBOUNCE_MS);
    this.timer.unref();
  }
}
