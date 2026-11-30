/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * The chat's Markdown, drawn from the blocks prose.ts finds. Imports only what runs without a page,
 * so tests can draw it; the file and report viewer's richer Markdown is in markdown.tsx.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Icon } from "./icons.js";
import { parseProse, type ProseBlock } from "./prose.js";

function inline(text: string): ReactNode[] {
  // Bold and code only. Anything else the conductor writes is shown as typed.
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((piece, index) => {
    if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4) return <strong key={index}>{piece.slice(2, -2)}</strong>;
    if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2) return <code key={index}>{piece.slice(1, -1)}</code>;
    return <Fragment key={index}>{piece}</Fragment>;
  });
}

/** Bold and inline code, for a line that sits inside something else (a card's heading, a table cell). */
export function Inline({ text }: { text: string }) {
  return <>{inline(text)}</>;
}

/** Copies `text` and says so for a moment. */
export function CopyButton({ text, label = "Copy code" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);
  return (
    <button
      type="button"
      className="icon-button code-copy"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={() => {
        try {
          // Typed by hand: this file is also checked without the DOM's types, for its tests.
          (navigator as unknown as { clipboard: { writeText(text: string): Promise<void> } }).clipboard.writeText(text).then(
            () => setCopied(true),
            () => {},
          );
        } catch {
          // No clipboard on this page: nothing to do.
        }
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={16} />
    </button>
  );
}

/** A code block with a copy button. `children` is what is shown (highlighted or not); `text` is what is copied. */
export function CodeFrame({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="code-block">
      {/* Focusable so the keyboard can scroll a long line. */}
      <pre className="code" tabIndex={0}>
        <code>{children ?? text}</code>
      </pre>
      <CopyButton text={text} />
    </div>
  );
}

function proseBlock(block: ProseBlock, key: number): ReactNode {
  if (block.type === "paragraph") return <p key={key}>{inline(block.text)}</p>;
  // Modest on purpose: a heading in a reply is a label for what follows, not the title of the page.
  if (block.type === "heading") return <div key={key} className="prose-heading" role="heading" aria-level={block.level + 2} data-level={block.level}>{inline(block.text)}</div>;
  if (block.type === "table") {
    return (
      // Scrolls inside its own box on a narrow screen, and is focusable so the keyboard can scroll it.
      <div key={key} className="prose-table" role="region" aria-label="Table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {block.header.map((cell, c) => (
                <th key={c} scope="col" style={block.align[c] ? { textAlign: block.align[c] } : undefined}>
                  {inline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c} style={block.align[c] ? { textAlign: block.align[c] } : undefined}>
                    {inline(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (block.type === "code") return <CodeFrame key={key} text={block.text} />;
  const items = block.items.map((item, index) => (
    // An item that is one paragraph is drawn as its text, so a plain list stays tight.
    <li key={index}>{item.length === 1 && item[0]!.type === "paragraph" ? inline(item[0]!.text) : item.map(proseBlock)}</li>
  ));
  return block.ordered ? (
    <ol key={key} start={block.start === 1 ? undefined : block.start}>
      {items}
    </ol>
  ) : (
    <ul key={key}>{items}</ul>
  );
}

/** The Markdown agents actually use in chat: paragraphs, headings, tables, lists, fenced code, bold and inline code. */
export function Prose({ text }: { text: string }) {
  const blocks = useMemo(() => parseProse(text), [text]);
  return <div className="prose">{blocks.map(proseBlock)}</div>;
}
