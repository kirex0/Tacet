import { OptionText } from "./option-text.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Card, WorkerInfo } from "../../src/core/types.ts";
import { Icon, type IconName } from "./icons.tsx";
import { optionRoles } from "./land.ts";
import { Inline, Prose } from "./prose-view.tsx";
import { api } from "./store.ts";
import type { Phase, Tone } from "./phase.ts";

export { PHASE_LABEL, PHASE_TONE, phaseOf, STATUS_LABEL, stoppedPhrase, stoppedWho, type Phase, type Tone } from "./phase.ts";
export { Icon, type IconName } from "./icons.tsx";
export { CodeFrame, CopyButton, Inline, Prose } from "./prose-view.tsx";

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
  conductor_limit: { label: "Conductor", icon: "agent" },
  budget: { label: "Budget", icon: "gauge" },
  workflow: { label: "A workflow is waiting", icon: "chat" },
  stuck: { label: "A worker may be stuck", icon: "bell" },
  pull_request: { label: "Publish", icon: "shield" },
  merge_review: { label: "Merge", icon: "merge" },
  land: { label: "Merge", icon: "merge" },
  schedule: { label: "Schedule", icon: "bell" },
  mcp_server: { label: "MCP server", icon: "shield" },
  mcp_call: { label: "Tool call", icon: "shield" },
  setup: { label: "Worktree setup", icon: "shield" },
};

/** Something only the human can decide. The one element allowed to stand out. */
export function DecisionCard({ card, hotkeys = false, focusDefault = true }: { card: Card; hotkeys?: boolean; /** Focus the card's default option when it first shows, if nothing else has focus. */ focusDefault?: boolean }) {
  const [text, setText] = useState("");
  const defaultButton = useRef<HTMLButtonElement>(null);
  const roles = optionRoles(card);
  // Only when nothing has focus: never take it from the message box while someone types. Braces: focus() must not return a value.
  useEffect(() => {
    const active = document.activeElement;
    if (!focusDefault || (active && active !== document.body)) return;
    defaultButton.current?.focus({ preventScroll: true });
  }, []);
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
          {/* What an agent or the conductor wrote can hold Markdown. A line that sits inside a heading takes only bold and code, which is what the
              conductor puts in a name; the body takes all of it. */}
          <h3>
            <Inline text={asks ? card.body : card.title} />
          </h3>
          {asks ? (
            <p>
              <Inline text={card.title} />
            </p>
          ) : (
            card.body && <Prose text={card.body} />
          )}
        </div>
      </div>
      {card.recommendation && (
        <p className="decision-hint">
          <span className="label">Suggested</span>
          <span>
            <Inline text={card.recommendation} />
          </span>
        </p>
      )}
      {card.options.length > 0 && (
        <div className="decision-options">
          {card.options.map((option, index) => (
            <button key={option.id} ref={option.id === card.defaultOption ? defaultButton : undefined} className="option" data-role={roles[option.id]} disabled={busy} onClick={() => answer({ optionId: option.id })}>
              {hotkeys && index < 9 && <kbd>{index + 1}</kbd>}
              <OptionText option={option} />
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

/**
 * A button that asks again before it acts: the first click shows a second button with the question and a Cancel.
 * `name` makes the accessible names say what is acted on, since many of these stand on one page.
 */
export function ConfirmButton({ label, ask, name, busy, onConfirm }: { label: string; ask: string; name: string; busy?: boolean; onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <span className="confirm-action" data-confirming={confirming ? "" : undefined}>
      {confirming ? (
        <>
          <button
            type="button"
            className="danger"
            disabled={busy}
            aria-label={`Confirm: ${label.toLowerCase()} ${name}`}
            onClick={() => {
              setConfirming(false);
              onConfirm();
            }}
          >
            {ask}
          </button>
          <button type="button" className="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" className="danger" aria-label={`${label} ${name}`} onClick={() => setConfirming(true)}>
          {label}
        </button>
      )}
    </span>
  );
}

/**
 * Stop, as the worker's panel does it: the worker is asked for a summary first. Two steps, so it is never one slip.
 * A worker that is already stopping has the panel's "Stop now"; there is nothing more to ask here.
 */
export function StopWorker({ worker, label }: { worker: Pick<WorkerInfo, "id" | "taskId" | "agent" | "state" | "stopping">; /** The worker's label, so the control says which of several workers on one task it stops. */ label?: string }) {
  const { error, busy, run } = useAction();
  if (worker.state === "stopped" || worker.state === "failed" || worker.stopping) return null;
  return (
    <>
      <ConfirmButton label="Stop" ask="Stop?" name={`worker${label ? ` ${label}` : ""} on ${worker.taskId} (${worker.agent})`} busy={busy} onConfirm={() => run(api("POST", `/workers/${worker.id}/stop`, {}))} />
      {error && <span className="error stop-error">{error}</span>}
    </>
  );
}

/** An empty list that says what to do first, and takes you there. */
export function EmptyHint({ children, action, onAction }: { children: ReactNode; action: string; onAction: () => void }) {
  return (
    <div className="card empty">
      <p>{children}</p>
      <button type="button" className="ghost" onClick={onAction}>
        {action}
      </button>
    </div>
  );
}
