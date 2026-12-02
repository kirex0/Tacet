/**
 * Lightweight Markdown-to-styled-lines renderer for the terminal UI.
 * Pure (no Ink or Node I/O) so it is easy to test and never emits vertical box borders
 * that interfere with terminal multi-line text selection.
 */

export type SpanStyle = "plain" | "bold" | "italic" | "code" | "heading" | "dim" | "label";

export interface Span {
  text: string;
  style?: SpanStyle;
}

export interface StyledLine {
  spans: Span[];
}

export interface MarkdownOptions {
  /** Optional prefix placed before the first line (e.g. "conductor: "). */
  prefix?: Span;
  /** Bullet glyph used for unordered lists. Default "•". */
  bullet?: string;
}

/** Parses inline Markdown (`code`, **bold**, *italic*, [label](url)) into styled spans. */
export function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  const push = (chunk: string, style: SpanStyle = "plain") => {
    if (!chunk) return;
    const prev = spans[spans.length - 1];
    if (prev && (prev.style ?? "plain") === style) prev.text += chunk;
    else spans.push(style === "plain" ? { text: chunk } : { text: chunk, style });
  };

  let i = 0;
  while (i < text.length) {
    // Inline code: `...`
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        push(text.slice(i + 1, end), "code");
        i = end + 1;
        continue;
      }
    }
    // Bold: **...**
    if (text[i] === "*" && text[i + 1] === "*") {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        push(text.slice(i + 2, end), "bold");
        i = end + 2;
        continue;
      }
    }
    // Link: [label](url)
    if (text[i] === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const url = text.slice(closeBracket + 2, closeParen);
          push(label, "bold");
          if (url && url !== label) push(` (${url})`, "dim");
          i = closeParen + 1;
          continue;
        }
      }
    }
    // Italic: *...* (not preceded/followed by spaces or another *)
    if (text[i] === "*" && text[i + 1] !== "*" && text[i + 1] !== " " && text[i + 1] !== undefined) {
      const end = text.indexOf("*", i + 1);
      if (end > i + 1 && text[end - 1] !== " " && text[end + 1] !== "*") {
        push(text.slice(i + 1, end), "italic");
        i = end + 1;
        continue;
      }
    }
    // Consume plain text until the next potential marker
    let next = i + 1;
    while (next < text.length && text[next] !== "`" && text[next] !== "*" && text[next] !== "[") {
      next += 1;
    }
    push(text.slice(i, next), "plain");
    i = next;
  }

  return spans;
}

/** Word-wraps a sequence of styled spans to fit within `width`, with optional indent on wrapped lines. */
function wrapSpans(spans: Span[], width: number, firstPrefix?: Span[], restIndent = ""): StyledLine[] {
  const safeWidth = Math.max(8, width);
  const lines: StyledLine[] = [];
  let current: Span[] = [];
  let currentLen = 0;

  const appendSpan = (span: Span) => {
    if (!span.text) return;
    const prev = current[current.length - 1];
    if (prev && (prev.style ?? "plain") === (span.style ?? "plain")) prev.text += span.text;
    else current.push(span.style && span.style !== "plain" ? { text: span.text, style: span.style } : { text: span.text });
    currentLen += span.text.length;
  };

  const flush = () => {
    lines.push({ spans: current });
    current = [];
    currentLen = 0;
    if (restIndent) appendSpan({ text: restIndent });
  };

  if (firstPrefix) {
    for (const p of firstPrefix) appendSpan(p);
  }

  // Tokenize each span into words and whitespace runs so wrapping respects spaces across style boundaries.
  for (const span of spans) {
    const tokens = span.text.match(/\S+|\s+/g) ?? [];
    for (const token of tokens) {
      const isSpace = /^\s+$/.test(token);
      if (isSpace) {
        // Avoid leading spaces right after a wrap (except explicit indent)
        if (currentLen === restIndent.length && lines.length > 0) continue;
        if (currentLen + token.length > safeWidth) {
          flush();
          continue;
        }
        appendSpan({ text: token, style: span.style });
        continue;
      }

      if (currentLen > (lines.length > 0 ? restIndent.length : 0) && currentLen + token.length > safeWidth) {
        // Trim trailing space on the line being flushed
        const last = current[current.length - 1];
        if (last && /\s+$/.test(last.text)) {
          last.text = last.text.replace(/\s+$/, "");
          if (!last.text) current.pop();
        }
        flush();
      }

      let remaining = token;
      while (remaining.length > 0) {
        const room = Math.max(1, safeWidth - currentLen);
        if (remaining.length <= room) {
          appendSpan({ text: remaining, style: span.style });
          break;
        }
        appendSpan({ text: remaining.slice(0, room), style: span.style });
        remaining = remaining.slice(room);
        flush();
      }
    }
  }

  lines.push({ spans: current });
  return lines;
}

/**
 * Renders Markdown text into styled, word-wrapped lines for the TUI.
 * Supports headings, inline code, bold, italic, links, bullet/numbered lists with hanging indents,
 * blockquotes, and fenced code blocks without side borders.
 */
export function renderMarkdown(text: string, width: number, options: MarkdownOptions = {}): StyledLine[] {
  const safeWidth = Math.max(8, width);
  const bullet = options.bullet ?? "•";
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const out: StyledLine[] = [];
  let prefixPending = options.prefix;
  let inFence = false;

  const consumePrefix = (): Span[] | undefined => {
    if (!prefixPending) return undefined;
    const p = prefixPending;
    prefixPending = undefined;
    return [p];
  };

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const raw = rawLines[idx]!;

    // Fenced code block delimiter: ```lang
    const fence = /^\s*```(.*)$/.exec(raw);
    if (fence) {
      if (!inFence) {
        inFence = true;
        const lang = fence[1]!.trim();
        const pref = consumePrefix();
        if (pref) out.push({ spans: pref });
        if (lang) out.push({ spans: [{ text: `  ${lang}`, style: "dim" }] });
      } else {
        inFence = false;
      }
      continue;
    }

    if (inFence) {
      const pref = consumePrefix();
      if (pref) out.push({ spans: pref });
      const codeIndent = "  ";
      const room = Math.max(4, safeWidth - codeIndent.length);
      if (raw.length === 0) {
        out.push({ spans: [{ text: "" }] });
      } else {
        let rest = raw;
        while (rest.length > 0) {
          out.push({ spans: [{ text: codeIndent + rest.slice(0, room), style: "code" }] });
          rest = rest.slice(room);
        }
      }
      continue;
    }

    // Blank line
    if (raw.trim() === "") {
      const pref = consumePrefix();
      if (pref) out.push({ spans: pref });
      else out.push({ spans: [{ text: "" }] });
      continue;
    }

    // Heading: # Title
    const heading = /^\s*(#{1,6})\s+(.+)$/.exec(raw);
    if (heading) {
      const pref = consumePrefix();
      if (pref) out.push({ spans: pref });
      const title = heading[2]!.replace(/\s+#+\s*$/, "");
      out.push(...wrapSpans([{ text: title, style: "heading" }], safeWidth));
      continue;
    }

    // Horizontal rule: --- / *** / ___
    if (/^\s*([-*_])\1{2,}\s*$/.test(raw)) {
      const pref = consumePrefix();
      if (pref) out.push({ spans: pref });
      out.push({ spans: [{ text: "─".repeat(Math.min(24, safeWidth)), style: "dim" }] });
      continue;
    }

    // Unordered list: - item / * item
    const ul = /^(\s*)[-*+]\s+(.+)$/.exec(raw);
    if (ul) {
      const pref = consumePrefix();
      if (pref) out.push({ spans: pref });
      const lead = `${ul[1] ?? ""}  ${bullet} `;
      const restIndent = " ".repeat(lead.length);
      out.push(...wrapSpans(parseInline(ul[2]!), safeWidth, [{ text: lead, style: "dim" }], restIndent));
      continue;
    }

    // Ordered list: 1. item
    const ol = /^(\s*)(\d+\.)\s+(.+)$/.exec(raw);
    if (ol) {
      const pref = consumePrefix();
      if (pref) out.push({ spans: pref });
      const lead = `${ol[1] ?? ""}  ${ol[2]!} `;
      const restIndent = " ".repeat(lead.length);
      out.push(...wrapSpans(parseInline(ol[3]!), safeWidth, [{ text: lead, style: "dim" }], restIndent));
      continue;
    }

    // Blockquote: > text
    const quote = /^\s*>\s?(.*)$/.exec(raw);
    if (quote) {
      const pref = consumePrefix();
      if (pref) out.push({ spans: pref });
      const body = quote[1]!;
      out.push(...wrapSpans([{ text: body, style: "dim" }], safeWidth, [{ text: "  ", style: "dim" }], "  "));
      continue;
    }

    // Normal paragraph line
    const pref = consumePrefix();
    out.push(...wrapSpans(parseInline(raw), safeWidth, pref, ""));
  }

  if (out.length === 0) {
    out.push({ spans: prefixPending ? [prefixPending] : [{ text: "" }] });
  }
  return out;
}
