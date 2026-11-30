import { Fragment, useState, type ReactNode } from "react";
import type { Card, WorkerInfo } from "../../src/core/types.ts";
import { api } from "./store.ts";
import type { Phase, Tone } from "./phase.ts";

export { PHASE_LABEL, PHASE_TONE, phaseOf, type Phase, type Tone } from "./phase.ts";

const ICONS = {
  chat: <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 3.5V16A2.5 2.5 0 0 1 4 13.5z" />,
  board: <path d="M5 4.5h3.5v15H5zM10.25 4.5h3.5v9h-3.5zM15.5 4.5H19v12h-3.5z" />,
  rules: <path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" />,
  settings: (
    <>
      <path d="M4 7.5h8M17 7.5h3M4 16.5h3M12 16.5h8" />
      <circle cx="14.5" cy="7.5" r="2.25" />
      <circle cx="9.5" cy="16.5" r="2.25" />
    </>
  ),
  question: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.6 9.7a2.5 2.5 0 1 1 3.7 2.2c-.8.5-1.3 1-1.3 1.9M12 16.8h.01" />
    </>
  ),
  shield: <path d="M12 3.5l7 2.6v5.3c0 4.2-2.8 7.4-7 9.1-4.2-1.7-7-4.9-7-9.1V6.1z" />,
  agent: (
    <>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2.5" />
      <path d="M10 3.5v3M14 3.5v3M10 17.5v3M14 17.5v3M3.5 10h3M3.5 14h3M17.5 10h3M17.5 14h3" />
    </>
  ),
  gauge: <path d="M4.5 16.5a7.5 7.5 0 1 1 15 0M12 16.5l3.5-5" />,
  bell: <path d="M6.5 16v-4.5a5.5 5.5 0 1 1 11 0V16l1.5 2h-14zM10 20.5a2 2 0 0 0 4 0" />,
  folder: <path d="M3.5 7.5a2 2 0 0 1 2-2H9l2 2h7.5a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="3.75" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.5 1.5M16.9 16.9l1.5 1.5M5.6 18.4l1.5-1.5M16.9 7.1l1.5-1.5" />
    </>
  ),
  moon: <path d="M19.5 14.2A7.8 7.8 0 1 1 9.8 4.5a6.3 6.3 0 0 0 9.7 9.7z" />,
  chevron: <path d="M6 9l6 6 6-6" />,
  send: <path d="M12 19V5.5M6.5 11L12 5.5l5.5 5.5" />,
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  check: <path d="M5.5 12.5l4.25 4.25L18.5 8" />,
  link: <path d="M10.5 13.5a4 4 0 0 0 5.66 0l2.84-2.84a4 4 0 0 0-5.66-5.66l-1.1 1.1M13.5 10.5a4 4 0 0 0-5.66 0L5 13.34A4 4 0 0 0 10.66 19l1.1-1.1" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  file: <path d="M7 3.5h6.5L18 8v12.5H7zM13.5 3.5V8H18" />,
  download: <path d="M12 4.5v10M7.5 10.5l4.5 4.5 4.5-4.5M5 19.5h14" />,
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.25" />
      <path d="M15.5 8.5v-1.75A2.25 2.25 0 0 0 13.25 4.5h-6.5A2.25 2.25 0 0 0 4.5 6.75v6.5a2.25 2.25 0 0 0 2.25 2.25H8.5" />
    </>
  ),
  mockup: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 8.5h17M8 12.5h4M8 15.5h8" />
    </>
  ),
  desktop: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M9 20h6M12 16.5V20" />
    </>
  ),
  tablet: (
    <>
      <rect x="5" y="3" width="14" height="18" rx="2.5" />
      <path d="M11 18h2" />
    </>
  ),
  phone: (
    <>
      <rect x="7" y="3" width="10" height="18" rx="2.5" />
      <path d="M11 18h2" />
    </>
  ),
  spark: <path d="M12 4v4M12 16v4M4 12h4M16 12h4M6.6 6.6l2.6 2.6M14.8 14.8l2.6 2.6M6.6 17.4l2.6-2.6M14.8 9.2l2.6-2.6" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

/** A whole rest: the notation for a silent bar, and the product's mark. */
export function RestMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 9.5h18" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <rect x="7" y="9.5" width="10" height="5.5" rx="1" fill="currentColor" />
    </svg>
  );
}

/** The rounded, tinted square that anchors a row or a card. */
export function Tile({ tone = "neutral", size = "md", children }: { tone?: Tone; size?: "sm" | "md"; children: ReactNode }) {
  return (
    <span className="tile-icon" data-tone={tone} data-size={size}>
      {children}
    </span>
  );
}

export function StatusDot({ phase }: { phase: Phase | "idle" | "thinking" | "starting" | "off" }) {
  return <span className="dot" data-phase={phase} aria-hidden="true" />;
}

export function clock(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Runs an API call and keeps its error, so a failed action is shown where it was started. */
export function useAction() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = (work: Promise<unknown>) => {
    setError("");
    setBusy(true);
    work.catch((problem: Error) => setError(problem.message)).finally(() => setBusy(false));
  };
  return { error, busy, run };
}

function inline(text: string): ReactNode[] {
  // Bold and code only. Anything else the conductor writes is shown as typed.
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((piece, index) => {
    if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4) return <strong key={index}>{piece.slice(2, -2)}</strong>;
    if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2) return <code key={index}>{piece.slice(1, -1)}</code>;
    return <Fragment key={index}>{piece}</Fragment>;
  });
}

/** The small subset of Markdown agents actually use in chat: paragraphs, lists, bold and code. */
export function Prose({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | undefined;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push(<p key={blocks.length}>{inline(paragraph.join("\n"))}</p>);
    paragraph = [];
    if (list) {
      const items = list.items.map((item, index) => <li key={index}>{inline(item)}</li>);
      blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    }
    list = undefined;
  };
  for (const line of text.split("\n")) {
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      if (paragraph.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
    } else if (!line.trim()) flush();
    else {
      if (list) flush();
      paragraph.push(line);
    }
  }
  flush();
  return <div className="prose">{blocks}</div>;
}

const KIND: Record<Card["kind"], { label: string; icon: IconName }> = {
  question: { label: "A worker is asking", icon: "question" },
  rule: { label: "Standing rule", icon: "rules" },
  permission: { label: "Permission", icon: "shield" },
  agent_choice: { label: "Choose an agent", icon: "agent" },
  conductor: { label: "The conductor is asking", icon: "question" },
  budget: { label: "Budget", icon: "gauge" },
  workflow: { label: "A workflow is waiting", icon: "chat" },
  stuck: { label: "A worker may be stuck", icon: "bell" },
  pull_request: { label: "Publish", icon: "shield" },
  schedule: { label: "Schedule", icon: "bell" },
  mcp_server: { label: "MCP server", icon: "shield" },
  mcp_call: { label: "Tool call", icon: "shield" },
};

/** Something only the human can decide. The one element allowed to stand out. */
export function DecisionCard({ card, hotkeys = false }: { card: Card; hotkeys?: boolean }) {
  const [text, setText] = useState("");
  const { error, busy, run } = useAction();
  const answer = (reply: { optionId?: string; text?: string }) => run(api("POST", `/cards/${card.id}/answer`, reply));
  const asks = card.kind === "question" || card.kind === "permission";
  return (
    <section className="decision" aria-label={card.title}>
      <div className="decision-head">
        <Tile tone="amber">
          <Icon name={KIND[card.kind].icon} size={22} />
        </Tile>
        <div>
          <div className="label">
            Needs you · {KIND[card.kind].label}
            {card.taskId ? ` · ${card.taskId}` : ""}
          </div>
          <h3>{asks ? card.body : card.title}</h3>
          <p>{asks ? card.title : card.body}</p>
        </div>
      </div>
      {card.recommendation && (
        <p className="decision-hint">
          <span className="label">Suggested</span>
          {card.recommendation}
        </p>
      )}
      {card.options.length > 0 && (
        <div className="decision-options">
          {card.options.map((option, index) => (
            <button key={option.id} className="option" disabled={busy} onClick={() => answer({ optionId: option.id })}>
              {hotkeys && index < 9 && <kbd>{index + 1}</kbd>}
              {option.label}
            </button>
          ))}
        </div>
      )}
      {card.allowText && (
        <form
          className="decision-reply"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) answer({ text: text.trim() });
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Or answer in your own words" aria-label="Answer in your own words" />
          <button type="submit" className="ghost" disabled={busy || !text.trim()}>
            Answer
          </button>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
