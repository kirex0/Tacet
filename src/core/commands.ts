/**
 * The commands a human can type in the message box, and what to offer while they type.
 * Pure on purpose (no Node, DOM or I/O): the terminal UI and the web GUI both import it,
 * so both list, complete and dispatch commands identically.
 */

export interface CommandSpec {
  /** Without the slash, lowercase. */
  name: string;
  /** One line, plain words. Shown to the human. */
  description: string;
  /** The longest form, for example "/model conductor <name>". */
  usage: string;
  surfaces: Array<"tui" | "gui">;
  aliases?: string[];
}

export type Surface = "tui" | "gui";

const both: Surface[] = ["tui", "gui"];

/** In the order they are listed. */
export const COMMANDS: CommandSpec[] = [
  { name: "help", description: "List the commands you can type here", usage: "/help", surfaces: both },
  { name: "clear", description: "Start a new conversation with the conductor", usage: "/clear", surfaces: both },
  { name: "model", description: "Show the conductor's model, or change it", usage: "/model conductor <name>", surfaces: both, aliases: ["models"] },
  { name: "schedules", description: "Show your schedules, or run, pause or resume one", usage: "/schedules [run|pause|resume] <name>", surfaces: both, aliases: ["schedule"] },
  { name: "theme", description: "Show the themes, or switch to one", usage: "/theme [name | mode auto|dark|light | colors theme|<id>]", surfaces: both },
  { name: "motion", description: "Set how much moves: off, calm or full", usage: "/motion off|calm|full", surfaces: both },
  { name: "scene", description: "Set the scene strip: off, small or tall", usage: "/scene off|small|tall", surfaces: both },
  { name: "stop", description: "Stop a worker; add now to skip its summary", usage: "/stop <worker> [now]", surfaces: both },
  { name: "a", description: "Answer the open card in your own words", usage: "/a <text>", surfaces: both, aliases: ["answer"] },
  { name: "ui", description: "Open the web GUI", usage: "/ui", surfaces: ["tui"] },
  { name: "files", description: "List the files workers have produced", usage: "/files [worker]", surfaces: ["tui"] },
  { name: "copy", description: "Copy the last conductor reply (or reply N) to the clipboard", usage: "/copy [n]", surfaces: ["tui"] },
  { name: "workers", description: "Toggle the workers strip: compact, all or hide", usage: "/workers [compact|all|hide]", surfaces: ["tui"] },
  { name: "dashboard", description: "Open the dashboard", usage: "/dashboard", surfaces: ["gui"], aliases: ["board"] },
  { name: "rules", description: "Open your rules", usage: "/rules", surfaces: ["gui"] },
  { name: "settings", description: "Open the settings", usage: "/settings", surfaces: ["gui"] },
];

export interface CompletionContext {
  surface: Surface;
  /** Names with or without the slash; both are accepted. */
  workflows: Array<{ name: string; description?: string }>;
  /** For the heading: "Workflows · claude-code". */
  workflowAgent?: string;
  /** The conductor agent's model catalogue. */
  models: string[];
  /** What the agent calls each model, by id: "opus" is "Opus 5.5". Shown beside the id and matched when typing. */
  modelNames?: Record<string, string>;
  schedules: Array<{ name: string; paused: boolean }>;
  /** The themes that can be switched to; without them only "mode" is offered. */
  themes?: Array<{ id: string; name: string }>;
  /** Open workers only. */
  workers: Array<{ id: string; taskId: string; state: string }>;
  /** An open card that accepts typed text. Not used by complete() yet; here so the UIs pass one context. */
  hasTextCard: boolean;
}

export interface CompletionItem {
  label: string;
  insert: string;
  detail?: string;
  group: "Commands" | "Workflows" | "Values";
}

export interface Completion {
  /** Characters [from, input.length) are replaced by an item's `insert`. */
  from: number;
  items: CompletionItem[];
}

export const MAX_COMPLETIONS = 50;

const slashless = (name: string) => name.replace(/^\/+/, "");
const byName = (name: string) => COMMANDS.find((c) => c.name === name || c.aliases?.includes(name));
/** A workflow with the same name as any Tacet command is the command, on every surface. */
const isTacetName = (name: string) => byName(name.toLowerCase()) !== undefined;
/** Commands that never take an argument insert without a trailing space. */
const takesArgument = (command: CommandSpec) => command.usage !== `/${command.name}`;

/** Items whose key starts with the query, then those that merely contain it; each part keeps its own order. */
function narrow<T>(items: T[], query: string, keys: (item: T) => string[]): T[] {
  const q = query.toLowerCase();
  if (!q) return items;
  const prefix: T[] = [];
  const inside: T[] = [];
  for (const item of items) {
    const lower = keys(item).map((k) => k.toLowerCase());
    if (lower.some((k) => k.startsWith(q))) prefix.push(item);
    else if (lower.some((k) => k.includes(q))) inside.push(item);
  }
  return [...prefix, ...inside];
}

/**
 * Resolves what the human typed to a Tacet command on this surface, through aliases and plural forms.
 * It looks only at the first word; the caller decides what to do about the arguments (the terminal, for
 * example, runs "/clear" only when nothing follows it).
 */
export function parseCommand(input: string, surface: Surface): { command: CommandSpec; args: string } | undefined {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  if (!match) return undefined;
  const found = byName(match[1]!.toLowerCase());
  if (!found || !found.surfaces.includes(surface)) return undefined;
  return { command: found, args: (match[2] ?? "").trim() };
}

/**
 * When the message starts with one of the human's own workflows (and that is not a Tacet command),
 * returns its name as the agent spelled it, without the slash, and the rest of the message.
 */
export function workflowOf(input: string, workflows: Array<{ name: string }>): { name: string; rest: string } | undefined {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  if (!match) return undefined;
  const typed = match[1]!.toLowerCase();
  if (isTacetName(typed)) return undefined;
  const found = workflows.find((w) => slashless(w.name).toLowerCase() === typed);
  return found ? { name: slashless(found.name), rest: (match[2] ?? "").trim() } : undefined;
}

/**
 * What to offer for the text in the message box, or undefined when it is not a command being typed.
 * An empty `items` means "a command is being typed but there is nothing to pick from"; the UI can show the usage line.
 * An unknown word followed by a space (not a Tacet command, not a workflow) also returns undefined.
 */
export function complete(input: string, context: CompletionContext): Completion | undefined {
  if (!input.startsWith("/") || /[\r\n]/.test(input)) return undefined;

  const spaced = /^\/(\S*)(\s+)/.exec(input);
  if (!spaced) return { from: 0, items: atCommand(input.slice(1), context).slice(0, MAX_COMPLETIONS) };

  const word = spaced[1]!.toLowerCase();
  const argStart = spaced[0].length;
  const args = input.slice(argStart);
  const command = byName(word);
  if (!command || !command.surfaces.includes(context.surface)) {
    const isWorkflow = !command && workflowOf(`/${word}`, context.workflows);
    return isWorkflow ? { from: argStart, items: [] } : undefined;
  }

  switch (command.name) {
    case "model": {
      const [first, ...rest] = args.split(/\s+/);
      const afterConductor = /^conductor\s+/i.exec(args);
      if (!afterConductor) {
        // Still on the first word, or something other than "conductor" that has no values.
        if (rest.length) return { from: argStart, items: [] };
        return { from: argStart, items: narrow([item("conductor", "conductor ", "Values", "change the conductor's model")], first ?? "", (i) => [i.label]) };
      }
      const values: CompletionItem[] = [item("default", "default", "Values", "use the agent's own model"), // Some agents list an entry called "default" themselves; ours already stands for it.
        ...context.models.filter((m) => m.trim().toLowerCase() !== "default").map((m) => item(m, m, "Values", context.modelNames?.[m])),
      ];
      // Typing "5.5" or "fable 5" finds a model by the agent's name for it as well as by its id.
      return { from: argStart + afterConductor[0].length, items: narrow(values, args.slice(afterConductor[0].length), (i) => [i.label, i.detail ?? ""]).slice(0, MAX_COMPLETIONS) };
    }
    case "schedules": {
      const action = /^(run|pause|resume)\s+/i.exec(args);
      if (action) {
        const verb = action[1]!.toLowerCase();
        const names = context.schedules.filter((s) => (verb === "pause" ? !s.paused : verb === "resume" ? s.paused : true));
        const items = names.map((s) => item(s.name, s.name, "Values", s.paused ? "paused" : undefined));
        return { from: argStart + action[0].length, items: narrow(items, args.slice(action[0].length), (i) => [i.label]).slice(0, MAX_COMPLETIONS) };
      }
      const verbs = [
        item("run", "run ", "Values", "run one now"),
        item("pause", "pause ", "Values", "stop one running on its own"),
        item("resume", "resume ", "Values", "start a paused one again"),
      ];
      const items = [...verbs, ...context.schedules.map((s) => item(s.name, s.name, "Values", s.paused ? "paused" : undefined))];
      return { from: argStart, items: narrow(items, args, (i) => [i.label]).slice(0, MAX_COMPLETIONS) };
    }
    case "theme": {
      const afterMode = /^mode\s+/i.exec(args);
      if (afterMode) {
        const modes = ["auto", "dark", "light"].map((m) => item(m, m, "Values"));
        return { from: argStart + afterMode[0].length, items: narrow(modes, args.slice(afterMode[0].length), (i) => [i.label]) };
      }
      const afterColors = /^colors\s+/i.exec(args);
      if (afterColors) {
        const own = [item("theme", "theme", "Values", "the chosen theme's own colours"), ...(context.themes ?? []).map((t) => item(t.id, t.id, "Values", `${t.name} colours`, [t.name]))];
        return { from: argStart + afterColors[0].length, items: narrow(own, args.slice(afterColors[0].length), (i) => [i.label, ...(i.keys ?? [])]).slice(0, MAX_COMPLETIONS).map(stripKeys) };
      }
      const items = [...(context.themes ?? []).map((t) => item(t.id, t.id, "Values", t.name, [t.name])), item("mode", "mode ", "Values", "auto, dark or light"), item("colors", "colors ", "Values", "pick colours apart from the theme")];
      return { from: argStart, items: narrow(items, args, (i) => [i.label, ...(i.keys ?? [])]).slice(0, MAX_COMPLETIONS).map(stripKeys) };
    }
    case "motion":
      return { from: argStart, items: narrow(["off", "calm", "full"].map((v) => item(v, v, "Values")), args, (i) => [i.label]) };
    case "scene":
      return { from: argStart, items: narrow(["off", "small", "tall"].map((v) => item(v, v, "Values")), args, (i) => [i.label]) };
    case "stop": {
      const chosen = /^(\S+)\s+/.exec(args);
      if (chosen) {
        // Only an open worker's id gets the "now" option; anything else after a word has nothing to offer.
        const known = context.workers.some((w) => w.id.toLowerCase() === chosen[1]!.toLowerCase());
        const items = known ? [item("now", "now", "Values", "skip the summary")] : [];
        return { from: argStart + chosen[0].length, items: narrow(items, args.slice(chosen[0].length), (i) => [i.label]) };
      }
      // No trailing space on the id: "/stop w-1" is already a whole command, and Enter should send it.
      const items = context.workers.map((w) => item(w.id, w.id, "Values", `${w.taskId} · ${w.state}`, [w.taskId]));
      return { from: argStart, items: narrow(items, args, (i) => [i.label, ...(i.keys ?? [])]).slice(0, MAX_COMPLETIONS).map(stripKeys) };
    }
    default:
      return { from: argStart, items: [] };
  }
}

type Keyed = CompletionItem & { keys?: string[] };
function item(label: string, insert: string, group: CompletionItem["group"], detail?: string, keys?: string[]): Keyed {
  return { label, insert, group, ...(detail ? { detail } : {}), ...(keys ? { keys } : {}) };
}
function stripKeys({ keys: _keys, ...rest }: Keyed): CompletionItem {
  return rest;
}

function atCommand(typed: string, context: CompletionContext): CompletionItem[] {
  const own = COMMANDS.filter((c) => c.surfaces.includes(context.surface));
  const commands = narrow(own, typed, (c) => [c.name]).map<CompletionItem>((c) => ({
    label: `/${c.name}`,
    insert: takesArgument(c) ? `/${c.name} ` : `/${c.name}`,
    detail: c.description,
    group: "Commands",
  }));

  const seen = new Set<string>();
  const flows = context.workflows
    .map((w) => ({ name: slashless(w.name), description: w.description }))
    .filter((w) => {
      const key = w.name.toLowerCase();
      if (!w.name || /\s/.test(w.name) || isTacetName(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const workflows = narrow(flows, typed, (w) => [w.name]).map<CompletionItem>((w) => ({
    label: `/${w.name}`,
    insert: `/${w.name} `,
    ...(w.description ? { detail: w.description } : {}),
    group: "Workflows",
  }));
  return [...commands, ...workflows];
}
