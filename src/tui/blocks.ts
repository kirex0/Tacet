import type { ChatBlock, WorkerInfo } from "../core/types.js";
import { workerName } from "./worker-name.js";

export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (line && line.length + 1 + word.length > width) {
        lines.push(line);
        line = "";
      }
      line = line ? `${line} ${word}` : word;
      while (line.length > width) {
        lines.push(line.slice(0, width));
        line = line.slice(width);
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Wraps text behind a prefix; lines after the first are indented to line up under the text. */
function hang(prefix: string, text: string, width: number): string[] {
  const room = Math.max(8, width - prefix.length);
  return wrap(text, room).map((line, index) => (index === 0 ? prefix : " ".repeat(prefix.length)) + line);
}

const cut = (text: string, width: number) => (text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text);

/** Column widths: the widest cell of each, narrowed from the widest column down until the table fits. */
function tableWidths(rows: string[][], room: number): number[] {
  const widths = (rows[0] ?? []).map((_, column) => Math.max(1, ...rows.map((row) => (row[column] ?? "").length)));
  const total = () => widths.reduce((sum, width) => sum + width, 0);
  while (total() > room) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest]! <= 1) break;
    widths[widest]! -= 1;
  }
  return widths;
}

export type PlanGlyphs = Record<"planDone" | "planDoing" | "planTodo", string>;
const PLAIN_PLAN: PlanGlyphs = { planDone: "[x]", planDoing: "[~]", planTodo: "[ ]" };

/** A block as plain lines for the chat pane, none longer than `width`. Worker rows come from current worker state. Plan items use the theme's glyphs when given. */
export function blockLines(block: ChatBlock, workers: Iterable<WorkerInfo>, width: number, glyphs: PlanGlyphs = PLAIN_PLAN): string[] {
  switch (block.type) {
    case "workers": {
      const all = [...workers];
      const rows = all.filter((worker) => worker.taskId === block.task);
      if (rows.length === 0) return [...wrap(block.title, width), "  no workers on this task"];
      return [
        ...wrap(block.title, width),
        ...rows.flatMap((worker) => {
          const name = workerName(worker, all);
          return hang(`  ${(worker.waitingOn ? "waiting" : worker.state).padEnd(8)}  `, `${name.label ? `${name.label} · ` : ""}${worker.agent} ${worker.id}`, width);
        }),
      ];
    }
    case "changes": {
      const lines = wrap(`${block.title} (${block.branch})`, width);
      if (block.files.length === 0) lines.push("  no files changed");
      for (const file of block.files) {
        lines.push(...hang(`  ${file.added === null || file.removed === null ? "binary" : `+${file.added} -${file.removed}`}  `, file.path, width));
      }
      if (block.truncated) lines.push("  and more files not shown");
      return lines;
    }
    case "plan":
      return [
        ...wrap(block.title, width),
        ...block.items.flatMap((item) => hang(`  ${item.status === "done" ? glyphs.planDone : item.status === "doing" ? glyphs.planDoing : glyphs.planTodo} `, item.text, width)),
      ];
    case "link": {
      const about = [block.source, block.state].filter(Boolean).join(" · ");
      return [...wrap(about ? `${block.title} (${about})` : block.title, width), ...wrap(block.url, width)];
    }
    case "table": {
      const all = [block.columns, ...block.rows];
      const gap = 2;
      const widths = tableWidths(all, Math.max(block.columns.length, width - 2 - gap * (block.columns.length - 1)));
      const row = (cells: string[]) => `  ${cells.map((cell, column) => cut(cell, widths[column]!).padEnd(widths[column]!)).join(" ".repeat(gap))}`.trimEnd();
      return [
        ...(block.title ? wrap(block.title, width) : []),
        row(block.columns),
        `  ${widths.map((w) => "-".repeat(w)).join(" ".repeat(gap))}`,
        ...block.rows.map(row),
      ];
    }
    case "artifact":
      // A terminal cannot draw it, so it is named and the web GUI shows it.
      return [...wrap(`Artifact: ${block.title}`, width), ...hang("  ", `${block.path} (open it in the web GUI)`, width)];
    case "mockup":
      // The terminal cannot draw a page either, so the mockup is named and the web GUI shows it.
      return [...wrap(`Mockup: ${block.title} (${block.device})`, width), ...hang("  ", "open it in the web GUI", width)];
    default:
      // A block type from a newer gateway: show nothing instead of failing.
      return [];
  }
}
