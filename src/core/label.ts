/** Short names for workers. Pure and free of Node imports, so the web GUI can use it too. */

export const LABEL_MAX = 40;

const TRAILING = /[\s.,;:!?\-–—/\([{"'`]+$/;

/** Cuts at a word boundary, without an ellipsis. A single word longer than the limit is cut where it stands. */
function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  if (/\s/.test(text[max] ?? "")) return text.slice(0, max).trimEnd();
  const space = text.slice(0, max).search(/\s\S*$/);
  return (space > 0 ? text.slice(0, space) : text.slice(0, max)).trimEnd();
}

/** What a conductor-given label becomes: whitespace collapsed, at most 40 characters, absent when empty. */
export function normalizeLabel(text: string | undefined | null): string | undefined {
  if (typeof text !== "string") return undefined;
  const clean = cutAtWord(text.replace(/\s+/g, " ").trim(), LABEL_MAX);
  return clean || undefined;
}

// A leading politeness or filler says nothing about the work.
const FILLER = /^(?:please|kindly|your task is to|you are to|task:)(?=[\s,:]|$)[\s,:]*/i;

/** The first words of a brief, as a label: filler dropped, the first sentence only, no trailing punctuation. */
function fromBrief(brief: string): string | undefined {
  let text = brief.trim().replace(/^[#>*\-\s]+/, "");
  for (let i = 0; i < 4; i++) {
    const next = text.replace(FILLER, "");
    if (next === text) break;
    text = next;
  }
  const line = (text.split(/\r?\n/, 1)[0] ?? "").replace(/\s+/g, " ").trim();
  const sentence = line.split(/[.!?](?=\s|$)/, 1)[0] ?? "";
  const label = cutAtWord(sentence.trim(), LABEL_MAX).replace(TRAILING, "");
  return label || undefined;
}

export interface LabelInput {
  brief?: string;
  /** The workflow command the worker runs, with or without its slash. */
  command?: string;
  /** Set on a reviewer: the worker it reviews, with that worker's label when it has one. */
  reviewOf?: { id: string; label?: string };
}

/** A label for a worker whose conductor gave none. Undefined when nothing in the input names the work. */
export function deriveLabel(input: LabelInput): string | undefined {
  if (input.reviewOf) return normalizeLabel(`Review of ${input.reviewOf.label || input.reviewOf.id}`);
  const command = input.command?.trim().replace(/^\/+/, "");
  if (command) return normalizeLabel(command);
  return input.brief ? fromBrief(input.brief) : undefined;
}
