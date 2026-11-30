/**
 * The reader: one file's content, shown the way its kind is best read. Content comes from the gateway by file id;
 * nothing here builds a path, and nothing from a file is put into the page as HTML.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { WorkerFile, WorkerInfo } from "../../src/core/types.ts";
import { CHANGE_LABEL, contentUrl, extensionOf, fileName, formatSize, isSvg, isVideo, parseDelimited, viewerFor, whenLabel, type Viewer } from "./files.ts";
import { CodeBlock, highlight, Markdown, Mermaid } from "./markdown.tsx";
import { Icon } from "./parts.tsx";
import { nameLine, nameSpoken, workerName } from "./worker-name.ts";
import { api } from "./store.ts";

type Mode = "rendered" | "source" | "changes";

const MODE_LABEL: Record<Mode, string> = { rendered: "Rendered", source: "Source", changes: "Changes" };

const TABLE_ROWS = 500;

/** Whether the gateway can have a diff for this file: an isolated worker's text file. It answers 404 when there is none. */
const mayHaveDiff = (file: WorkerFile, worker: WorkerInfo) => worker.isolated && !file.binary && !file.outside && file.kind !== "image" && file.kind !== "media";

function modesFor(viewer: Viewer, file: WorkerFile, worker: WorkerInfo): Mode[] {
  const base: Mode[] =
    viewer === "markdown" || viewer === "mermaid" || viewer === "json" || viewer === "table" || viewer === "html"
      ? ["rendered", "source"]
      : viewer === "image"
        ? isSvg(file.path)
          ? ["rendered", "source"]
          : ["rendered"]
        : viewer === "text"
          ? ["source"]
          : [];
  return mayHaveDiff(file, worker) && viewer !== "card" && viewer !== "pdf" && viewer !== "media" ? [...base, "changes"] : base;
}

const defaultMode = (viewer: Viewer): Mode => (viewer === "text" || viewer === "html" ? "source" : "rendered");

/** The file's text, read again when the file changes. */
function useText(url: string, enabled: boolean, version: string): { text?: string; truncated: boolean; error?: string } {
  const [state, setState] = useState<{ key: string; text?: string; truncated: boolean; error?: string }>({ key: "", truncated: false });
  const key = `${url}|${version}`;
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    fetch(url)
      .then(async (response) => {
        if (!response.ok) throw new Error(`The file could not be read (${response.status}).`);
        return { text: await response.text(), truncated: response.headers.get("x-tacet-truncated") === "1" };
      })
      .then(
        (read) => current && setState({ key, ...read }),
        (error: Error) => current && setState({ key, truncated: false, error: error.message }),
      );
    return () => {
      current = false;
    };
  }, [url, enabled, key]);
  return state.key === key ? state : { truncated: false };
}

/** The file's diff against where the worker started, when the gateway has one. */
function useDiff(workerId: string, fileId: string, enabled: boolean, version: string): { state: "loading" | "none" | "ready"; diff: string; truncated: boolean } {
  const [read, setRead] = useState<{ key: string; diff?: string; truncated: boolean }>({ key: "", truncated: false });
  const key = `${workerId}|${fileId}|${version}`;
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    api<{ diff: string; truncated: boolean }>("GET", `/workers/${encodeURIComponent(workerId)}/files/${encodeURIComponent(fileId)}/diff`).then(
      (result) => current && setRead({ key, diff: result.diff, truncated: result.truncated }),
      () => current && setRead({ key, truncated: false }),
    );
    return () => {
      current = false;
    };
  }, [workerId, fileId, enabled, key]);
  if (read.key !== key) return { state: "loading", diff: "", truncated: false };
  return read.diff === undefined || read.diff === "" ? { state: "none", diff: "", truncated: false } : { state: "ready", diff: read.diff, truncated: read.truncated };
}

function Lines({ text, language }: { text: string; language?: string }) {
  const body = useMemo(() => highlight(text, language), [text, language]);
  const count = useMemo(() => text.split("\n").length, [text]);
  const numbers = useMemo(() => Array.from({ length: count }, (_, index) => index + 1).join("\n"), [count]);
  return (
    <div className="code-lines">
      <pre className="gutter" aria-hidden="true">
        {numbers}
      </pre>
      <pre className="code" tabIndex={0}>
        <code>{body}</code>
      </pre>
    </div>
  );
}

function Diff({ diff }: { diff: string }) {
  const lines = useMemo(() => diff.replace(/\n$/, "").split("\n"), [diff]);
  return (
    <pre className="diff" tabIndex={0} aria-label="Changes">
      {lines.map((line, index) => {
        const kind = line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ") ? "head" : line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
        return (
          <span key={index} className="diff-line" data-kind={kind}>
            {line || " "}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

function Delimited({ text, tab }: { text: string; tab: boolean }) {
  const { rows, more } = useMemo(() => parseDelimited(text, tab ? "\t" : ",", TABLE_ROWS + 1), [text, tab]);
  if (!rows.length) return <p className="quiet">This file is empty.</p>;
  const [head, ...body] = rows;
  return (
    <>
      <div className="md-scroll" tabIndex={0} role="region" aria-label="Table">
        <table>
          <thead>
            <tr>
              {head!.map((cell, index) => (
                <th key={index} scope="col">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more && <p className="quiet">Showing the first {TABLE_ROWS} rows. Download the file for the rest.</p>}
    </>
  );
}

function Pretty({ text }: { text: string }) {
  const shown = useMemo(() => {
    try {
      return { text: JSON.stringify(JSON.parse(text), null, 2), valid: true };
    } catch {
      return { text, valid: false };
    }
  }, [text]);
  return (
    <>
      {!shown.valid && <p className="quiet">This is not valid JSON, so it is shown as it was written.</p>}
      <Lines text={shown.text} language="json" />
    </>
  );
}

/** The details card: for what has no viewer, what is too large to show, and what is gone. */
function Card({ file, worker, workers, diff, children }: { file: WorkerFile; worker: WorkerInfo; workers: Record<string, WorkerInfo>; diff: ReactNode; children?: ReactNode }) {
  const gone = file.change === "deleted" ? "The worker deleted this file." : !file.available ? "This file is no longer on disk." : file.folder ? "This is a folder with too many new files to list one by one." : undefined;
  return (
    <div className="viewer-card">
      <section className="card">
        <h3>{fileName(file.path)}</h3>
        {gone && <p className="viewer-note">{gone}</p>}
        <dl className="facts">
          <dt>Path</dt>
          <dd className="mono">{file.path}</dd>
          <dt>Kind</dt>
          <dd>{file.kind}</dd>
          <dt>Size</dt>
          <dd>{formatSize(file.size)}</dd>
          <dt>Change</dt>
          <dd>{CHANGE_LABEL[file.change]}</dd>
          <dt>Worker</dt>
          <dd>
            {nameLine(workerName(worker, workers))} · {worker.taskId}
          </dd>
          <dt>Changed</dt>
          <dd>{whenLabel(file.updatedAt)}</dd>
        </dl>
        {children}
      </section>
      {diff}
    </div>
  );
}

function Actions({ worker, file, open }: { worker: WorkerInfo; file: WorkerFile; open?: boolean }) {
  return (
    <div className="viewer-actions">
      {open && (
        <a className="button ghost" href={contentUrl(worker.id, file.id)} target="_blank" rel="noopener noreferrer">
          Open in new tab
        </a>
      )}
      {file.available && !file.folder && (
        <a className="button ghost" href={contentUrl(worker.id, file.id, "download")} download={fileName(file.path)}>
          <Icon name="download" size={16} />
          Download
        </a>
      )}
      <CopyPath path={file.path} />
    </div>
  );
}

function CopyPath({ path }: { path: string }) {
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
      className="ghost"
      onClick={() => {
        try {
          navigator.clipboard.writeText(path).then(
            () => setCopied(true),
            () => {},
          );
        } catch {
          // No clipboard on this page: nothing to do.
        }
      }}
    >
      <Icon name="copy" size={16} />
      {copied ? "Copied" : "Copy path"}
    </button>
  );
}

/** The file itself, in the mode chosen. Remounted for each file, so a mode never carries over. */
function Content({ worker, workers, file, files, mode, diff }: { worker: WorkerInfo; workers: Record<string, WorkerInfo>; file: WorkerFile; files: WorkerFile[]; mode: Mode; diff: ReturnType<typeof useDiff> }) {
  const viewer = viewerFor(file);
  const url = contentUrl(worker.id, file.id);
  const version = `${file.updatedAt}|${file.size}`;
  const textNeeded = ["markdown", "mermaid", "json", "table", "html", "text"].includes(viewer) || (viewer === "image" && isSvg(file.path) && mode === "source");
  const read = useText(url, textNeeded && mode !== "changes" && !(viewer === "html" && mode === "rendered"), version);
  const ext = extensionOf(file.path);

  if (mode === "changes") {
    if (diff.state === "loading") return <p className="quiet">Reading the changes…</p>;
    if (diff.state === "none") return <p className="quiet">The gateway has no changes recorded for this file.</p>;
    return (
      <>
        <Diff diff={diff.diff} />
        {diff.truncated && <p className="quiet">The changes are cut short here.</p>}
      </>
    );
  }

  if (viewer === "card") {
    const showDiff = (file.change === "deleted" || !file.available) && diff.state === "ready" ? <Diff diff={diff.diff} /> : null;
    return (
      <Card file={file} worker={worker} workers={workers} diff={showDiff}>
        <Actions worker={worker} file={file} />
      </Card>
    );
  }
  if (viewer === "pdf") {
    return (
      <Card file={file} worker={worker} workers={workers} diff={null}>
        <Actions worker={worker} file={file} open />
      </Card>
    );
  }
  if (viewer === "image") {
    if (mode === "source") return read.error ? <p className="error">{read.error}</p> : read.text === undefined ? <p className="quiet">Reading the file…</p> : <Lines text={read.text} language="xml" />;
    return (
      <div className="viewer-image">
        <img src={url} alt={file.artifact?.title ?? fileName(file.path)} />
      </div>
    );
  }
  if (viewer === "media") {
    return (
      <div className="viewer-image">
        {isVideo(file.path) ? (
          <video controls src={url} aria-label={fileName(file.path)}>
            <track kind="captions" />
          </video>
        ) : (
          <audio controls src={url} aria-label={fileName(file.path)} />
        )}
      </div>
    );
  }
  if (viewer === "html" && mode === "rendered") {
    // No script runs and nothing loads: the sandbox attribute is empty and the gateway adds its own.
    return <iframe className="viewer-frame" sandbox="" src={contentUrl(worker.id, file.id, "preview")} title={`Preview of ${fileName(file.path)}`} />;
  }

  if (read.error) return <p className="error">{read.error}</p>;
  if (read.text === undefined) return <p className="quiet">Reading the file…</p>;
  const notice = read.truncated ? <p className="quiet">Only the first 2 MB is shown. Download the file for all of it.</p> : null;
  let body: ReactNode;
  if (mode === "source" || viewer === "text") body = <Lines text={read.text} language={ext} />;
  else if (viewer === "markdown") body = <Markdown text={read.text} workerId={worker.id} links={{ from: file, files }} />;
  else if (viewer === "mermaid") body = <Mermaid source={read.text} label={file.artifact?.title ?? fileName(file.path)} />;
  else if (viewer === "json") body = <Pretty text={read.text} />;
  else if (viewer === "table") body = <Delimited text={read.text} tab={ext === "tsv"} />;
  else body = <CodeBlock text={read.text} />;
  return (
    <>
      {notice}
      {body}
    </>
  );
}

/** One file opened: its header, the ways to read it, and its content. */
export function Viewer({ worker, workers, file, files, onDetails }: { worker: WorkerInfo; workers: Record<string, WorkerInfo>; file: WorkerFile; files: WorkerFile[]; onDetails: () => void }) {
  const viewer = viewerFor(file);
  const modes = modesFor(viewer, file, worker);
  const [chosen, setChosen] = useState<Mode>(defaultMode(viewer));
  const mode = modes.includes(chosen) ? chosen : (modes[0] ?? "rendered");
  // The diff of a file that is gone is shown on its card, so it is asked for there too.
  const gone = file.change === "deleted" || !file.available;
  const diff = useDiff(worker.id, file.id, mayHaveDiff(file, worker) && (mode === "changes" || gone), `${file.updatedAt}|${file.size}`);
  return (
    <article className="viewer" aria-label={file.artifact?.title ?? fileName(file.path)}>
      <header className="viewer-head">
        <h3 className="mono">{file.path}</h3>
        <div className="viewer-sub">
          <button className="chip" onClick={onDetails} aria-label={`Show details for ${nameSpoken(workerName(worker, workers))} worker ${worker.id} on ${worker.taskId}`}>
            {nameLine(workerName(worker, workers))} {worker.id} · {worker.taskId}
          </button>
          {worker.command && <span className="chip static mono">{worker.command}</span>}
          <span className="quiet">
            {CHANGE_LABEL[file.change]} · {whenLabel(file.updatedAt)}
          </span>
        </div>
        <div className="viewer-bar">
          {modes.length > 1 && (
            <div className="segmented" role="group" aria-label="How to read this file">
              {modes.map((name) => (
                <button key={name} aria-pressed={mode === name} onClick={() => setChosen(name)}>
                  {name === "rendered" && viewer === "html" ? "Preview" : MODE_LABEL[name]}
                </button>
              ))}
            </div>
          )}
          {viewer !== "card" && viewer !== "pdf" && <Actions worker={worker} file={file} />}
        </div>
      </header>
      <div className="viewer-body">
        <Content worker={worker} workers={workers} file={file} files={files} mode={mode} diff={diff} />
      </div>
    </article>
  );
}
