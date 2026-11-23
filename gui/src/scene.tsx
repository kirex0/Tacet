import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { ConductorState, WorkerInfo } from "../../src/core/types.ts";
import type { Motion } from "../../src/theme/appearance.ts";
import { mascotFrame, mascotMoving, mascotState, SLEEP_AFTER_MS } from "../../src/theme/mascot.ts";
import { frameAt, workerGlyph } from "../../src/theme/motion.ts";
import type { ResolvedTheme } from "../../src/theme/resolve.ts";
import { createScene, runs, type Grid, type Scene, type SceneWorker } from "../../src/theme/scene.ts";
import { displayState, isActive } from "../../src/theme/states.ts";

/** What the animated parts need: the drawn theme, how much may move, and whether anything on screen is moving. */
export interface MotionValue { theme: ResolvedTheme | null; motion: Motion; calm: boolean; /** Workers that just finished, by id, and when. */ finishes: Record<string, { kind: "done" | "failed"; at: number }> }
export const MotionContext = createContext<MotionValue>({ theme: null, motion: "off", calm: false, finishes: {} });

// One clock for every animated glyph. It runs only while something subscribed to it is on screen and the tab is visible,
// and ticks ten times a second, which is finer than any frame interval a theme is likely to use.
const TICK_MS = 100;
const listeners = new Set<() => void>();
let now = 0;
let frame = 0;
let last = 0;

const loop = (time: number) => {
  frame = 0;
  if (listeners.size === 0 || document.hidden) return;
  if (time - last >= TICK_MS) {
    last = time;
    now = time;
    for (const listener of [...listeners]) listener();
  }
  frame = requestAnimationFrame(loop);
};

const resume = () => {
  if (frame === 0 && listeners.size > 0 && !document.hidden) frame = requestAnimationFrame(loop);
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) document.addEventListener("visibilitychange", resume);
  resume();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    document.removeEventListener("visibilitychange", resume);
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
  };
}

const never = () => () => {};
const getNow = () => now;
const atStart = () => 0;

/** The shared clock's time in ms while `running`, else 0, so a resting glyph shows its first frame and costs nothing. */
function useClock(running: boolean): number {
  return useSyncExternalStore(running ? subscribe : never, running ? getNow : atStart);
}

/** How long a finish flourish may play, as in the terminal. */
const FINISH_MS = 1200;

/** A worker's glyph in the theme's own animation. Shows nothing when the theme has none for the state. */
export function WorkerGlyph({ worker }: { worker: WorkerInfo }) {
  const { theme, motion, calm, finishes } = useContext(MotionContext);
  const state = displayState(worker);
  const finish = finishes[worker.id];
  // The clock is needed only while the flourish plays; its last tick after that draws the resting glyph and lets go.
  const elapsed = finish && finish.kind === state ? Math.max(0, Date.now() - finish.at) : FINISH_MS;
  const flourishing = Boolean(theme) && motion !== "off" && elapsed < FINISH_MS;
  const moving = Boolean(theme) && calm && motion !== "off" && isActive(state);
  const time = useClock(moving || flourishing);
  if (!theme) return null;
  const glyph = workerGlyph(theme, state, time, motion, flourishing && finish ? { kind: finish.kind, startedMs: time - elapsed } : undefined);
  return (
    <span className="glyph" aria-hidden="true" style={{ minWidth: `${theme.workerWidth}ch` }}>
      {glyph}
    </span>
  );
}

const SCENE_MS = 125;
/** Below this many columns the scene has no room to read as a scene, as in the terminal. */
const MIN_COLUMNS = 40;
const MAX_COLUMNS = 200;

const sceneWorkers = (workers: WorkerInfo[]): SceneWorker[] => workers.map((w) => ({ id: w.id, taskId: w.taskId, state: displayState(w) }));

/** The grid as one span per run of equal colour. Art is text, never markup. */
function Art({ grid }: { grid: Grid }) {
  return (
    <>
      {grid.map((row, y) => (
        <span key={y} className="scene-row">
          {runs(row).map((run, x) => (
            <span key={x} style={run.color ? { color: run.color } : undefined}>
              {run.text}
            </span>
          ))}
        </span>
      ))}
    </>
  );
}

/** True while the element is on screen, so a band scrolled away costs nothing. */
function useOnScreen(element: RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const node = element.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)));
    watch.observe(node);
    return () => {
      watch.disconnect();
    };
  }, [element]);
  return visible;
}

function useTabVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

/**
 * The theme's scene as a band: the same grid the terminal draws, ticked eight times a second from one interval.
 * It is decorative, so it is hidden from assistive technology, and it never grows wider than its container.
 * `celebrations` is the count of celebrate-worthy events; a rise celebrates once.
 */
export function SceneBand({ columns, rows, workers, theme, celebrations }: { columns?: number; rows: 4 | 8; workers: WorkerInfo[]; theme: ResolvedTheme; celebrations: number }) {
  const box = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState(0);
  const [grid, setGrid] = useState<Grid | null>(null);
  const visible = useOnScreen(box);
  const awake = useTabVisible();
  const latest = useRef({ workers, celebrations });
  latest.current = { workers, celebrations };
  const celebrated = useRef(celebrations);
  const source = theme.scene;
  const width = Math.min(columns ?? fit, MAX_COLUMNS);

  // The character width comes from the font in use, so the band fills the container whatever the font size or zoom.
  useLayoutEffect(() => {
    const node = box.current;
    const sample = probe.current;
    if (!node || !sample) return;
    const measure = () => {
      const char = sample.getBoundingClientRect().width / 10;
      setFit(char > 0 ? Math.floor(node.clientWidth / char) : 0);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => {
      watch.disconnect();
    };
  }, []);

  const held = useRef<{ source: unknown; rows: number; scene: Scene; width: number } | null>(null);
  // Made again when the theme, its file or the mode changes (each gives a new scene object); only resized when the width changes.
  useEffect(() => {
    if (!source || width < MIN_COLUMNS) {
      held.current = null;
      setGrid(null);
      return;
    }
    const current = held.current;
    if (current && current.source === source && current.rows === rows) {
      if (current.width !== width) {
        current.scene.resize({ columns: width, rows });
        current.width = width;
        setGrid(current.scene.draw());
      }
      return;
    }
    const made = createScene(source, { columns: width, rows }, Date.now() >>> 0);
    made.tick(0, sceneWorkers(latest.current.workers));
    held.current = { source, rows, scene: made, width };
    setGrid(made.draw());
  }, [source, rows, width]);

  const running = visible && awake && grid !== null;
  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    const id = setInterval(() => {
      const current = held.current;
      if (!current) return;
      const time = performance.now();
      const now = latest.current;
      const celebrate = now.celebrations > celebrated.current;
      celebrated.current = now.celebrations;
      current.scene.tick(time - last, sceneWorkers(now.workers), celebrate ? { celebrate: true } : undefined);
      last = time;
      setGrid(current.scene.draw());
    }, SCENE_MS);
    return () => clearInterval(id);
  }, [running]);

  return (
    <div className="scene-band" ref={box}>
      <span className="scene-probe" ref={probe} aria-hidden="true">
        0000000000
      </span>
      {grid && (
        <pre className="scene" aria-hidden="true">
          <Art grid={grid} />
        </pre>
      )}
    </div>
  );
}

const PRETEND: SceneWorker[] = [
  { id: "a", taskId: "one", state: "running" },
  { id: "b", taskId: "two", state: "running" },
  { id: "c", taskId: "three", state: "running" },
];

/** A theme card's preview: a still 40 by 4 frame that moves only while the card is hovered or has focus. */
export function ScenePreview({ theme }: { theme: ResolvedTheme }) {
  const mark = useRef<HTMLSpanElement>(null);
  // At motion off nothing moves, here as everywhere else.
  const { motion } = useContext(MotionContext);
  const allowed = motion !== "off";
  const source = theme.scene;
  const made = useMemo(() => {
    if (!source) return null;
    const scene = createScene(source, { columns: MIN_COLUMNS, rows: 4 }, 1);
    // A little running time first, so the still frame already has its actors in it.
    for (let i = 0; i < 24; i++) scene.tick(SCENE_MS, PRETEND);
    return scene;
  }, [source]);
  const [grid, setGrid] = useState<Grid | null>(() => made?.draw() ?? null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    setGrid(made?.draw() ?? null);
  }, [made]);

  // The card is the button around this preview; hover and focus belong to it.
  useEffect(() => {
    const card = mark.current?.parentElement;
    if (!card) return;
    const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const on = () => setLive(allowed && !reduced());
    const off = () => setLive(false);
    card.addEventListener("mouseenter", on);
    card.addEventListener("mouseleave", off);
    card.addEventListener("focus", on);
    card.addEventListener("blur", off);
    return () => {
      card.removeEventListener("mouseenter", on);
      card.removeEventListener("mouseleave", off);
      card.removeEventListener("focus", on);
      card.removeEventListener("blur", off);
    };
  }, [made !== null, allowed]);
  useEffect(() => {
    if (!allowed) setLive(false);
  }, [allowed]);

  const awake = useTabVisible();
  useEffect(() => {
    if (!live || !awake || !made) return;
    const id = setInterval(() => {
      made.tick(SCENE_MS, PRETEND);
      setGrid(made.draw());
    }, SCENE_MS);
    return () => clearInterval(id);
  }, [live, awake, made]);

  if (!grid) return null;
  return (
    <span className="scene-preview" ref={mark} aria-hidden="true">
      <Art grid={grid} />
    </span>
  );
}

/** The theme's thinking frames, for beside the conductor's working state. */
export function ThinkingGlyph() {
  const { theme, motion, calm } = useContext(MotionContext);
  const time = useClock(Boolean(theme) && calm && motion !== "off");
  if (!theme) return null;
  const glyph = motion === "off" ? (theme.thinking.frames[0] ?? "") : frameAt(theme.thinking, time);
  return (
    <span className="glyph" aria-hidden="true">
      {glyph}
    </span>
  );
}

/**
 * The conductor mascot beside the wordmark: one line of text. A redraw clock runs only while he moves; falling asleep
 * costs one timeout set while he rests awake, never an interval, and nothing runs at rest at calm.
 */
export function Mascot({ workers, conductor, bowAt, live, lines, cards, streaming }: { workers: Record<string, WorkerInfo>; conductor: ConductorState; bowAt: number | null; live: boolean; lines: unknown; cards: unknown; streaming: string }) {
  const { theme, motion } = useContext(MotionContext);
  const [, setNudge] = useState(0);
  // Activity is any change to what the gateway shows (chat, cards, conductor, workers) or the person's own key or pointer.
  const lastActive = useRef(Date.now());
  const seen = useRef({ workers, conductor, lines, cards, streaming });
  const was = seen.current;
  if (was.workers !== workers || was.conductor !== conductor || was.lines !== lines || was.cards !== cards || was.streaming !== streaming) {
    seen.current = { workers, conductor, lines, cards, streaming };
    lastActive.current = Date.now();
  }
  const bowMs = theme?.mascot.bowMs ?? 0;
  const elapsed = bowAt === null ? Infinity : Math.max(0, Date.now() - bowAt);
  const bowing = live && motion !== "off" && elapsed < bowMs;
  const shown = Object.values(workers).map(displayState);
  // Quiet counts from the last activity or from when he last stopped working, whichever is later.
  const restful = mascotState({ workers: shown, conductor, bowing, msSinceActivity: -1 }) === "waiting";
  const restSince = useRef({ restful: true, at: Date.now() });
  if (restSince.current.restful !== restful) restSince.current = { restful, at: Date.now() };
  const quietSince = Math.max(lastActive.current, restSince.current.at);
  const state = live ? mascotState({ workers: shown, conductor, bowing, msSinceActivity: Date.now() - quietSince }) : "waiting";
  const asleep = useRef(false);
  asleep.current = state === "asleep";
  useEffect(() => {
    const wake = () => {
      lastActive.current = Date.now();
      if (asleep.current) setNudge((n) => n + 1);
    };
    window.addEventListener("keydown", wake);
    window.addEventListener("pointerdown", wake);
    return () => {
      window.removeEventListener("keydown", wake);
      window.removeEventListener("pointerdown", wake);
    };
  }, []);
  const resting = live && state === "waiting";
  useEffect(() => {
    if (!resting) return;
    const timer = setTimeout(() => setNudge((n) => n + 1), Math.max(0, quietSince + SLEEP_AFTER_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [resting, quietSince]);
  const time = useClock(live && Boolean(theme) && mascotMoving(state, motion));
  if (!theme) return null;
  const { mascot } = theme;
  const frame = live ? mascotFrame(mascot, state, time, motion, bowing ? time - elapsed : undefined) : mascotFrame(mascot, "waiting", 0, "calm");
  const role = mascot.role;
  return (
    <span className="mascot" aria-hidden="true" style={{ minWidth: `${mascot.width}ch`, ...(role && theme.colors[role] ? { color: theme.colors[role] } : {}) }}>
      {frame}
    </span>
  );
}
