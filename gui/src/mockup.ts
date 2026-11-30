/**
 * The mockup card's logic with no DOM: which workers and versions a card follows, what state it is in, how a page is
 * fitted into its stage, and what the card has seen arrive. See design/2026-11-27-mockup-card.md.
 */
import type { WorkerFile, WorkerInfo } from "../../src/core/types.js";
import { previewKind } from "./files.js";
import { phaseOf } from "./phase.js";

export type Device = "desktop" | "tablet" | "phone";

/** The size a page is drawn at for each device, before it is scaled to fit. */
export const DEVICES: Record<Device, { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 834, height: 1112 },
  phone: { width: 390, height: 844 },
};

export const DEVICE_LABEL: Record<Device, string> = { desktop: "Desktop", tablet: "Tablet", phone: "Phone" };

/** The worker a card starts at and each worker it was handed to, oldest first. Stops at a worker it does not know, and at a loop. */
export function handoffChain(startId: string, workers: Readonly<Record<string, WorkerInfo>>): WorkerInfo[] {
  const chain: WorkerInfo[] = [];
  const seen = new Set<string>();
  let id: string | undefined = startId;
  while (id && !seen.has(id)) {
    const worker: WorkerInfo | undefined = workers[id];
    if (!worker) break;
    seen.add(id);
    chain.push(worker);
    id = worker.handedTo;
  }
  return chain;
}

/** One HTML file a worker declared, as the card numbers it. */
export interface Version {
  /** v1, v2 and so on. */
  n: number;
  /** Names the file across workers: file ids are only unique within a worker. */
  key: string;
  workerId: string;
  file: WorkerFile;
}

export const versionKey = (workerId: string, fileId: string): string => `${workerId}/${fileId}`;

/**
 * The files a card shows as versions, across every worker in its chain: declared as artifacts, HTML, not deleted.
 * `known` is the order the card has already numbered them in. A file keeps its place when it is declared again under the same
 * name, which moves its `updatedAt`; files it has not seen come after, oldest first. A file that can no longer be read keeps its number.
 */
export function versionsOf(chain: readonly WorkerInfo[], lists: Readonly<Record<string, { files: WorkerFile[] } | undefined>>, known: readonly string[] = []): Version[] {
  const found: Array<Omit<Version, "n">> = [];
  for (const worker of chain) {
    for (const file of lists[worker.id]?.files ?? []) {
      if (file.artifact && previewKind(file.path) === "html" && file.change !== "deleted") found.push({ key: versionKey(worker.id, file.id), workerId: worker.id, file });
    }
  }
  const rank = (key: string) => {
    const at = known.indexOf(key);
    return at < 0 ? Number.POSITIVE_INFINITY : at;
  };
  const time = (file: WorkerFile) => Date.parse(file.updatedAt) || 0;
  return found
    .map((version, index) => ({ version, index }))
    .sort((a, b) => rank(a.version.key) - rank(b.version.key) || time(a.version.file) - time(b.version.file) || a.index - b.index)
    .map(({ version }, index) => ({ ...version, n: index + 1 }));
}

/** The version a card shows: the one picked, or else the one changed most recently. */
export function shownVersion(versions: readonly Version[], pickedKey: string | undefined): Version | undefined {
  const picked = pickedKey ? versions.find((version) => version.key === pickedKey) : undefined;
  if (picked) return picked;
  let latest: Version | undefined;
  for (const version of versions) {
    if (!latest || (Date.parse(version.file.updatedAt) || 0) >= (Date.parse(latest.file.updatedAt) || 0)) latest = version;
  }
  return latest;
}

/** What names a mounted frame. A file declared again keeps its id but moves `updatedAt`, so the frame is remounted and shows the new content. */
export const frameKey = (workerId: string, file: Pick<WorkerFile, "id" | "updatedAt">): string => `${workerId}/${file.id}@${file.updatedAt}`;

/** The version switch: nothing for one version, buttons up to six, a list beyond. */
export const versionSwitch = (count: number): "none" | "buttons" | "select" => (count < 2 ? "none" : count > 6 ? "select" : "buttons");

export type CardKind = "building" | "waiting" | "ready" | "revising" | "none" | "cant";

/** The latest `updatedAt` among the versions, in milliseconds. */
const latestAt = (versions: readonly Version[]): number => Math.max(...versions.map((version) => Date.parse(version.file.updatedAt) || 0));

/**
 * Which row of the design's table a card is in. The newest worker of the chain drives it. `refused` is true when the gateway
 * would not give the shown version's page.
 */
export function cardKind(input: { chain: readonly WorkerInfo[]; versions: readonly Version[]; shown?: Version; refused?: boolean }): CardKind {
  const { chain, versions, shown, refused } = input;
  const newest = chain.at(-1);
  const phase = newest ? phaseOf(newest) : undefined;
  const busy = phase === "working" || phase === "waiting";
  if (versions.length === 0) return !newest || !busy ? "none" : phase === "waiting" ? "waiting" : "building";
  if (shown && (!shown.file.available || refused)) return "cant";
  if (!newest || !busy) return "ready";
  const latest = latestAt(versions);
  const reported = newest.lastReport ? Date.parse(newest.lastReport.at) > latest : false;
  // A worker that took the mockup over has no report yet, but it started after the version it carries on from.
  const started = Date.parse(newest.startedAt) > latest;
  return reported || started ? "revising" : "ready";
}

/** True while the newest worker is waiting on the person. */
export const isWaiting = (chain: readonly WorkerInfo[]): boolean => {
  const newest = chain.at(-1);
  return newest !== undefined && phaseOf(newest) === "waiting";
};

/** The words in the strip over the stage, or nothing when the state has no strip. `doing` is the worker's `doingNow` line. */
export function stripText(kind: CardKind, waiting: boolean, doing: string): string | undefined {
  if (kind === "waiting" || (kind === "revising" && waiting)) return "Waiting for your answer";
  if (kind === "building") return doing;
  if (kind === "revising") return `Revising: ${doing}`;
  return undefined;
}

/** What the strip's clock counts from: the revision's turn start, else the worker's start, or for a first build the first worker's start. */
export function stripSince(kind: CardKind, chain: readonly WorkerInfo[], turnStarts: Readonly<Record<string, string>>): string | undefined {
  if (kind === "building" || kind === "waiting") return chain[0]?.startedAt;
  const newest = chain.at(-1);
  return newest ? (turnStarts[newest.id] ?? newest.startedAt) : undefined;
}

/** `m:ss`, and `h:mm:ss` from an hour. */
export function formatClock(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const s = String(total % 60).padStart(2, "0");
  if (total < 3600) return `${Math.floor(total / 60)}:${s}`;
  return `${Math.floor(total / 3600)}:${String(Math.floor((total % 3600) / 60)).padStart(2, "0")}:${s}`;
}

/** The time since `since` (an ISO time), as the strip shows it. */
export const elapsed = (since: string | undefined, now: number): string => formatClock(since ? (now - Date.parse(since)) / 1000 : 0);

export interface Box {
  width: number;
  height: number;
}

/** Where a page goes in its stage: the size it is laid out at, how much that is scaled down, and its top left corner in the stage. */
export interface Fit {
  scale: number;
  width: number;
  height: number;
  x: number;
  y: number;
}

/** The room the whole 390 by 844 phone screen gets, less this much all round. */
const PHONE_MARGIN = 12;
/** Full-window: the room left either side of a page. */
const SIDE = 24;
/** A card stage narrower than this fits a phone to its width rather than showing its whole screen. */
const NARROW_STAGE = 480;
/** Where a natural page is drawn at most, in the full-window view. */
const NATURAL_MAX = 1280;

/**
 * How a page is fitted. A device draws at its own width and is scaled down to fit, never up. A phone shows its whole screen,
 * except in a card on a stage narrower than 480 px, where it is fitted to the width and scrolls.
 * With no device (HTML that is not a mockup) the page is laid out at the stage's own width and not scaled.
 * `scrollbar` is how wide the browser draws a scrollbar. A device's frame is that much wider, so a page that scrolls down
 * still gets the device's full width; without it a page made 1280 px wide would scroll sideways too.
 */
export function fitFrame(box: Box, device: Device | undefined, mode: "card" | "full", scrollbar = 0): Fit {
  const room = { width: Math.max(0, box.width), height: Math.max(0, box.height) };
  if (device === undefined) {
    if (mode === "card") return { scale: 1, width: room.width, height: room.height, x: 0, y: 0 };
    const width = Math.min(Math.max(0, room.width - SIDE * 2), NATURAL_MAX);
    return { scale: 1, width, height: Math.max(0, room.height - SIDE), x: (room.width - width) / 2, y: SIDE };
  }
  const size = { width: DEVICES[device].width + Math.max(0, scrollbar), height: DEVICES[device].height };
  if (device === "phone" && mode === "card" && room.width < NARROW_STAGE) {
    // On a narrow stage the whole screen would be tiny (about 0.37 of its size in a phone window), so the phone is fitted to the
    // width and anchored at the top, and its page scrolls inside it as a desktop or tablet does.
    const scale = Math.min(1, Math.max(0, room.width - PHONE_MARGIN * 2) / size.width);
    return { scale, width: size.width, height: scale > 0 ? (room.height - PHONE_MARGIN) / scale : size.height, x: (room.width - size.width * scale) / 2, y: PHONE_MARGIN };
  }
  if (device === "phone") {
    const scale = Math.min(1, Math.max(0, room.height - PHONE_MARGIN * 2) / size.height, Math.max(0, room.width - PHONE_MARGIN * 2) / size.width);
    return { scale, width: size.width, height: size.height, x: (room.width - size.width * scale) / 2, y: (room.height - size.height * scale) / 2 };
  }
  const gap = mode === "full" ? SIDE * 2 : 0;
  const scale = Math.min(1, Math.max(0, room.width - gap) / size.width);
  const y = mode === "full" ? SIDE : 0;
  return {
    scale,
    width: size.width,
    // The page fills the stage and scrolls inside it.
    height: scale > 0 ? (room.height - y) / scale : size.height,
    x: mode === "full" ? (room.width - size.width * scale) / 2 : 0,
    y,
  };
}

/** The gateway's refusal as a sentence the person can read, never the JSON it came in. */
export function refusalSentence(body: string | undefined, status: number): string {
  let reason = "";
  try {
    const parsed = body ? (JSON.parse(body) as { error?: unknown }) : undefined;
    if (typeof parsed?.error === "string") reason = parsed.error.trim();
  } catch {
    // Not JSON: the status below says enough.
  }
  if (!reason) return `The gateway could not give this page (it answered ${status}).`;
  const sentence = reason[0]!.toUpperCase() + reason.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

export const UNAVAILABLE_TEXT = "This file is no longer on disk, and no copy was kept.";

/** A frame that loads a second time went somewhere else; it is put back this many times in a row, and then left alone. */
export const MAX_REMOUNTS = 3;

/** What to do when a mounted frame fires `load`: `loads` counts this one, and `remounts` those already done in a row. */
export function loadAction(loads: number, remounts: number): "page" | "remount" | "leave" {
  if (loads <= 1) return "page";
  return remounts < MAX_REMOUNTS ? "remount" : "leave";
}

/** What a card has seen of its versions and states, so a reveal, a pulse or an announcement happens once and only for what is new. */
export interface Tracking {
  /** Each version's `updatedAt` when it was last seen. */
  seen: Record<string, string>;
  /** The workers whose file list has been read. What it held then is the baseline, and is no arrival. */
  settled: string[];
  /** Version keys in the order they were first seen, so numbers hold. */
  order: string[];
  kind?: CardKind;
  /** The latest version to arrive, or have its content replaced, after the card was showing. */
  arrival?: { key: string; frame: string; n: number; id: number };
  /** The latest thing to announce, with a number that moves each time so the same words are heard again. */
  said?: { what: "first" | "version" | "none"; n: number; id: number };
}

export const NOTHING_SEEN: Tracking = { seen: {}, settled: [], order: [] };

/**
 * Moves what the card has seen forward by one render. Arrivals count only when `ready` is true (the stream has replayed) and
 * only for a worker whose list was read before: a page opened later shows finished mockups as they are. Returns `prev` itself when nothing moved.
 */
export function advance(prev: Tracking, input: { versions: readonly Version[]; loaded: readonly string[]; ready: boolean; kind: CardKind }): Tracking {
  const newlySettled = input.loaded.filter((id) => !prev.settled.includes(id));
  const seen = { ...prev.seen };
  let moved = newlySettled.length > 0;
  const fresh: Version[] = [];
  for (const version of input.versions) {
    const at = version.file.updatedAt;
    if (seen[version.key] === at) continue;
    seen[version.key] = at;
    moved = true;
    if (input.ready && prev.settled.includes(version.workerId)) fresh.push(version);
  }
  const order = [...prev.order];
  for (const version of [...input.versions].sort((a, b) => a.n - b.n)) {
    if (!order.includes(version.key)) {
      order.push(version.key);
      moved = true;
    }
  }
  let arrival = prev.arrival;
  let said = prev.said;
  if (fresh.length) {
    const version = fresh.reduce((best, now) => ((Date.parse(now.file.updatedAt) || 0) >= (Date.parse(best.file.updatedAt) || 0) ? now : best));
    arrival = { key: version.key, frame: frameKey(version.workerId, version.file), n: version.n, id: (prev.arrival?.id ?? 0) + 1 };
    said = { what: prev.order.length === 0 ? "first" : "version", n: version.n, id: (prev.said?.id ?? 0) + 1 };
  } else if (input.kind === "none" && prev.kind !== undefined && prev.kind !== "none" && input.ready) {
    said = { what: "none", n: 0, id: (prev.said?.id ?? 0) + 1 };
  }
  if (!moved && input.kind === prev.kind && arrival === prev.arrival && said === prev.said) return prev;
  return { seen, settled: newlySettled.length ? [...prev.settled, ...newlySettled] : prev.settled, order, kind: input.kind, arrival, said };
}

/** The sentence the live region announces. */
export function announcement(said: NonNullable<Tracking["said"]>, title: string): string {
  if (said.what === "first") return `${title} mockup is ready`;
  if (said.what === "version") return `Version ${said.n} of ${title} is ready`;
  return `No mockup came back for ${title}`;
}
