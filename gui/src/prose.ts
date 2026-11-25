/**
 * The block structure of the Markdown agents write in chat, with no DOM: paragraphs, fenced code and lists,
 * where a list item may hold further blocks (a fence, another list) indented under it, as CommonMark has it.
 * Inline formatting is left to the renderer. Headings, quotes, tables and indented code are not recognised:
 * those lines are shown as typed.
 */

export type ProseBlock =
  | { type: "paragraph"; text: string }
  | { type: "code"; text: string; language?: string }
  | { type: "list"; ordered: boolean; start: number; items: ProseBlock[][] };

interface Fence {
  indent: number;
  char: string;
  length: number;
  language?: string;
}

interface ItemStart {
  ordered: boolean;
  start: number;
  /** Columns a line must be indented by to belong to this item. */
  contentIndent: number;
  /** The text on the marker's own line, without the marker. */
  first: string;
}

const isBlank = (line: string) => line.trim() === "";
const indentOf = (line: string) => line.length - line.trimStart().length;

/** Tabs in leading whitespace become spaces (tab stops of 4), so indentation can be counted in columns. */
function expandTabs(line: string): string {
  const lead = /^[ \t]*/.exec(line)![0];
  if (!lead.includes("\t")) return line;
  let column = 0;
  for (const char of lead) column = char === "\t" ? column + 4 - (column % 4) : column + 1;
  return " ".repeat(column) + line.slice(lead.length);
}

/** An opening fence: three or more backticks or tildes, indented by at most three spaces. */
function fenceOpen(line: string): Fence | undefined {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return undefined;
  const [, indent, marker, info] = match as unknown as [string, string, string, string];
  // A backtick fence's info string cannot hold a backtick: that is inline code.
  if (marker[0] === "`" && info.includes("`")) return undefined;
  const language = info.trim().split(/\s+/)[0] || undefined;
  return { indent: indent.length, char: marker[0]!, length: marker.length, language };
}

function fenceCloses(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(match && match[1]![0] === fence.char && match[1]!.length >= fence.length);
}

function itemStart(line: string): ItemStart | undefined {
  const match = /^( {0,3})([-*+]|(\d{1,9})[.)])( +)(.*)$/.exec(line);
  if (!match || isBlank(match[5]!)) return undefined;
  const [, indent, marker, number, spaces, rest] = match as unknown as [string, string, string, string | undefined, string, string];
  // Five or more spaces after the marker: the content starts one space in and keeps the rest as its own indent.
  const gap = spaces.length > 4 ? 1 : spaces.length;
  return {
    ordered: number !== undefined,
    start: number !== undefined ? Number(number) : 1,
    contentIndent: indent.length + marker.length + gap,
    first: " ".repeat(spaces.length - gap) + rest,
  };
}

/** Strips up to `count` leading spaces. */
function dedent(line: string, count: number): string {
  return line.slice(Math.min(count, indentOf(line)));
}

/** The lines of one list item, from the line after its marker. Returns them and where the item ends. */
function collectItem(lines: string[], from: number, item: ItemStart): { body: string[]; end: number } {
  const body = [item.first];
  let fence = fenceOpen(item.first);
  // A line that is not indented enough still continues the item's paragraph (a "lazy" line), never a fence.
  let paragraphOpen = !fence;
  let index = from;
  for (; index < lines.length; index++) {
    const line = lines[index]!;
    if (isBlank(line)) {
      body.push("");
      paragraphOpen = false;
      continue;
    }
    let inner: string;
    if (indentOf(line) >= item.contentIndent) inner = line.slice(item.contentIndent);
    else if (paragraphOpen && !fence && !itemStart(line) && !fenceOpen(line)) inner = line.trimStart();
    else break;
    body.push(inner);
    if (fence) {
      if (fenceCloses(inner, fence)) fence = undefined;
      paragraphOpen = false;
    } else if ((fence = fenceOpen(inner))) paragraphOpen = false;
    else paragraphOpen = true;
  }
  // Blank lines at the end belong to whatever follows the item.
  while (body.length > 1 && body[body.length - 1] === "") {
    body.pop();
    index--;
  }
  return { body, end: index };
}

function parseLines(lines: string[]): ProseBlock[] {
  const blocks: ProseBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      flush();
      index++;
      continue;
    }
    const fence = fenceOpen(line);
    if (fence) {
      flush();
      const body: string[] = [];
      index++;
      // An unclosed fence runs to the end, as it does while a reply is still streaming.
      while (index < lines.length && !fenceCloses(lines[index]!, fence)) body.push(dedent(lines[index++]!, fence.indent));
      index++;
      blocks.push({ type: "code", text: body.join("\n"), language: fence.language });
      continue;
    }
    const first = itemStart(line);
    if (first) {
      flush();
      const list: Extract<ProseBlock, { type: "list" }> = { type: "list", ordered: first.ordered, start: first.start, items: [] };
      let item: ItemStart | undefined = first;
      while (item && item.ordered === list.ordered) {
        const { body, end } = collectItem(lines, index + 1, item);
        list.items.push(parseLines(body));
        index = end;
        // Blank lines between items keep the list going, so its numbering carries on.
        let next = index;
        while (next < lines.length && isBlank(lines[next]!)) next++;
        item = next < lines.length ? itemStart(lines[next]!) : undefined;
        if (item && item.ordered === list.ordered) index = next;
      }
      blocks.push(list);
      continue;
    }
    paragraph.push(line);
    index++;
  }
  flush();
  return blocks;
}

export function parseProse(text: string): ProseBlock[] {
  return parseLines(text.replace(/\r\n?/g, "\n").split("\n").map(expandTabs));
}
