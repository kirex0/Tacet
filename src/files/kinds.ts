import { extname } from "node:path";
import type { FileKind } from "../core/types.js";

/**
 * Extension first, because it is cheap and what the human expects; a sniff of the start of the file
 * decides only for names Tacet does not know. `binary` is whether the bytes are text a person could read.
 */
const TEXT = (kind: FileKind, exts: string[]): Array<[string, { kind: FileKind; binary: boolean }]> => exts.map((e) => [e, { kind, binary: false }]);
const BYTES = (kind: FileKind, exts: string[]): Array<[string, { kind: FileKind; binary: boolean }]> => exts.map((e) => [e, { kind, binary: true }]);

const KNOWN = new Map([
  ...TEXT("document", ["md", "markdown", "mdx", "txt", "rst", "adoc", "html", "htm"]),
  ...BYTES("document", ["pdf", "docx"]),
  ...TEXT("diagram", ["mmd", "mermaid", "puml", "drawio", "dot", "svg"]),
  ...BYTES("image", ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"]),
  ...TEXT("data", ["json", "jsonl", "csv", "tsv", "yaml", "yml", "toml", "xml", "ipynb"]),
  ...BYTES("media", ["mp3", "wav", "ogg", "mp4", "webm", "mov"]),
]);

const extensionOf = (path: string) => extname(path).slice(1).toLowerCase();

/** How a file is shown. `head` is the first bytes of the file, at most 8 KB of which are looked at. */
export function fileKind(path: string, head?: Uint8Array): { kind: FileKind; binary: boolean } {
  const known = KNOWN.get(extensionOf(path));
  if (known) return { ...known };
  // A NUL byte does not occur in text; every binary format of any size has one near its start.
  const binary = head !== undefined && head.subarray(0, 8192).includes(0);
  return binary ? { kind: "other", binary: true } : { kind: "code", binary: false };
}

const SERVED: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

/**
 * What a response says its bytes are. A fixed table, never what the file claims: text of every kind,
 * HTML and scripts included, goes out as plain text so nothing a worker wrote can run in the page.
 * `inline: false` means the response is an attachment.
 */
export function contentTypeOf(path: string, binary: boolean): { type: string; inline: boolean } {
  const served = SERVED[extensionOf(path)];
  // An SVG is text, but it is also the one text format shown through an <img>, which needs its own type.
  if (served && (binary || extensionOf(path) === "svg")) return { type: served, inline: true };
  if (!binary) return { type: "text/plain; charset=utf-8", inline: true };
  return { type: "application/octet-stream", inline: false };
}
