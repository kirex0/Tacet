import { useEffect, useRef, useState } from "react";
import { COMMANDS, parseCommand, workflowOf, type Completion, type CompletionItem } from "../../src/core/commands.ts";
import { api } from "./store.ts";

export interface Workflows {
  workflows: Array<{ name: string; description?: string }>;
  agent: string | null;
}

// Your workflows are asked for once per page load, the first time "/" is typed. The first request can take a few
// seconds because it starts the agent briefly. A failure is forgotten so the next "/" asks again.
let asked: Promise<Workflows> | null = null;
function loadWorkflows(): Promise<Workflows> {
  asked ??= api<Workflows>("GET", "/commands").catch((problem) => {
    asked = null;
    throw problem;
  });
  return asked;
}

/** The workflows once they are read, or undefined when they cannot be: the caller then cannot tell a mistyped command from one of them. */
export const knownWorkflows = (): Promise<Workflows["workflows"] | undefined> =>
  loadWorkflows().then(
    (loaded) => loaded.workflows,
    () => undefined,
  );

/** Empty until they arrive; Tacet's own commands are listed without them in the meantime. */
export function useWorkflows(wanted: boolean): Workflows {
  const [read, setRead] = useState<Workflows>({ workflows: [], agent: null });
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    loadWorkflows().then(
      (loaded) => current && setRead(loaded),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [wanted]);
  return read;
}

/** The text the box holds once an item is accepted. */
export const accepted = (input: string, completion: Completion, item: CompletionItem) => input.slice(0, completion.from) + item.insert;

/**
 * Enter accepts the highlighted item only when something of it has been typed and the text is not already what
 * accepting would give (not counting one trailing space). Otherwise Enter sends.
 */
export function enterAccepts(input: string, completion: Completion, item: CompletionItem): boolean {
  if (input.length <= completion.from) return false;
  const bare = (text: string) => text.replace(/ $/, "");
  return bare(accepted(input, completion, item)) !== bare(input);
}

/** One quiet line for a command that is recognised but has nothing to pick: its usage and what it does. */
export function usageLine(input: string, workflows: Workflows["workflows"]): string | undefined {
  const command = parseCommand(input, "gui");
  if (command) return `${command.command.usage} · ${command.command.description}`;
  const flow = workflowOf(input, workflows);
  if (!flow) return undefined;
  const found = workflows.find((w) => w.name.replace(/^\/+/, "") === flow.name);
  return `/${flow.name} · ${found?.description ?? "one of your workflows"}`;
}

/** The commands in this surface, for /help. */
export const helpRows = () => COMMANDS.filter((c) => c.surfaces.includes("gui")).map((c) => ({ usage: c.usage, description: c.description }));

export const OPTION_ID = (index: number) => `cmd-option-${index}`;
export const LIST_ID = "cmd-list";

/** The popover above the message box. The textarea keeps focus; mousedown is cancelled so a click does not take it away. */
export function Suggestions({ items, highlighted, agent, onPick }: { items: CompletionItem[]; highlighted: number; agent: string | null; onPick: (item: CompletionItem) => void }) {
  const list = useRef<HTMLDivElement>(null);
  // Braces matter: scrollIntoView may return a promise, and React would treat a returned value as a cleanup function.
  useEffect(() => {
    list.current?.querySelector(`#${OPTION_ID(highlighted)}`)?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  const headings = new Set(items.map((item) => item.group)).size > 1;
  return (
    <div className="suggest card" ref={list} id={LIST_ID} role="listbox" aria-label="Commands">
      {items.map((item, index) => (
        <div key={index} className="suggest-entry">
          {headings && item.group !== items[index - 1]?.group && <div className="label suggest-group">{item.group === "Workflows" && agent ? `Workflows · ${agent}` : item.group}</div>}
          <div
            id={OPTION_ID(index)}
            role="option"
            aria-selected={index === highlighted}
            className="suggest-row"
            onMouseDown={(event) => {
              event.preventDefault();
              onPick(item);
            }}
          >
            <span className="suggest-name">{item.label}</span>
            {item.detail && <span className="suggest-detail">{item.detail}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}
