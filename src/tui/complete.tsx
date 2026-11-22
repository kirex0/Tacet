import { Box, Text } from "ink";
import { useContext } from "react";
import { COMMANDS, parseCommand, workflowOf, type Completion, type CompletionItem } from "../core/commands.js";
import { paint, ThemeContext } from "./theme.js";

/** Most items on screen at once; headings and the usage line come on top of this. */
export const VISIBLE = 8;

/** Which item is highlighted, and the first one in view. Belongs to one input text; another text starts again. */
export interface Pick {
  forInput: string;
  hi: number;
  top: number;
}

export const fresh = (input: string): Pick => ({ forInput: input, hi: 0, top: 0 });

/** Moves the highlight, wrapping round, and scrolls the window so it stays in view. */
export function move(pick: Pick, count: number, delta: number): Pick {
  if (count === 0) return pick;
  const hi = (pick.hi + delta + count) % count;
  const top = hi < pick.top ? hi : hi >= pick.top + VISIBLE ? hi - VISIBLE + 1 : pick.top;
  return { ...pick, hi, top: Math.min(top, Math.max(0, count - VISIBLE)) };
}

/** What the input becomes when the item is accepted. */
export const accepted = (input: string, completion: Completion, item: CompletionItem) => input.slice(0, completion.from) + item.insert;

/**
 * Enter accepts the highlighted item only when something of it has been typed and the text is not already what accepting
 * would give (not counting one trailing space). Otherwise Enter sends: "/stop w-1 " stops w-1, it does not pick "now".
 */
export function enterAccepts(input: string, completion: Completion, item: CompletionItem): boolean {
  if (input.length <= completion.from) return false;
  const bare = (text: string) => text.replace(/ $/, "");
  return bare(accepted(input, completion, item)) !== bare(input);
}

export interface PopupLine {
  kind: "heading" | "row" | "usage";
  text: string;
  detail?: string;
  selected?: boolean;
}

const cut = (text: string, width: number) => (text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text);

/**
 * The lines to draw above the input: the window of items with headings, or a single usage line when a command
 * is recognised but has nothing to pick. Every line fits `width`, so none wraps.
 */
export function popupLines(input: string, completion: Completion | undefined, pick: Pick, agent: string | undefined, workflows: Array<{ name: string; description?: string }>, width: number): PopupLine[] {
  if (!completion) return [];
  if (completion.items.length === 0) {
    const command = parseCommand(input, "tui");
    if (command) return [{ kind: "usage", text: cut(`${command.command.usage} · ${command.command.description}`, width) }];
    const flow = workflowOf(input, workflows);
    const found = flow && workflows.find((w) => w.name.replace(/^\/+/, "") === flow.name);
    return flow ? [{ kind: "usage", text: cut(`/${flow.name}${found?.description ? ` · ${found.description}` : " · one of your workflows"}`, width) }] : [];
  }
  const { items } = completion;
  const headings = new Set(items.map((item) => item.group)).size > 1;
  const view = items.slice(pick.top, pick.top + VISIBLE);
  const pad = Math.min(24, Math.max(...view.map((item) => item.label.length)));
  const lines: PopupLine[] = [];
  view.forEach((item, offset) => {
    if (headings && item.group !== view[offset - 1]?.group) {
      lines.push({ kind: "heading", text: cut(item.group === "Workflows" && agent ? `Workflows · ${agent}` : item.group, width) });
    }
    const label = item.label.padEnd(pad);
    const shown = cut(item.detail ? `${label}  ${item.detail}` : item.label, width);
    lines.push({ kind: "row", text: shown.slice(0, label.length), detail: shown.slice(label.length), selected: pick.top + offset === pick.hi });
  });
  return lines;
}

export function Popup({ lines, background }: { lines: PopupLine[]; background?: string }) {
  const theme = useContext(ThemeContext);
  if (lines.length === 0) return null;
  const faint = paint(theme, "textFaint");
  return (
    <Box flexDirection="column" paddingX={1} backgroundColor={background}>
      {lines.map((line, index) =>
        line.kind === "heading" ? (
          <Text key={index} bold {...paint(theme, "textMuted")} wrap="truncate">
            {line.text}
          </Text>
        ) : line.kind === "usage" ? (
          <Text key={index} {...faint} wrap="truncate">
            {line.text}
          </Text>
        ) : (
          <Text key={index} inverse={line.selected} wrap="truncate">
            {line.text}
            <Text {...(line.selected ? {} : faint)}>{line.detail}</Text>
          </Text>
        ),
      )}
    </Box>
  );
}

/** One line per terminal command: its usage, then what it does. */
export const helpText = () => {
  const own = COMMANDS.filter((c) => c.surfaces.includes("tui"));
  const pad = Math.max(...own.map((c) => c.usage.length));
  return own.map((c) => `${c.usage.padEnd(pad)}  ${c.description}`).join("\n");
};
