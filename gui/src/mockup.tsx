/**
 * The mockup card and the pieces it shares with HTML artifact cards: the page frame, the version and device switches, and the
 * full-window view. What decides things lives in mockup.ts; this file only draws it. See design/2026-11-27-mockup-card.md.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type AnimationEvent, type CSSProperties, type ReactNode } from "react";
import type { ChatBlock, WorkerInfo } from "../../src/core/types.ts";
import { doingNow } from "./dashboard.ts";
import { contentUrl } from "./files.ts";
import { useFileLists } from "./files.tsx";
import {
  advance,
  announcement,
  cardKind,
  DEVICE_LABEL,
  DEVICES,
  elapsed,
  fitFrame,
  frameKey,
  handoffChain,
  isWaiting,
  loadAction,
  NOTHING_SEEN,
  refusalSentence,
  shownVersion,
  stripSince,
  stripText,
  UNAVAILABLE_TEXT,
  versionsOf,
  versionSwitch,
  type Box,
  type Device,
} from "./mockup.ts";
import { Icon, Tile } from "./parts.tsx";
import { workerName } from "./worker-name.ts";
import { MotionContext } from "./scene.tsx";
import type { Step } from "./steps.ts";

type BlockOf<T extends ChatBlock["type"]> = Extract<ChatBlock, { type: T }>;

type OpenFile = (workerId: string, file: { id?: string; path?: string }) => void;

/** What the card reads from the page's state, besides the workers. */
export interface MockupLive {
  plans: Record<string, Array<{ content: string; status?: string }>>;
  tools: Record<string, Step[]>;
  filesSeq: Record<string, number>;
  turnStarts: Record<string, string>;
  /** True once the stream has replayed history: nothing is revealed before. */
  ready: boolean;
}

const DEVICE_ORDER: Device[] = ["desktop", "tablet", "phone"];
const NOTE_MS = 3000;
/** A frame that stays quiet this long is no longer "reloading in a row". */
const CALM_MS = 5000;

/** The time now, moved on each second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
    };
  }, [active]);
  return now;
}

/** The wireframe, drawn a region per beat. Wide serves desktop and tablet, narrow serves phone. */
const WIDE = (
  <svg viewBox="0 0 640 400" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <g className="beat b1">
      <rect className="f" x="40" y="30" width="560" height="340" rx="10" />
      <rect className="r" pathLength="1" x="40" y="30" width="560" height="340" rx="10" />
      <rect className="f" x="40" y="30" width="560" height="36" rx="10" />
      <path className="r" pathLength="1" d="M40 66H600" />
    </g>
    <g className="beat b2">
      <path className="r" pathLength="1" d="M168 66V370" />
      <rect className="a" pathLength="1" x="56" y="84" width="96" height="18" rx="5" />
      <rect className="f" x="56" y="114" width="80" height="10" rx="5" />
      <rect className="f" x="56" y="136" width="88" height="10" rx="5" />
      <rect className="f" x="56" y="158" width="70" height="10" rx="5" />
    </g>
    <g className="beat b3">
      <rect className="f" x="196" y="88" width="150" height="18" rx="5" />
      <rect className="f" x="196" y="116" width="230" height="9" rx="4.5" />
      <circle className="r" pathLength="1" cx="214" cy="160" r="18" />
      <rect className="f" x="244" y="155" width="80" height="9" rx="4.5" />
    </g>
    <g className="beat b4">
      <rect className="r" pathLength="1" x="196" y="200" width="240" height="26" rx="6" />
      <rect className="r" pathLength="1" x="196" y="246" width="240" height="26" rx="6" />
      <rect className="a" pathLength="1" x="196" y="296" width="92" height="30" rx="7" />
    </g>
  </svg>
);

const NARROW = (
  <svg viewBox="0 0 640 400" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <g className="beat b1">
      <rect className="f" x="225" y="20" width="190" height="360" rx="22" />
      <rect className="r" pathLength="1" x="225" y="20" width="190" height="360" rx="22" />
      <path className="r" pathLength="1" d="M225 62H415" />
    </g>
    <g className="beat b2">
      <rect className="a" pathLength="1" x="241" y="76" width="54" height="16" rx="5" />
      <rect className="f" x="301" y="78" width="46" height="12" rx="5" />
      <rect className="f" x="353" y="78" width="46" height="12" rx="5" />
    </g>
    <g className="beat b3">
      <rect className="f" x="241" y="112" width="100" height="16" rx="5" />
      <rect className="f" x="241" y="136" width="150" height="8" rx="4" />
      <circle className="r" pathLength="1" cx="257" cy="174" r="15" />
    </g>
    <g className="beat b4">
      <rect className="r" pathLength="1" x="241" y="208" width="158" height="24" rx="6" />
      <rect className="r" pathLength="1" x="241" y="246" width="158" height="24" rx="6" />
      <rect className="a" pathLength="1" x="241" y="290" width="158" height="30" rx="7" />
    </g>
  </svg>
);

/** The drawing. `still` shows the whole wireframe without moving: while the worker waits, and under a reveal. */
export function Sketch({ device, still = false }: { device: Device; still?: boolean }) {
  return (
    <div className="mockup-sketch" data-still={still ? "" : undefined} aria-hidden="true">
      {device === "phone" ? NARROW : WIDE}
    </div>
  );
}

/** A short notice that fills the stage: nothing came back, or the page cannot be shown. */
function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mockup-notice">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/**
 * A page from a worker's file in a sandboxed frame, drawn at its device's width and scaled to fit its parent. With no device it is
 * laid out at the parent's width and not scaled. Its parent gives it a size; `name` says which page this is, and the caller keys it on that,
 * so a page replaced under the same file id (a new `updatedAt`) is mounted again and shows the new content.
 */
let measuredScrollbar: number | undefined;
/** How wide this browser draws a scrollbar: 0 where they float over the page. Measured once. */
function scrollbarWidth(): number {
  if (measuredScrollbar !== undefined) return measuredScrollbar;
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll";
  document.body.appendChild(probe);
  measuredScrollbar = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return measuredScrollbar;
}

export function PageFrame({
  name,
  workerId,
  fileId,
  title,
  device,
  mode,
  reveal = false,
  cover,
  onRefused,
}: {
  name: string;
  workerId: string;
  fileId: string;
  title: string;
  device?: Device;
  mode: "card" | "full";
  /** The page has just arrived: it comes up over `cover` instead of the shimmer. */
  reveal?: boolean;
  cover?: ReactNode;
  /** Told, once the gateway has answered, why it would not give the page; undefined when it did. */
  onRefused?: (name: string, text: string | undefined) => void;
}) {
  const { motion } = useContext(MotionContext);
  const url = contentUrl(workerId, fileId, "preview");
  const root = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box>();
  const [check, setCheck] = useState<{ ok: true } | { ok: false; text: string }>();
  const [loaded, setLoaded] = useState(false);
  const [first, setFirst] = useState(false);
  const [covered, setCovered] = useState(true);
  const [mount, setMount] = useState(0);
  const [note, setNote] = useState(false);
  const loads = useRef(0);
  const remounts = useRef(0);
  const calm = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const gone = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tell = useRef(onRefused);
  tell.current = onRefused;

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = (width: number, height: number) => setBox((now) => (now && now.width === width && now.height === height ? now : { width, height }));
    measure(element.clientWidth, element.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver((entries) => {
      const size = entries[0]?.contentRect;
      if (size) measure(Math.round(size.width), Math.round(size.height));
    });
    watch.observe(element);
    return () => {
      watch.disconnect();
    };
  }, []);

  // The gateway answers a bad file with JSON, which a frame would show as raw text. Ask first, and say it in words.
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal }).then(
      async (response) => {
        if (response.ok) {
          response.body?.cancel().catch(() => {});
          if (current) setCheck({ ok: true });
          return;
        }
        const body = await response.text().catch(() => undefined);
        if (current) setCheck({ ok: false, text: refusalSentence(body, response.status) });
      },
      () => {
        if (current) setCheck({ ok: false, text: "The gateway could not be reached." });
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [url]);

  const refusal = check && !check.ok ? check.text : undefined;
  useEffect(() => {
    tell.current?.(name, refusal);
  }, [name, refusal]);

  useEffect(
    () => () => {
      clearTimeout(calm.current);
      clearTimeout(gone.current);
    },
    [],
  );

  // The first load is the page. A later one means a link took the frame somewhere else, so it is put back.
  const onLoad = () => {
    loads.current += 1;
    clearTimeout(calm.current);
    const action = loadAction(loads.current, remounts.current);
    if (action === "page") {
      setLoaded(true);
      setFirst(true);
      calm.current = setTimeout(() => {
        remounts.current = 0;
      }, CALM_MS);
    } else if (action === "remount") {
      remounts.current += 1;
      loads.current = 0;
      setLoaded(false);
      setMount((now) => now + 1);
      setNote(true);
      clearTimeout(gone.current);
      gone.current = setTimeout(() => setNote(false), NOTE_MS);
    }
  };

  const fit = box ? fitFrame(box, device, mode, scrollbarWidth()) : undefined;
  const style = fit ? ({ width: fit.width, height: fit.height, left: fit.x, top: fit.y, transform: `scale(${fit.scale})`, "--fit": `scale(${fit.scale})` } as CSSProperties) : undefined;
  const fading = reveal && motion !== "off" && covered && cover;
  return (
    <div ref={root} className="mockup-page" data-motion={motion} data-device={device} data-mode={mode} data-reveal={reveal ? (first ? "run" : "wait") : undefined}>
      {refusal !== undefined ? (
        <Notice title={device ? "This mockup can't be shown" : "This page can't be shown"}>
          <span>{refusal}</span>
        </Notice>
      ) : (
        <>
          {check?.ok && style && <iframe key={mount} className="mockup-frame" sandbox="" src={url} title={`Preview of ${title}`} style={style} onLoad={onLoad} />}
          {!loaded && !fading && <div className="mockup-shimmer" aria-hidden="true" />}
          {fading && (
            <div
              className="mockup-cover"
              aria-hidden="true"
              onAnimationEnd={(event: AnimationEvent) => {
                if (event.target === event.currentTarget) setCovered(false);
              }}
            >
              {cover}
            </div>
          )}
          {note && (
            <p className="mockup-note" role="status">
              Links in a mockup don't go anywhere.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Version buttons up to six, a list beyond. `pulse` names the one that has just arrived while another is shown. */
function VersionSwitch({ versions, shownKey, pulse, onPick }: { versions: Array<{ key: string; n: number }>; shownKey: string; pulse?: string; onPick: (key: string) => void }) {
  const how = versionSwitch(versions.length);
  if (how === "none") return null;
  if (how === "select") {
    return (
      <select className="mockup-select" aria-label="Version" value={shownKey} onChange={(event) => onPick(event.target.value)}>
        {versions.map((version) => (
          <option key={version.key} value={version.key}>
            Version {version.n}
          </option>
        ))}
      </select>
    );
  }
  return (
    <div className="segmented" role="group" aria-label="Version">
      {versions.map((version) => (
        <button key={version.key} className={version.key === pulse ? "mockup-new" : undefined} aria-pressed={version.key === shownKey} aria-label={`Version ${version.n}`} onClick={() => onPick(version.key)}>
          v{version.n}
        </button>
      ))}
    </div>
  );
}

function DeviceSwitch({ device, onDevice }: { device: Device; onDevice: (device: Device) => void }) {
  return (
    <div className="segmented" role="group" aria-label="Screen size">
      {DEVICE_ORDER.map((name) => (
        <button key={name} aria-pressed={device === name} aria-label={DEVICE_LABEL[name]} title={`${DEVICE_LABEL[name]}, ${DEVICES[name].width} px wide`} onClick={() => onDevice(name)}>
          <Icon name={name} size={16} />
        </button>
      ))}
    </div>
  );
}

/** What Expand needs: where the stage is for the grow, which button to give focus back to, and whether the view is open. */
export function useExpand() {
  const [from, setFrom] = useState<DOMRect | null | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const was = useRef(false);
  const restore = useRef(true);
  const open = from !== undefined;
  useEffect(() => {
    if (was.current && !open && restore.current) button.current?.focus();
    if (open) restore.current = true;
    was.current = open;
  }, [open]);
  return {
    open,
    from: from ?? null,
    button,
    stage,
    expand: () => setFrom(stage.current?.getBoundingClientRect() ?? null),
    /** `focus` false when something else is about to take focus, as Open in Files does. */
    close: (focus = true) => {
      restore.current = focus;
      setFrom(undefined);
    },
  };
}

/** The page at full size, in a native dialog: it traps focus, closes on Esc and makes the page behind inert. */
export function FullView({
  title,
  versions,
  shownKey,
  page,
  device,
  from,
  onPick,
  onDevice,
  onClose,
  onOpenInFiles,
}: {
  title: string;
  versions: Array<{ key: string; n: number }>;
  shownKey: string;
  page: { workerId: string; fileId: string; name: string };
  /** Absent for HTML that is not a mockup: it has no device to switch. */
  device?: Device;
  /** Where the card's stage was, for the grow. */
  from: DOMRect | null;
  onPick: (key: string) => void;
  onDevice: (device: Device) => void;
  onClose: () => void;
  onOpenInFiles: () => void;
}) {
  const { motion } = useContext(MotionContext);
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  // Opened once, as it mounts. It is not closed on cleanup: taking the element out of the page ends it.
  useEffect(() => {
    const element = dialog.current;
    const box = panel.current;
    if (!element || !box) return;
    if (!element.open) element.showModal();
    close.current?.focus();
    if (motion === "full" && from) {
      const to = box.getBoundingClientRect();
      if (to.width && to.height) {
        box.animate(
          [
            { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, opacity: 0.6 },
            { transform: "none", opacity: 1 },
          ],
          { duration: 320, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
        );
      }
    } else if (motion === "calm") {
      box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    }
  }, []);

  return (
    <dialog
      ref={dialog}
      className="mockup-dialog"
      data-motion={motion}
      aria-labelledby="mockup-full-title"
      onClose={onClose}
      // Esc closes this and nothing else: the inspector also listens for it on the window.
      onKeyDown={(event) => event.key === "Escape" && event.stopPropagation()}
    >
      <div ref={panel} className="mockup-full">
        <header>
          <strong id="mockup-full-title">{title}</strong>
          <VersionSwitch versions={versions} shownKey={shownKey} onPick={onPick} />
          {device && <DeviceSwitch device={device} onDevice={onDevice} />}
          <button className="ghost" onClick={onOpenInFiles}>
            Open in Files
          </button>
          <button ref={close} className="ghost" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </header>
        <div className="mockup-room">
          <PageFrame key={page.name} name={page.name} workerId={page.workerId} fileId={page.fileId} title={title} device={device} mode="full" />
        </div>
      </div>
    </dialog>
  );
}

/** The strip drawn over the bottom of the stage: what the worker is doing and for how long. */
function Strip({ text, since, dots, waiting, onOpenWorker }: { text: string; since: string | undefined; dots: boolean; waiting: boolean; onOpenWorker: () => void }) {
  const now = useNow(since !== undefined);
  return (
    <div className="mockup-strip">
      {dots && (
        <span className="beats" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </span>
      )}
      <span className="doing">{text}</span>
      {waiting && (
        <button className="ghost" onClick={onOpenWorker}>
          Open worker
        </button>
      )}
      {since !== undefined && <time>{elapsed(since, now)}</time>}
    </div>
  );
}

/** One mockup in the chat, from the moment it is asked for to its last revision. */
export function MockupCard({ block, workers, live, onOpen, onOpenFile }: { block: BlockOf<"mockup">; workers: WorkerInfo[]; live: MockupLive; onOpen: (workerId: string) => void; onOpenFile: OpenFile }) {
  const { motion } = useContext(MotionContext);
  const byId = useMemo(() => Object.fromEntries(workers.map((worker) => [worker.id, worker])), [workers]);
  const chain = handoffChain(block.workerId, byId);
  const newest = chain.at(-1);
  const nameOfNewest = newest ? workerName(newest, byId) : undefined;
  const lists = useFileLists(
    chain.map((worker) => worker.id),
    live.filesSeq,
  );
  const [device, setDevice] = useState<Device>(block.device);
  const [picked, setPicked] = useState<string | undefined>();
  /** The arrival whose reveal was cut short because the person chose a version: it does not replay when they come back. */
  const [spent, setSpent] = useState(0);
  const [refusal, setRefusal] = useState<{ name: string; text: string }>();
  const [track, setTrack] = useState(NOTHING_SEEN);
  const expand = useExpand();

  const versions = versionsOf(chain, lists, track.order);
  const shown = shownVersion(versions, picked);
  const shownName = shown ? frameKey(shown.workerId, shown.file) : undefined;
  const refused = refusal && refusal.name === shownName ? refusal.text : undefined;
  const kind = cardKind({ chain, versions, shown, refused: refused !== undefined });
  // Derived while rendering, so a reveal is known on the render that first shows the page.
  const tracked = advance(track, { versions, loaded: chain.filter((worker) => lists[worker.id]).map((worker) => worker.id), ready: live.ready, kind });
  if (tracked !== track) setTrack(tracked);

  const reveal = Boolean(track.arrival && shownName === track.arrival.frame && track.arrival.id !== spent);
  const pulse = picked && track.arrival && picked !== track.arrival.key ? track.arrival.key : undefined;
  const pick = (key: string) => {
    setPicked(key);
    if (track.arrival) setSpent(track.arrival.id);
  };

  const waiting = isWaiting(chain);
  const doing = newest ? doingNow(newest, live.plans[newest.id], live.tools[newest.id]) : "";
  const text = stripText(kind, waiting, doing);
  const since = text === undefined ? undefined : stripSince(kind, chain, live.turnStarts);
  const showTools = kind !== "none";
  const sketch = <Sketch device={device} still={kind === "waiting"} />;
  const openWorker = () => onOpen(newest?.id ?? block.workerId);

  let body: ReactNode;
  if (kind === "none") {
    body = (
      <Notice title="No mockup came back">
        <span>{newest ? doingNow(newest) : "That worker is not known to Tacet any more."}</span>
        {newest && (
          <span>
            <button className="ghost" onClick={openWorker}>
              Open worker
            </button>
          </span>
        )}
      </Notice>
    );
  } else if (!shown) {
    body = sketch;
  } else if (!shown.file.available) {
    body = (
      <Notice title="This mockup can't be shown">
        <span>{UNAVAILABLE_TEXT}</span>
      </Notice>
    );
  } else {
    body = (
      <PageFrame
        key={shownName}
        name={shownName!}
        workerId={shown.workerId}
        fileId={shown.file.id}
        title={block.title}
        device={device}
        mode="card"
        reveal={reveal}
        cover={<Sketch device={device} still />}
        onRefused={(name, reason) => setRefusal(reason === undefined ? undefined : { name, text: reason })}
      />
    );
  }

  return (
    <div className="mockup" role="group" aria-label={`Mockup: ${block.title}`} data-motion={motion} data-kind={kind} data-device={device}>
      <div className="mockup-head">
        <Tile tone="accent">
          <Icon name="mockup" size={22} />
        </Tile>
        <span className="block-main mockup-titles">
          <strong>{block.title}</strong>
          <span className="block-about">{newest ? [nameOfNewest?.label, newest.agent, newest.id].filter(Boolean).join(" · ") : block.workerId}</span>
        </span>
        {showTools && (
          <div className="mockup-tools">
            {shown && <VersionSwitch versions={versions} shownKey={shown.key} pulse={pulse} onPick={pick} />}
            <DeviceSwitch device={device} onDevice={setDevice} />
            <button ref={expand.button} className="ghost" disabled={!shown || kind === "cant"} onClick={expand.expand} aria-label={`Expand ${block.title}`}>
              Expand
            </button>
          </div>
        )}
      </div>
      <div ref={expand.stage} className="mockup-stage" data-device={device} data-kind={kind}>
        {kind === "building" || kind === "waiting" ? sketch : body}
        {text !== undefined && <Strip text={text} since={kind === "waiting" ? undefined : since} dots={kind !== "waiting"} waiting={waiting} onOpenWorker={openWorker} />}
      </div>
      <div className="sr-only" role="status" aria-live="polite">
        {track.said && <span key={track.said.id}>{announcement(track.said, block.title)}</span>}
      </div>
      {expand.open && shown && (
        <FullView
          title={block.title}
          versions={versions}
          shownKey={shown.key}
          page={{ workerId: shown.workerId, fileId: shown.file.id, name: shownName! }}
          device={device}
          from={expand.from}
          onPick={pick}
          onDevice={setDevice}
          onClose={() => expand.close()}
          onOpenInFiles={() => {
            expand.close(false);
            onOpenFile(shown.workerId, { id: shown.file.id });
          }}
        />
      )}
    </div>
  );
}
