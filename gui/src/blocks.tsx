import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { ChatBlock, WorkerInfo } from "../../src/core/types.ts";
import { contentUrl, fileName, previewKind } from "./files.ts";
import { FullView, MockupCard, PageFrame, useExpand, type MockupLive } from "./mockup.tsx";
import { frameKey } from "./mockup.ts";
import { Icon, phaseOf, STATUS_LABEL, StatusDot, Tile } from "./parts.tsx";
import { nameSpoken, workerName } from "./worker-name.ts";

const Mermaid = lazy(() => import("./markdown.tsx").then((module) => ({ default: module.Mermaid })));

type OpenFile = (workerId: string, file: { id?: string; path?: string }) => void;

type BlockOf<T extends ChatBlock["type"]> = Extract<ChatBlock, { type: T }>;

const PLAN_LABEL = { done: "Done", doing: "In progress", todo: "To do" } as const;

function Shell({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <li className="block">
      <section className="card block-card">
        {label && <div className="label">{label}</div>}
        {children}
      </section>
    </li>
  );
}

/** Rows come from the worker state the GUI already holds, so the block follows the workers as they change. */
function Workers({ block, workers, onOpen }: { block: BlockOf<"workers">; workers: WorkerInfo[]; onOpen: (workerId: string) => void }) {
  const rows = workers.filter((worker) => worker.taskId === block.task);
  return (
    <Shell label={block.title}>
      {rows.length === 0 ? (
        <p className="quiet">No workers on this task</p>
      ) : (
        <ul className="block-rows">
          {rows.map((worker) => {
            const phase = phaseOf(worker);
            const name = workerName(worker, workers);
            return (
              <li key={worker.id} className="block-worker" data-phase={phase}>
                <StatusDot phase={phase} />
                <span className="block-main">
                  {name.label ?? name.agent}
                  {name.label && <span className="quiet"> · {name.agent}</span>}
                </span>
                <span className="worker-phase">{STATUS_LABEL[phase]}</span>
                <button className="ghost" onClick={() => onOpen(worker.id)} aria-label={`Open ${nameSpoken(name)} worker on ${worker.taskId}`}>
                  Open
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Shell>
  );
}

function Changes({ block, onOpenFile }: { block: BlockOf<"changes">; onOpenFile: OpenFile }) {
  return (
    <Shell
      label={
        <>
          {block.title} · <span className="mono">{block.branch}</span>
        </>
      }
    >
      {block.files.length === 0 ? (
        <p className="quiet">No files changed</p>
      ) : (
        <ul className="block-rows">
          {block.files.map((file) => (
            <li key={file.path} className="block-file">
              {block.workerId ? (
                <button className="block-open mono block-main" onClick={() => onOpenFile(block.workerId!, { path: file.path })} aria-label={`Open ${file.path}`}>
                  {file.path}
                </button>
              ) : (
                <span className="mono block-main">{file.path}</span>
              )}
              {file.added === null || file.removed === null ? (
                <span className="block-count">binary</span>
              ) : (
                <span className="block-count">
                  <span className="added">+{file.added}</span> <span className="removed">−{file.removed}</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {block.truncated && <p className="quiet">and more files not shown</p>}
    </Shell>
  );
}

/** The file's own text, for a diagram handed over as an artifact. */
function DiagramPreview({ block }: { block: BlockOf<"artifact"> }) {
  const [source, setSource] = useState<string | undefined>();
  useEffect(() => {
    let current = true;
    fetch(contentUrl(block.workerId, block.fileId))
      .then((response) => (response.ok ? response.text() : undefined))
      .then(
        (text) => current && setSource(text),
        () => {},
      );
    return () => {
      current = false;
    };
  }, [block.workerId, block.fileId]);
  return source === undefined ? null : (
    <Suspense fallback={<p className="quiet">Drawing the diagram…</p>}>
      <Mermaid source={source} label={block.title} />
    </Suspense>
  );
}

/** A file a worker (or the conductor) handed over on purpose. */
function Artifact({ block, onOpenFile }: { block: BlockOf<"artifact">; onOpenFile: OpenFile }) {
  const preview = previewKind(block.path);
  const expand = useExpand();
  const name = frameKey(block.workerId, { id: block.fileId, updatedAt: "" });
  return (
    <Shell label="Artifact">
      <div className="artifact-head">
        <Tile tone="accent">
          <Icon name="file" size={22} />
        </Tile>
        <span className="block-main">
          <strong>{block.title}</strong>
          <span className="block-about mono">{block.path}</span>
        </span>
        {preview === "html" ? (
          // A page is already drawn here, so its button shows it full size in the window.
          <button ref={expand.button} className="ghost" onClick={expand.expand} aria-label={`Expand ${block.title}`}>
            Expand
          </button>
        ) : (
          <button className="ghost" onClick={() => onOpenFile(block.workerId, { id: block.fileId })} aria-label={`Open ${block.title}`}>
            Open
          </button>
        )}
      </div>
      {preview === "image" && <img className="artifact-preview" src={contentUrl(block.workerId, block.fileId)} alt={block.title || fileName(block.path)} loading="lazy" />}
      {preview === "diagram" && <DiagramPreview block={block} />}
      {preview === "html" && (
        // Not a mockup, so no device: the page keeps the card's width. The same sandbox and preview policy as everywhere.
        <div ref={expand.stage} className="mockup-stage" data-natural="">
          <PageFrame key={name} name={name} workerId={block.workerId} fileId={block.fileId} title={block.title} mode="card" />
        </div>
      )}
      {preview === "html" && expand.open && (
        <FullView
          title={block.title}
          versions={[{ key: name, n: 1 }]}
          shownKey={name}
          page={{ workerId: block.workerId, fileId: block.fileId, name }}
          from={expand.from}
          onPick={() => {}}
          onDevice={() => {}}
          onClose={() => expand.close()}
          onOpenInFiles={() => {
            expand.close(false);
            onOpenFile(block.workerId, { id: block.fileId });
          }}
        />
      )}
    </Shell>
  );
}

function Plan({ block }: { block: BlockOf<"plan"> }) {
  return (
    <Shell label={block.title}>
      <ul className="block-rows">
        {block.items.map((item, index) => (
          <li key={index} className="block-step" data-status={item.status}>
            <span className="plan-mark" role="img" aria-label={PLAN_LABEL[item.status] ?? ""}>
              {item.status === "done" && <Icon name="check" size={12} />}
            </span>
            <span className="block-main">{item.text}</span>
          </li>
        ))}
      </ul>
    </Shell>
  );
}

function Link({ block }: { block: BlockOf<"link"> }) {
  const about = [block.source, block.state].filter(Boolean).join(" · ");
  const body = (
    <>
      <Tile tone="accent">
        <Icon name="link" size={22} />
      </Tile>
      <span className="block-main">
        <strong>{block.title}</strong>
        {about && <span className="block-about">{about}</span>}
      </span>
    </>
  );
  // The gateway only stores http and https links; anything else is shown but never made clickable.
  return (
    <li className="block">
      {/^https?:\/\//i.test(block.url) ? (
        <a className="card block-card block-link" href={block.url} target="_blank" rel="noopener noreferrer">
          {body}
        </a>
      ) : (
        <div className="card block-card block-link">{body}</div>
      )}
    </li>
  );
}

function Table({ block }: { block: BlockOf<"table"> }) {
  return (
    <Shell label={block.title}>
      <div className="block-scroll">
        <table>
          <thead>
            <tr>
              {block.columns.map((column, index) => (
                <th key={index} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}

/** One structured block under the conductor's reply. Every field is rendered as text. */
export function Block({ block, workers, live, onOpen, onOpenFile }: { block: ChatBlock; workers: WorkerInfo[]; live: MockupLive; onOpen: (workerId: string) => void; onOpenFile: OpenFile }) {
  switch (block.type) {
    case "workers":
      return <Workers block={block} workers={workers} onOpen={onOpen} />;
    case "changes":
      return <Changes block={block} onOpenFile={onOpenFile} />;
    case "artifact":
      return <Artifact block={block} onOpenFile={onOpenFile} />;
    case "mockup":
      return (
        <Shell label="Mockup">
          <MockupCard block={block} workers={workers} live={live} onOpen={onOpen} onOpenFile={onOpenFile} />
        </Shell>
      );
    case "plan":
      return <Plan block={block} />;
    case "link":
      return <Link block={block} />;
    case "table":
      return <Table block={block} />;
    default:
      // A type this GUI does not know, from a newer gateway: show nothing.
      return null;
  }
}
