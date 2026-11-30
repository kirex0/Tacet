/**
 * What the file viewer decides, with no DOM: which viewer a file gets, how lists are filtered and grouped,
 * what a link inside a Markdown file may do, and how to reach a file's content.
 */
import type { WorkerFile, WorkerInfo } from "../../src/core/types.ts";

export type Viewer = "markdown" | "mermaid" | "image" | "text" | "json" | "table" | "html" | "media" | "pdf" | "card";

/** The fields the viewer choice needs, so a chat block can ask without a full row. */
export type Viewable = Pick<WorkerFile, "path" | "kind" | "binary" | "size" | "available" | "change"> & { folder?: boolean };

/** The gateway cuts inline text at 2 MB; past that a file gets the details card and a download. */
export const TEXT_LIMIT = 2 * 1024 * 1024;

export const extensionOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};
export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1) || path;
export const folderOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

const MARKDOWN = new Set(["md", "markdown", "mdx"]);
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg"]);
const MEDIA = new Set(["mp3", "wav", "ogg", "mp4", "webm", "mov"]);
const VIDEO = new Set(["mp4", "webm", "mov"]);
/** Listed and downloadable, not rendered. */
const CARD_ONLY = new Set(["docx", "ipynb", "drawio"]);

export const isVideo = (path: string): boolean => VIDEO.has(extensionOf(path));
export const isSvg = (path: string): boolean => extensionOf(path) === "svg";

export function viewerFor(file: Viewable): Viewer {
  if (file.folder || file.change === "deleted" || !file.available) return "card";
  const ext = extensionOf(file.path);
  if (CARD_ONLY.has(ext)) return "card";
  if (ext === "pdf") return "pdf";
  if (IMAGE.has(ext)) return "image";
  if (MEDIA.has(ext)) return "media";
  if (file.binary) return "card";
  if (file.size !== null && file.size > TEXT_LIMIT) return "card";
  if (MARKDOWN.has(ext)) return "markdown";
  if (ext === "mmd" || ext === "mermaid") return "mermaid";
  if (ext === "json") return "json";
  if (ext === "csv" || ext === "tsv") return "table";
  if (ext === "html" || ext === "htm") return "html";
  // Any other text, whatever its kind.
  return file.kind === "other" ? "card" : "text";
}

export type Filter = "all" | "artifacts" | "documents" | "visuals" | "code";

export const FILTERS: Array<[Filter, string]> = [
  ["all", "All"],
  ["artifacts", "Artifacts"],
  ["documents", "Documents"],
  ["visuals", "Diagrams and images"],
  ["code", "Code"],
];

export function filterFiles(files: WorkerFile[], filter: Filter, name: string): WorkerFile[] {
  const needle = name.trim().toLowerCase();
  return files.filter((file) => {
    if (filter === "artifacts" && !file.artifact) return false;
    if (filter === "documents" && file.kind !== "document") return false;
    if (filter === "visuals" && file.kind !== "diagram" && file.kind !== "image") return false;
    if (filter === "code" && file.kind !== "code" && file.kind !== "data") return false;
    return !needle || file.path.toLowerCase().includes(needle) || (file.artifact?.title.toLowerCase().includes(needle) ?? false);
  });
}

const byPath = (a: WorkerFile, b: WorkerFile) => a.path.localeCompare(b.path);

export function groupForInspector(files: WorkerFile[]): Array<{ title: string; files: WorkerFile[] }> {
  const groups: Array<{ title: string; files: WorkerFile[] }> = [
    { title: "Artifacts", files: files.filter((f) => f.artifact) },
    { title: "Documents and diagrams", files: files.filter((f) => !f.artifact && (f.kind === "document" || f.kind === "diagram" || f.kind === "image")) },
    { title: "Code and data", files: files.filter((f) => !f.artifact && (f.kind === "code" || f.kind === "data")) },
    { title: "Other", files: files.filter((f) => !f.artifact && (f.kind === "media" || f.kind === "other")) },
  ];
  return groups.filter((g) => g.files.length).map((g) => ({ ...g, files: [...g.files].sort(byPath) }));
}

/** Tasks newest first, as the side list shows them; workers in the order they started. Workers with no files are left out. */
export function groupByTask(workers: WorkerInfo[], lists: Record<string, WorkerFile[]>): Array<{ task: string; workers: Array<{ worker: WorkerInfo; files: WorkerFile[] }> }> {
  const tasks = new Map<string, Array<{ worker: WorkerInfo; files: WorkerFile[] }>>();
  for (const worker of workers) {
    const files = lists[worker.id] ?? [];
    if (!files.length) continue;
    tasks.set(worker.taskId, [...(tasks.get(worker.taskId) ?? []), { worker, files }]);
  }
  return [...tasks.entries()].reverse().map(([task, list]) => ({ task, workers: list }));
}

/** Resolves "./a/../b" against a folder. Undefined when it climbs above the root of the folder's tree. */
function join(folder: string, link: string): string | undefined {
  const drive = /^[a-z]:(?=\/|$)/i.exec(folder)?.[0];
  const root = drive ? [drive] : [];
  const out = link.startsWith("/") ? [...root] : [...root, ...folder.slice(drive?.length ?? 0).split("/").filter(Boolean)];
  for (const part of link.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length <= root.length) return undefined;
      out.pop();
    } else out.push(part);
  }
  const path = out.join("/");
  return folder.startsWith("/") ? `/${path}` : path;
}

/** An http(s) link as it may be opened, or nothing. */
export function externalLink(href: string): { type: "external"; url: string } | { type: "none" } {
  const text = href.trim();
  if (!/^https?:\/\//i.test(text)) return { type: "none" };
  try {
    return new URL(text).hostname ? { type: "external", url: text } : { type: "none" };
  } catch {
    return { type: "none" };
  }
}

/**
 * What a link or image in a Markdown file may do. Only http(s) leaves the page, and a relative path
 * counts only when it is a file in the same worker's list. Everything else, including every other scheme, is nothing.
 */
export function resolveLink(href: string, from: WorkerFile, files: WorkerFile[]): { type: "external"; url: string } | { type: "file"; file: WorkerFile } | { type: "none" } {
  const text = href.trim();
  if (!text || text.startsWith("#")) return { type: "none" };
  if (/^https?:\/\//i.test(text)) return externalLink(text);
  // Any other scheme (javascript:, data:, file:) and protocol-relative links.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith("//") || text.includes("\\")) return { type: "none" };
  const bare = text.replace(/[?#].*$/, "");
  let decoded = bare;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    return { type: "none" };
  }
  if (!decoded) return { type: "none" };
  const folder = folderOf(from.path);
  const resolved = join(folder, decoded);
  if (resolved === undefined || !resolved) return { type: "none" };
  const found = files.find((f) => f.path === resolved);
  return found ? { type: "file", file: found } : { type: "none" };
}

export const contentUrl = (workerId: string, fileId: string, query?: "download" | "preview"): string =>
  `/v1/workers/${encodeURIComponent(workerId)}/files/${encodeURIComponent(fileId)}${query ? `?${query}=1` : ""}`;

/** Rows of a CSV or TSV, with quoted fields. Stops after `max` rows and says there was more. */
export function parseDelimited(text: string, delimiter: string, max: number): { rows: string[][]; more: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let started = false;
  const endRow = () => {
    row.push(field);
    rows.push(row);
    row = [];
    field = "";
    started = false;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
      started = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
      started = true;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRow();
      if (rows.length >= max) return { rows, more: i < text.length - 1 && text.slice(i + 1).trim() !== "" };
    } else {
      field += char;
      started = true;
    }
  }
  if (started || field) endRow();
  return { rows, more: false };
}

export function formatSize(bytes: number | null): string {
  if (bytes === null) return "unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A time as the person reads it: the clock today, the date and clock otherwise. */
export function whenLabel(at: string, now = Date.now()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const clock = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return now - date.getTime() < 12 * 3_600_000 && new Date(now).toDateString() === date.toDateString() ? clock : `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${clock}`;
}

export const CHANGE_LABEL = { created: "new", modified: "modified", deleted: "deleted" } as const;

/** For the chat: the viewer a file would get, from what a block knows of it. */
export const previewKind = (path: string): "image" | "diagram" | "html" | undefined => {
  const ext = extensionOf(path);
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"].includes(ext)) return "image";
  if (ext === "html" || ext === "htm") return "html";
  return ext === "mmd" || ext === "mermaid" ? "diagram" : undefined;
};
