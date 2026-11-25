/**
 * The inspector's "Recent steps": a plain row per tool call, and a terminal-like row for a shell command.
 */
import { useState } from "react";
import { commandLine, commandOutcome, isCommand, isLong, outputLabel, type Step } from "./steps.ts";

export function RecentSteps({ steps }: { steps: Step[] }) {
  return (
    <ul className="card steps">
      {steps.map((step) =>
        isCommand(step) ? (
          <CommandStep key={step.id} step={step} />
        ) : (
          <li key={step.id} data-status={step.status}>
            <span>{step.title}</span>
            <span className="step-status">{step.status.replace("_", " ")}</span>
          </li>
        ),
      )}
    </ul>
  );
}

function CommandStep({ step }: { step: Step }) {
  const [expanded, setExpanded] = useState(false);
  const command = commandLine(step);
  const long = isLong(command, step.commandTruncated);
  const outcome = commandOutcome(step);
  const line = (
    <>
      <span className="command-prompt" aria-hidden="true">
        $
      </span>
      <code>
        {command}
        {step.commandTruncated && (
          // The command was cut where the gateway stored it: say so, rather than show a broken end as the whole.
          <span className="command-truncated">… shortened, only the start was kept</span>
        )}
      </code>
    </>
  );
  return (
    <li className="command-step" data-status={step.status} data-outcome={outcome.tone}>
      <div className="command-head">
        {long ? (
          <button
            type="button"
            className="command-line"
            data-expanded={expanded}
            aria-expanded={expanded}
            title={expanded ? "Show less" : "Show the whole command"}
            onClick={() => setExpanded(!expanded)}
          >
            {line}
          </button>
        ) : (
          <div className="command-line">{line}</div>
        )}
        <span className="step-status">{outcome.label}</span>
      </div>
      {step.description && <p className="command-description">{step.description}</p>}
      {step.output && (
        // A failed command opens on its output, which is what the human will want to read.
        <details className="command-output" open={outcome.tone === "failed" || undefined}>
          <summary>{outputLabel(step.output)}</summary>
          <pre className="output">{step.output}</pre>
        </details>
      )}
    </li>
  );
}
