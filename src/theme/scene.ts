/**
 * The scene engine: a resolved scene plus the live list of workers becomes a grid of coloured
 * characters. Pure and deterministic for one seed and one sequence of ticks; the terminal UI and the
 * web GUI both draw the grid, so this uses no Node APIs.
 */
import type { ResolvedScene, ResolvedSprite } from "./resolve.js";
import type { DisplayState } from "./schema.js";

export interface Cell { ch: string; color?: string }
export type Grid = Cell[][]; // rows of exactly `columns` cells; ch " " with no colour is empty
export interface SceneWorker { id: string; taskId: string; state: DisplayState }
export interface Scene {
  /** Advances by ms. `workers` is the full current list; `celebrate` starts one celebration. */
  tick(ms: number, workers: SceneWorker[], events?: { celebrate?: boolean }): void;
  draw(): Grid;
  resize(size: { columns: number; rows: number }): void;
}

const MAX_ACTORS = 12;
const MAX_CELEBRATIONS = 4;
// A long gap between ticks (a suspended terminal) is played as short steps so nothing tunnels through an edge.
const STEP_MS = 250;
const MAX_TICK_MS = 10_000;
const CELEBRATE_TRAVEL_MS = 1200;
const CELEBRATE_SPREAD_MS = 600;
const FADE_MS = 1200;
const LABEL_GAP = 1;
const EDGE_MARGIN = 2;

const EMPTY: Cell = Object.freeze({ ch: " " });
const cellCache = new Map<string, Cell>();
// Cells are shared and never changed, so a 300 x 60 strip does not allocate a new object per letter.
function cell(ch: string, color?: string): Cell {
  const key = color === undefined ? ch : `${ch}\0${color}`;
  let c = cellCache.get(key);
  if (!c) {
    if (cellCache.size > 4000) cellCache.clear();
    c = Object.freeze(color === undefined ? { ch } : { ch, color });
    cellCache.set(key, c);
  }
  return c;
}

/** Plain text of a grid, for tests and `tacet theme check`. */
export function gridText(grid: Grid): string {
  return grid.map((row) => row.map((c) => c.ch).join("")).join("\n");
}

/** Joins neighbouring cells of one colour, so a surface draws one element per run. */
export function runs(row: Cell[]): Array<{ text: string; color?: string }> {
  const out: Array<{ text: string; color?: string }> = [];
  for (const c of row) {
    const last = out[out.length - 1];
    if (last && last.color === c.color) last.text += c.ch;
    else out.push(c.color === undefined ? { text: c.ch } : { text: c.ch, color: c.color });
  }
  return out;
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// A fixed pseudo-random number for a cell, so a fading sprite loses the same cells in the same order every frame.
function cellNoise(x: number, y: number, salt: number): number {
  let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ salt;
  h = Math.imul(h ^ (h >>> 15), 0x9e3779b1);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const EPS = 1e-9;

/** A sprite with its characters split once, so drawing never walks strings. */
interface Art { w: number; h: number; frames: string[][][]; colors: Array<Array<string | undefined>>; interval: number; left?: Art }

function prepare(s: ResolvedSprite): Art {
  const frames = s.frames.map((f) => f.map((line) => [...line]));
  let w = 0;
  for (const f of frames) for (const row of f) w = Math.max(w, row.length);
  const art: Art = { w, h: frames[0]?.length ?? 0, frames, colors: s.colors, interval: Math.max(1, s.interval), };
  if (s.left) art.left = prepare(s.left);
  return art;
}

const frameOf = (art: Art, ms: number) => (art.frames.length > 1 ? Math.floor(ms / art.interval) % art.frames.length : 0);
const facing = (art: Art, dir: number): Art => (dir < 0 && art.left ? art.left : art);

/** The strict part of the strip a fraction range covers: whole cells that lie inside it, at least one. */
function extent(range: [number, number] | undefined, size: number): [number, number] {
  const [from, to] = range ?? [0, 1];
  const lo = Math.ceil(from * size - EPS);
  const hi = Math.floor(to * size + EPS);
  if (hi > lo) return [lo, Math.min(hi, size)];
  const start = Math.min(lo, Math.max(0, size - 1));
  return [start, Math.min(size, start + 1)];
}

interface Region { c0: number; c1: number; r0: number; r1: number }
interface Particle { x: number; y: number; glyph: number; phase: number }
interface Fx { def: ResolvedScene["effects"][number]; region: Region; parts: Particle[] }
interface Copy { x: number; phase: number }
interface LayerState { def: ResolvedScene["layers"][number]; art: Art; copies: Copy[] }
/** Anything that travels across the strip in a straight line. Positions are in cells and may be fractional. */
interface Mover { art: Art; x: number; y: number; vx: number; vy: number; delay: number }
interface VisitorState { def: ResolvedScene["visitors"][number]; art: Art; wait: number; cur: Mover | null }
type LeaveKind = "dart" | "sink" | "fly" | "fall" | "fade";
interface Actor {
  id: string; taskId: string; art: Art; rng: () => number; salt: number;
  x: number; row: number; dir: 1 | -1; speed: number; phase: number; waiting: boolean;
  leave: { kind: LeaveKind; t: number; dur: number; x0: number; y0: number } | null;
}

const LEAVE_MS: Record<LeaveKind, number> = { dart: 1000, fly: 1000, fall: 1000, sink: 1400, fade: FADE_MS };
const SPEEDS = { swim: [4, 8], walk: [2, 5], float: [1, 2], still: [0, 0] } as const;

export function createScene(scene: ResolvedScene, size: { columns: number; rows: number }, seed: number): Scene {
  let columns = 0;
  let rows = 0;
  let now = 0;
  const rng = mulberry32(seed);
  const layers: LayerState[] = scene.layers.map((def) => ({ def, art: prepare(def.sprite), copies: [] }));
  const fxs: Fx[] = scene.effects.map((def) => ({ def, region: { c0: 0, c1: 0, r0: 0, r1: 0 }, parts: [] }));
  const actorArts = scene.actors?.sprites.map(prepare) ?? [];
  const visitors: VisitorState[] = scene.visitors.map((def) => ({ def, art: prepare(def.sprite), wait: rng() * def.every[1] * 1000, cur: null }));
  const celebrationArt = scene.celebrate ? prepare(scene.celebrate.sprite) : undefined;
  const actors = new Map<string, Actor>();
  let celebrations: Mover[][] = [];

  // ---- layout, rebuilt on every resize ----------------------------------------------------------

  function layoutLayer(layer: LayerState, index: number): void {
    const { def, art } = layer;
    layer.copies = [];
    if (art.w === 0 || art.h === 0) return;
    if (def.repeat === "once") {
      const margin = Math.min(EDGE_MARGIN, Math.max(0, columns - art.w));
      const x = def.align === "right" ? columns - art.w - margin : def.align === "center" ? Math.floor((columns - art.w) / 2) : margin;
      layer.copies.push({ x, phase: 0 });
    } else if (def.repeat === "scatter") {
      // Positions come from a generator of their own so a resize to the same width gives the same trees.
      const r = mulberry32(seed + 7919 * (index + 1) + columns * 31);
      const [g0, g1] = def.gap ?? [8, 20];
      let x = Math.floor(r() * (g1 + 1));
      while (x < columns) {
        layer.copies.push({ x, phase: Math.floor(r() * 1000) });
        x += art.w + g0 + Math.floor(r() * (g1 - g0 + 1));
      }
    }
  }

  function layoutEffect(fx: Fx): void {
    const [c0, c1] = extent(fx.def.span, columns);
    const [r0, r1] = extent(fx.def.area, rows);
    fx.region = { c0, c1, r0, r1 };
    fx.parts = [];
    const width = c1 - c0;
    const height = r1 - r0;
    if (width <= 0 || height <= 0 || columns === 0 || rows === 0) return;
    const density = fx.def.density ?? 0.1;
    const glyphs = [...(fx.def.glyphs ?? ".")];
    if (fx.def.type === "twinkle") {
      const n = density > 0 ? Math.max(1, Math.round(density * width * height)) : 0;
      for (let i = 0; i < n; i++) fx.parts.push({ x: c0 + Math.floor(rng() * width), y: r0 + Math.floor(rng() * height), glyph: 0, phase: rng() * glyphs.length });
    } else if (fx.def.type === "rise" || fx.def.type === "fall") {
      // Density is particles per column for each four rows of height, so a tall strip is not left sparse.
      const n = density > 0 ? Math.max(1, Math.round(density * width * Math.max(1, height / 4))) : 0;
      for (let i = 0; i < n; i++) fx.parts.push({ x: c0 + rng() * width, y: r0 + rng() * height, glyph: Math.floor(rng() * glyphs.length), phase: 0 });
    }
  }

  const bandOf = (path: string, h: number): [number, number] => {
    if (path === "walk") return [Math.max(0, rows - h), Math.max(0, rows - h)];
    if (path === "float") return [0, Math.max(0, Math.floor(rows / 2) - h)];
    return [0, Math.max(0, rows - h)];
  };

  // Actors keep off the rows a waves effect draws on; a band with lo > hi means there is no room for the sprite.
  const actorBand = (path: string, h: number): [number, number] => {
    const top = fxs.some((f) => f.def.type === "waves" && f.def.row !== "bottom") ? 1 : 0;
    const floor = rows - (fxs.some((f) => f.def.type === "waves" && f.def.row === "bottom") ? 1 : 0);
    if (path === "walk") return floor - h >= top ? [floor - h, floor - h] : [1, 0];
    if (path === "float") return [top, Math.min(floor - h, Math.max(top, Math.floor(rows / 2) - h))];
    return [top, floor - h];
  };
  const waveRows = new Set<number>();
  const hasRoom = (art: Art, path: string) => {
    const [lo, hi] = actorBand(path, art.h);
    return lo <= hi;
  };
  const spanOf = (a: Actor) => Math.max(a.art.w, a.art.left?.w ?? 0);
  const left = (a: Actor) => Math.round(a.x);
  // Walkers share one row, so two never stand on the same cells.
  function collides(a: Actor, x: number): boolean {
    const ax = Math.round(x);
    for (const o of actors.values()) if (o !== a && !o.leave && ax < left(o) + spanOf(o) && left(o) < ax + spanOf(a)) return true;
    return false;
  }

  // Prefers a row band nobody else is on; when every band is taken it overlaps the least crowded.
  function pickRow(actor: Actor, path: string): number {
    const [lo, hi] = actorBand(path, actor.art.h);
    const load = new Map<number, number>();
    for (const other of actors.values()) if (other !== actor) load.set(other.row, (load.get(other.row) ?? 0) + 1);
    let best = Infinity;
    for (let y = lo; y <= hi; y++) best = Math.min(best, load.get(y) ?? 0);
    const free: number[] = [];
    for (let y = lo; y <= hi; y++) if ((load.get(y) ?? 0) === best) free.push(y);
    return free[Math.floor(actor.rng() * free.length)] ?? lo;
  }

  function relayout(): void {
    waveRows.clear();
    for (const f of fxs) if (f.def.type === "waves" && rows > 0) waveRows.add(f.def.row === "bottom" ? rows - 1 : 0);
    layers.forEach(layoutLayer);
    fxs.forEach(layoutEffect);
    const path = scene.actors?.path ?? "swim";
    for (const a of actors.values()) {
      a.row = pickRow(a, path);
      a.x = clamp(a.x, 0, Math.max(0, columns - a.art.w));
    }
  }

  // ---- actors -----------------------------------------------------------------------------------

  const isActive = (s: DisplayState) => s === "starting" || s === "running" || s === "waiting" || s === "stopping" || s === "idle";

  function addActor(w: SceneWorker): void {
    const cfg = scene.actors;
    if (!cfg) return;
    const art = actorArts[hashString(w.id) % actorArts.length];
    if (!art) return;
    const r = mulberry32(seed ^ hashString(w.id));
    const [s0, s1] = SPEEDS[cfg.path];
    const actor: Actor = { id: w.id, taskId: w.taskId, art, rng: r, salt: hashString(w.id), x: 0, row: 0, dir: r() < 0.5 ? 1 : -1, speed: s0 + r() * (s1 - s0), phase: r() * Math.PI * 2, waiting: w.state === "waiting", leave: null };
    actor.x = r() * Math.max(0, columns - art.w);
    if (cfg.path === "walk") for (let i = 0; i < 20 && collides(actor, actor.x); i++) actor.x = r() * Math.max(0, columns - art.w);
    actor.row = pickRow(actor, cfg.path);
    actors.set(w.id, actor);
  }

  function startLeave(a: Actor, state: DisplayState): void {
    const cfg = scene.actors;
    const kind: LeaveKind = state === "done" ? (cfg?.leave.done ?? "fade") : state === "failed" ? (cfg?.leave.failed ?? "fade") : "fade";
    const at = pose(a);
    a.leave = { kind, t: 0, dur: LEAVE_MS[kind], x0: at.x, y0: at.y };
  }

  function syncWorkers(workers: SceneWorker[]): void {
    if (!scene.actors) return;
    const present = new Set<string>();
    for (const w of workers) present.add(w.id);
    for (const id of actors.keys()) if (!present.has(id)) actors.delete(id);
    for (const w of workers) {
      const a = actors.get(w.id);
      if (isActive(w.state)) {
        if (a) {
          a.waiting = w.state === "waiting";
          a.taskId = w.taskId;
        } else if (actors.size < MAX_ACTORS) addActor(w);
      } else if (a && !a.leave) {
        startLeave(a, w.state);
      }
    }
  }

  /** Where an actor is drawn: top-left cell, possibly fractional while it leaves. */
  function pose(a: Actor): { x: number; y: number } {
    const path = scene.actors?.path ?? "swim";
    const art = facing(a.art, a.dir);
    if (!a.leave) {
      const [lo, hi] = actorBand(path, art.h);
      const bob = path === "swim" ? Math.sin(a.phase) * 0.9 : path === "float" ? Math.sin(a.phase) * 0.5 : 0;
      return { x: a.x, y: clamp(Math.round(a.row + bob), lo, hi) };
    }
    const { kind, t, dur, x0, y0 } = a.leave;
    const p = clamp(t / dur, 0, 1);
    if (kind === "dart") return { x: x0 + a.dir * (a.dir > 0 ? columns - x0 + 1 : x0 + art.w + 1) * p, y: y0 };
    if (kind === "fly") return { x: x0, y: y0 - (y0 + art.h + 1) * p };
    if (kind === "fall") return { x: x0, y: y0 + (rows - y0 + 1) * p * p };
    if (kind === "sink") return { x: x0, y: y0 + (rows - y0 + 1) * p };
    return { x: x0, y: y0 };
  }

  function stepActor(a: Actor, dt: number): boolean {
    if (a.leave) {
      a.leave.t += dt;
      return a.leave.t >= a.leave.dur;
    }
    if (a.waiting || scene.actors?.path === "still") return false;
    a.phase += dt / 1000;
    const before = a.x;
    a.x += a.dir * a.speed * (dt / 1000);
    const max = Math.max(0, columns - a.art.w);
    if (a.x < 0) [a.x, a.dir] = [Math.min(-a.x, max), 1];
    else if (a.x > max) [a.x, a.dir] = [Math.max(2 * max - a.x, 0), -1];
    // The one behind turns round rather than walk through; a pair that already overlaps may move apart.
    if (scene.actors?.path === "walk" && collides(a, a.x) && !collides(a, before)) [a.x, a.dir] = [before, a.dir > 0 ? -1 : 1];
    return false;
  }

  // ---- visitors and the celebration -------------------------------------------------------------

  function startVisitor(v: VisitorState): void {
    const { path, from } = v.def;
    const { w, h } = v.art;
    const speed = 3 + rng() * 3;
    if (path === "cross") {
      const dir = from === "left" ? 1 : from === "right" ? -1 : rng() < 0.5 ? 1 : -1;
      // On a street scene a visitor drives along the bottom; elsewhere it passes through the upper half.
      const [lo, hi] = bandOf(scene.actors?.path === "walk" ? "walk" : "float", h);
      v.cur = { art: v.art, x: dir > 0 ? -w : columns, y: lo + Math.floor(rng() * (hi - lo + 1)), vx: dir * speed, vy: 0, delay: 0 };
    } else {
      const x = Math.floor(rng() * (Math.max(0, columns - w) + 1));
      v.cur = path === "rise" ? { art: v.art, x, y: rows, vx: 0, vy: -speed * 0.6, delay: 0 } : { art: v.art, x, y: -h, vx: 0, vy: speed * 0.6, delay: 0 };
    }
  }

  /** True once the mover has left the strip on the side it was heading for. */
  function stepMover(m: Mover, dt: number): boolean {
    if (m.delay > 0) {
      m.delay -= dt;
      return false;
    }
    m.x += (m.vx * dt) / 1000;
    m.y += (m.vy * dt) / 1000;
    return (m.vx > 0 && m.x >= columns) || (m.vx < 0 && m.x + facing(m.art, m.vx).w <= 0) || (m.vy > 0 && m.y >= rows) || (m.vy < 0 && m.y + m.art.h <= 0);
  }

  function startCelebration(): void {
    const cfg = scene.celebrate;
    if (!cfg || !celebrationArt || celebrations.length >= MAX_CELEBRATIONS) return;
    const art = celebrationArt;
    const group: Mover[] = [];
    const seconds = CELEBRATE_TRAVEL_MS / 1000;
    for (let i = 0; i < cfg.count; i++) {
      const delay = (i / cfg.count) * CELEBRATE_SPREAD_MS;
      if (cfg.path === "cross") {
        const dir = rng() < 0.5 ? 1 : -1;
        group.push({ art, x: dir > 0 ? -art.w : columns, y: Math.floor(rng() * (Math.max(0, rows - art.h) + 1)), vx: (dir * Math.max(1, columns + art.w)) / seconds, vy: 0, delay });
      } else {
        const x = Math.floor(rng() * (Math.max(0, columns - art.w) + 1));
        const v = Math.max(1, rows + art.h) / seconds;
        group.push(cfg.path === "rise" ? { art, x, y: rows, vx: 0, vy: -v, delay } : { art, x, y: -art.h, vx: 0, vy: v, delay });
      }
    }
    celebrations.push(group);
  }

  // ---- advancing --------------------------------------------------------------------------------

  function stepEffects(dt: number): void {
    const s = dt / 1000;
    for (const fx of fxs) {
      const { type, speed, slant } = fx.def;
      const { c0, c1, r0, r1 } = fx.region;
      const width = c1 - c0;
      const height = r1 - r0;
      if (width <= 0 || height <= 0) continue;
      if (type === "rise") {
        for (const p of fx.parts) {
          p.y -= (speed ?? 2) * s;
          if (Math.floor(p.y) < r0) [p.y, p.x] = [r1 + rng() * height, c0 + rng() * width];
        }
      } else if (type === "fall") {
        for (const p of fx.parts) {
          p.y += (speed ?? 3) * s;
          p.x += (slant ?? 0) * (speed ?? 3) * s;
          if (Math.floor(p.y) >= r1) [p.y, p.x, p.glyph] = [r0 - rng() * height, c0 + rng() * width, Math.floor(rng() * Math.max(1, [...(fx.def.glyphs ?? ".")].length))];
          p.x = c0 + mod(p.x - c0, width);
        }
      }
    }
  }

  function advance(ms: number): void {
    now += ms;
    stepEffects(ms);
    for (const a of [...actors.values()]) if (stepActor(a, ms)) actors.delete(a.id);
    for (const v of visitors) {
      if (v.cur) {
        if (stepMover(v.cur, ms)) {
          v.cur = null;
          v.wait = (v.def.every[0] + rng() * (v.def.every[1] - v.def.every[0])) * 1000;
        }
      } else if ((v.wait -= ms) <= 0) {
        startVisitor(v);
      }
    }
    celebrations = celebrations.filter((group) => {
      let live = false;
      for (const m of group) if (!stepMover(m, ms)) live = true;
      return live;
    });
  }

  // ---- drawing ----------------------------------------------------------------------------------

  function blit(grid: Grid, art: Art, ms: number, x: number, y: number, keep?: (gx: number, gy: number) => boolean): void {
    const frame = art.frames[frameOf(art, ms)];
    if (!frame) return;
    const px = Math.round(x);
    const py = Math.round(y);
    for (let r = 0; r < frame.length; r++) {
      const row = grid[py + r];
      if (!row) continue;
      const line = frame[r]!;
      for (let c = 0; c < line.length; c++) {
        const ch = line[c]!;
        const gx = px + c;
        if (ch === " " || gx < 0 || gx >= columns) continue;
        if (keep && !keep(gx, py + r)) continue;
        row[gx] = cell(ch, art.colors[r]?.[c]);
      }
    }
  }

  function put(grid: Grid, x: number, y: number, ch: string, color: string | undefined): void {
    const row = grid[y];
    if (row && x >= 0 && x < columns && ch !== " ") row[x] = cell(ch, color);
  }

  function drawParticles(grid: Grid, fx: Fx): void {
    const { type, color } = fx.def;
    const glyphs = [...(fx.def.glyphs ?? ".")];
    const { c0, c1, r0, r1 } = fx.region;
    if (glyphs.length === 0) return;
    for (const p of fx.parts) {
      let x = Math.floor(p.x);
      let y = Math.floor(p.y);
      let ch: string | undefined;
      if (type === "twinkle") {
        ch = glyphs[Math.floor(now / (700 / (fx.def.speed || 1)) + p.phase) % glyphs.length];
        if (fx.def.drift) {
          x = clamp(x + Math.round(Math.sin(now * 0.0007 + p.phase * 2.1) * 2), c0, c1 - 1);
          y = clamp(y + Math.round(Math.sin(now * 0.0005 + p.phase * 1.3)), r0, r1 - 1);
        }
      } else if (type === "rise") {
        const travelled = clamp((r1 - p.y) / Math.max(1, r1 - r0), 0, 0.999);
        ch = glyphs[Math.floor(travelled * glyphs.length)];
      } else {
        ch = glyphs[p.glyph % glyphs.length];
      }
      if (ch && x >= c0 && x < c1 && y >= r0 && y < r1) put(grid, x, y, ch, color);
    }
  }

  const shown = (l: LayerState) => l.art.w > 0 && l.art.h > 0 && l.art.h + (l.def.offset ?? 0) <= rows && (l.def.minHeight ?? 0) <= rows;
  const layerY = (l: LayerState) => (l.def.place === "top" ? (l.def.offset ?? 0) : rows - (l.def.offset ?? 0) - l.art.h);

  function drawLayer(grid: Grid, layer: LayerState): void {
    const { def, art } = layer;
    if (art.w === 0 || art.h === 0) return;
    if (!shown(layer)) return;
    const y = layerY(layer);
    const shift = Math.floor(((def.scroll ?? 0) * now) / 1000);
    if (def.repeat === "tile") {
      const frame = art.frames[frameOf(art, now)];
      if (!frame) return;
      for (let r = 0; r < art.h; r++) {
        const row = grid[y + r];
        if (!row) continue;
        for (let x = 0; x < columns; x++) {
          const c = mod(x - shift, art.w);
          const ch = frame[r]?.[c];
          if (ch && ch !== " ") row[x] = cell(ch, art.colors[r]?.[c]);
        }
      }
      return;
    }
    const period = columns + art.w;
    const fixed = layers.filter((l) => l.def.repeat === "once" && l !== layer && shown(l)).map((l) => ({ x: l.copies[0]?.x ?? 0, w: l.art.w, y: layerY(l), h: l.art.h }));
    for (const copy of layer.copies) {
      // Scrolled copies wrap round the strip, entering from one side as they leave the other.
      const x = shift === 0 ? copy.x : mod(copy.x + art.w + shift, period) - art.w;
      // A scattered copy never stands on a single-copy layer, whatever the order they are drawn in.
      if (def.repeat === "scatter" && fixed.some((f) => x < f.x + f.w && f.x < x + art.w && y < f.y + f.h && f.y < y + art.h)) continue;
      blit(grid, art, now + copy.phase * art.interval, x, y);
    }
  }

  function drawWaves(grid: Grid, fx: Fx): void {
    const pattern = [...(fx.def.pattern ?? "~")];
    const y = fx.def.row === "bottom" ? rows - 1 : 0;
    if (pattern.length === 0) return;
    const shift = Math.floor(((fx.def.speed ?? 1) * now) / 1000);
    for (let x = fx.region.c0; x < fx.region.c1; x++) put(grid, x, y, pattern[mod(x - shift, pattern.length)]!, fx.def.color);
  }

  interface Placed { a: Actor; art: Art; x: number; y: number }
  const placedActors = (): Placed[] => {
    const out: Placed[] = [];
    const path = scene.actors?.path ?? "swim";
    for (const a of actors.values()) {
      const art = facing(a.art, a.dir);
      if (!hasRoom(art, path)) continue;
      const at = pose(a);
      out.push({ a, art, x: Math.round(at.x), y: Math.round(at.y) });
    }
    return out;
  };

  function drawActor(grid: Grid, p: Placed): void {
    const { a } = p;
    const fade = a.leave?.kind === "fade" ? a.leave.t / a.leave.dur : 0;
    // A sprite never covers a wave row, even while it leaves through one.
    blit(grid, p.art, now, p.x, p.y, (gx, gy) => !waveRows.has(gy) && (fade === 0 || cellNoise(gx, gy, a.salt) >= fade));
  }

  // A label is left out for a frame when any of its cells would land on another sprite or another label.
  function drawLabel(grid: Grid, p: Placed, all: Placed[], taken: Array<[number, number, number]>): void {
    const { a, art } = p;
    if (a.leave || !scene.actors?.label) return;
    const text = [...a.taskId];
    const row = p.y + Math.floor(art.h / 2);
    const trailing = p.x - LABEL_GAP - text.length;
    const leading = p.x + art.w + LABEL_GAP;
    const free = (at: number) =>
      at >= 0 && at + text.length <= columns && !waveRows.has(row) &&
      !all.some((o) => o !== p && at < o.x + o.art.w && o.x < at + text.length && row >= o.y && row < o.y + o.art.h) &&
      !taken.some(([r, x0, x1]) => r === row && at < x1 && x0 < at + text.length);
    // The label trails the actor and moves to the other side when that side is not free.
    const order = a.dir > 0 ? [trailing, leading] : [leading, trailing];
    const at = order.find(free);
    if (at === undefined) return;
    taken.push([row, at, at + text.length]);
    const color = art.colors[Math.floor(art.h / 2)]?.find((c) => c !== undefined);
    text.forEach((ch, i) => put(grid, at + i, row, ch, color));
  }

  function draw(): Grid {
    const grid: Grid = [];
    for (let r = 0; r < rows; r++) grid.push(new Array<Cell>(columns).fill(EMPTY));
    if (columns === 0 || rows === 0) return grid;
    for (const fx of fxs) if (fx.def.type !== "waves") drawParticles(grid, fx);
    for (const layer of layers) drawLayer(grid, layer);
    for (const fx of fxs) if (fx.def.type === "waves") drawWaves(grid, fx);
    for (const v of visitors) if (v.cur) blit(grid, facing(v.art, v.cur.vx), now, v.cur.x, v.cur.y, (_, gy) => !waveRows.has(gy));
    const placed = placedActors();
    for (const p of placed) drawActor(grid, p);
    const taken: Array<[number, number, number]> = [];
    for (const p of placed) drawLabel(grid, p, placed, taken);
    for (const group of celebrations) for (const m of group) if (m.delay <= 0) blit(grid, facing(m.art, m.vx), now, m.x, m.y);
    return grid;
  }

  function setSize(next: { columns: number; rows: number }): void {
    const whole = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
    columns = whole(next.columns);
    rows = whole(next.rows);
    relayout();
  }

  setSize(size);

  return {
    tick(ms, workers, events) {
      syncWorkers(workers);
      if (events?.celebrate) startCelebration();
      let left = clamp(Number.isFinite(ms) ? ms : 0, 0, MAX_TICK_MS);
      while (left > 0) {
        const dt = Math.min(left, STEP_MS);
        advance(dt);
        left -= dt;
      }
    },
    draw,
    resize: setSize,
  };
}
