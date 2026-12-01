/**
 * Where a worker's files are listed: the lists themselves, the inspector's Files, Plan and Reports tabs,
 * the reader beside the list, and the Files screen across all workers.
 */
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { WorkerFile, WorkerInfo, WorkerReport } from "../../src/core/types.ts";
import { CHANGE_LABEL, FILTERS, fileName, filterFiles, folderOf, groupByTask, groupForInspector, whenLabel, type Filter } from "./files.ts";
import { EmptyHint, Icon, phaseOf, StatusDot, STATUS_LABEL } from "./parts.tsx";
import { api } from "./store.ts";
import { nameLine, nameSpoken, workerName } from "./worker-name.ts";

// Markdown, highlighting and the reader are fetched when something first needs them, so the page itself stays small.
const Viewer = lazy(() => import("./viewer.tsx").then((module) => ({ default: module.Viewer })));
const Markdown = lazy(() => import("./markdown.tsx").then((module) => ({ default: module.Markdown })));
const Loading = () => <p className="quiet">Loading…</p>;

/** What the page has been asked to open: by the file's id, or by its path (a chat row only knows the path). */
export interface Reading {
  workerId: string;
  id?: string;
  path?: string;
}

interface Loaded {
  files: WorkerFile[];
  truncated: boolean;
  seq: number;
  failed?: boolean;
}

/**
 * Each worker's file list, read from the gateway. Lists are not part of the event stream: a `worker.files`
 * event only moves the worker's number in `seqs`, and the list is read again, a moment later so a burst is one read.
 */
export function useFileLists(ids: string[], seqs: Record<string, number>): Record<string, Loaded | undefined> {
  const [lists, setLists] = useState<Record<string, Loaded | undefined>>({});
  const have = useRef(lists);
  have.current = lists;
  const wanted = ids.map((id) => `${id}:${seqs[id] ?? 0}`).join("|");
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      for (const id of ids) {
        const seq = seqs[id] ?? 0;
        if (have.current[id]?.seq === seq) continue;
        api<{ files: WorkerFile[]; truncated: boolean }>("GET", `/workers/${encodeURIComponent(id)}/files`).then(
          (result) => current && setLists((now) => ({ ...now, [id]: { files: result.files, truncated: result.truncated, seq } })),
          () => current && setLists((now) => ({ ...now, [id]: { files: now[id]?.files ?? [], truncated: false, seq, failed: true } })),
        );
      }
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [wanted]);
  return lists;
}

/** The size of the change, as the diff reads it. */
function Change({ file }: { file: WorkerFile }) {
  if (file.change === "deleted") return <span className="removed">deleted</span>;
  if (file.added !== null && file.removed !== null && (file.added || file.removed)) {
    return (
      <span>
        <span className="added">+{file.added}</span> <span className="removed">−{file.removed}</span>
      </span>
    );
  }
  return <span>{CHANGE_LABEL[file.change]}</span>;
}

export function FileRow({ file, active, folder = true, onOpen }: { file: WorkerFile; active?: boolean; folder?: boolean; onOpen: (file: WorkerFile) => void }) {
  const sub = file.artifact ? file.path : folder ? folderOf(file.path) : "";
  return (
    <button className="file-row" aria-current={active ? "true" : undefined} onClick={() => onOpen(file)}>
      <span className="file-icon">
        <Icon name="file" size={16} />
      </span>
      <span className="file-main">
        <strong>{file.artifact?.title ?? fileName(file.path)}</strong>
        {sub && <span className="file-folder mono">{sub}</span>}
      </span>
      <span className="file-meta">
        <Change file={file} />
        <span className="file-kind">{file.folder ? "folder" : file.kind}</span>
      </span>
    </button>
  );
}

/** A worker's files in the inspector's four groups. */
export function FileGroups({ files, truncated, current, onOpen }: { files: WorkerFile[]; truncated: boolean; current?: string; onOpen: (file: WorkerFile) => void }) {
  const groups = groupForInspector(files);
  if (!groups.length) return <p className="quiet">This worker has not created or changed any files.</p>;
  return (
    <>
      {groups.map((group) => (
        <section key={group.title} className="file-group">
          <h3 className="label">
            {group.title} <span>{group.files.length}</span>
          </h3>
          <div className="card file-list">
            {group.files.map((file) => (
              <FileRow key={file.id} file={file} active={file.id === current} onOpen={onOpen} />
            ))}
          </div>
        </section>
      ))}
      {truncated && <p className="quiet">This worker changed more files than can be listed; the first 300 are shown.</p>}
    </>
  );
}

const STEP_LABEL: Record<string, string> = { pending: "to do", in_progress: "in progress", completed: "done" };

export function PlanList({ entries }: { entries: Array<{ content: string; status?: string }> | undefined }) {
  if (!entries?.length) return <p className="quiet">This worker has not shared a plan. Not every agent does.</p>;
  return (
    <ul className="card steps">
      {entries.map((entry, index) => (
        <li key={index} data-status={entry.status}>
          <span>{entry.content}</span>
          <span className="step-status">{(entry.status && STEP_LABEL[entry.status]) ?? entry.status ?? ""}</span>
        </li>
      ))}
    </ul>
  );
}

const REPORT_LABEL: Record<WorkerReport["status"], string> = { done: "Done", progress: "Progress", blocked: "Blocked", stopped: "Stopped" };

export function ReportList({ reports }: { reports: WorkerReport[] | undefined }) {
  if (!reports?.length) return <p className="quiet">This worker has not reported yet.</p>;
  return (
    <>
      {[...reports].reverse().map((report, index) => (
        <section key={`${report.at}-${index}`} className="card report">
          <div className="label report-head" data-status={report.status}>
            {REPORT_LABEL[report.status]} <span>{whenLabel(report.at)}</span>
          </div>
          <Suspense fallback={<Loading />}>
            <Markdown text={report.summary} />
          </Suspense>
        </section>
      ))}
    </>
  );
}

export type InspectorTab = "details" | "files" | "plan" | "reports";

/** Details, Files, Plan and Reports. The arrow keys move between them, as in any tab list. */
export function InspectorTabs({ tab, onTab, counts }: { tab: InspectorTab; onTab: (tab: InspectorTab) => void; counts: Record<InspectorTab, number> }) {
  const tabs: Array<[InspectorTab, string]> = [
    ["details", "Details"],
    ["files", "Files"],
    ["plan", "Plan"],
    ["reports", "Reports"],
  ];
  const move = (event: KeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = tabs[(index + step + tabs.length) % tabs.length]![0];
    onTab(next);
    (event.currentTarget.parentElement?.querySelector(`#inspector-tab-${next}`) as HTMLElement | null)?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label="Worker views">
      {tabs.map(([id, label], index) => (
        <button
          key={id}
          id={`inspector-tab-${id}`}
          role="tab"
          aria-selected={tab === id}
          aria-controls="inspector-panel"
          tabIndex={tab === id ? 0 : -1}
          onClick={() => onTab(id)}
          onKeyDown={(event) => move(event, index)}
        >
          {label}
          {counts[id] > 0 && <span className="count">{counts[id]}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * What the inspector shows under Files, Plan and Reports. With a file open, the list narrows to a column
 * and the file is shown beside it.
 */
export function WorkerPanels({
  tab,
  worker,
  list,
  plan,
  reports,
  reading,
  workers,
  onRead,
  onDetails,
}: {
  tab: Exclude<InspectorTab, "details">;
  worker: WorkerInfo;
  list: Loaded | undefined;
  plan: Array<{ content: string; status?: string }> | undefined;
  reports: WorkerReport[] | undefined;
  reading: Reading | undefined;
  /** The page's workers by id, so the reader can name the worker a file came from by its label. */
  workers: Record<string, WorkerInfo>;
  onRead: (file: WorkerFile | null) => void;
  onDetails: () => void;
}) {
  if (tab === "plan")
    return (
      <div className="inspector-body" role="tabpanel" id="inspector-panel" aria-labelledby="inspector-tab-plan">
        <PlanList entries={plan} />
      </div>
    );
  if (tab === "reports")
    return (
      <div className="inspector-body" role="tabpanel" id="inspector-panel" aria-labelledby="inspector-tab-reports">
        <ReportList reports={reports} />
      </div>
    );
  const files = list?.files ?? [];
  const open = reading ? files.find((file) => (reading.id ? file.id === reading.id : file.path === reading.path)) : undefined;
  if (!list) return <div className="inspector-body" role="tabpanel" id="inspector-panel"><p className="quiet">Reading the file list…</p></div>;
  if (!reading)
    return (
      <div className="inspector-body" role="tabpanel" id="inspector-panel" aria-labelledby="inspector-tab-files">
        {list.failed && <p className="error block">The file list could not be read.</p>}
        <FileGroups files={files} truncated={list.truncated} onOpen={onRead} />
      </div>
    );
  return (
    <div className="reader" role="tabpanel" id="inspector-panel" aria-labelledby="inspector-tab-files">
      <div className="reader-list" role="region" aria-label="Files of this worker">
        <button className="ghost reader-back" onClick={() => onRead(null)}>
          All files
        </button>
        <FileGroups files={files} truncated={false} current={open?.id} onOpen={onRead} />
      </div>
      <div className="reader-main">
        {open ? (
          <Suspense fallback={<Loading />}>
            <Viewer key={open.id} worker={worker} workers={workers} file={open} files={files} onDetails={onDetails} />
          </Suspense>
        ) : (
          <p className="quiet">{reading.path ?? "That file"} is not in this worker's list.</p>
        )}
      </div>
    </div>
  );
}

/** Files across all workers: by task, then worker. */
export function FilesScreen({ workers, filesSeq, onOpen, onOpenWorker, onConversation }: { workers: WorkerInfo[]; filesSeq: Record<string, number>; onOpen: (workerId: string, file: WorkerFile) => void; onOpenWorker: (workerId: string) => void; onConversation: () => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [name, setName] = useState("");
  const lists = useFileLists(
    workers.map((worker) => worker.id),
    filesSeq,
  );
  const loaded = workers.every((worker) => lists[worker.id]);
  const shown: Record<string, WorkerFile[]> = {};
  let total = 0;
  for (const worker of workers) {
    shown[worker.id] = filterFiles(lists[worker.id]?.files ?? [], filter, name);
    total += lists[worker.id]?.files.length ?? 0;
  }
  const groups = groupByTask(workers, shown);
  return (
    <div className="page">
      <header className="page-head">
        <h1>Files</h1>
        <p>{!loaded ? "Reading the file lists…" : total === 0 ? "No worker has created or changed a file yet." : `${total} file${total === 1 ? "" : "s"} from your workers. Open one to read it.`}</p>
      </header>
      {loaded && total === 0 && (
        <EmptyHint action="Go to the conversation" onAction={onConversation}>
          Ask the conductor to start a task. Files its workers create or change are listed here, ready to read.
        </EmptyHint>
      )}
      <div className="files-tools">
        <div className="segmented" role="group" aria-label="Show">
          {FILTERS.map(([id, label]) => (
            <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
        <input type="search" value={name} onChange={(event) => setName(event.target.value)} placeholder="Filter by name" aria-label="Filter files by name" />
      </div>
      {loaded && total > 0 && groups.length === 0 && <p className="quiet">Nothing matches.</p>}
      {groups.map((group) => (
        <section key={group.task} className="files-task">
          <h2 className="label">{group.task}</h2>
          {group.workers.map(({ worker, files }) => {
            const who = workerName(worker, workers);
            return (
            <div key={worker.id} className="files-worker">
              <button className="files-worker-head" onClick={() => onOpenWorker(worker.id)} aria-label={`Open ${nameSpoken(who)} worker on ${worker.taskId}`} title={nameLine(who)}>
                <StatusDot phase={phaseOf(worker)} />
                <strong>{who.label ?? who.agent}</strong>
                {who.label && <span className="quiet">{who.agent}</span>}
                {worker.command && <span className="mono quiet">{worker.command}</span>}
                <span className="quiet">{STATUS_LABEL[phaseOf(worker)]}</span>
              </button>
              <div className="card file-list">
                {[...files]
                  .sort((a, b) => Number(Boolean(b.artifact)) - Number(Boolean(a.artifact)) || a.path.localeCompare(b.path))
                  .map((file) => (
                    <FileRow key={file.id} file={file} onOpen={(opened) => onOpen(worker.id, opened)} />
                  ))}
              </div>
            </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
