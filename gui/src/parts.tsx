import { useState, type ReactNode } from "react";
import type { Card, WorkerInfo } from "../../src/core/types.ts";
import { Icon, type IconName } from "./icons.tsx";
import { api } from "./store.ts";
import type { Phase, Tone } from "./phase.ts";

export { PHASE_LABEL, PHASE_TONE, phaseOf, type Phase, type Tone } from "./phase.ts";
export { Icon, type IconName } from "./icons.tsx";
export { CodeFrame, CopyButton, Prose } from "./prose-view.tsx";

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
