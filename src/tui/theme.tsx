/**
 * What the terminal UI needs from a resolved theme: text attributes for a role, a titled border line and
 * a worker row that stays inside its pane. Kept apart from app.tsx so it can be tested without Ink.
 */
import { createContext } from "react";
import type { ConductorState, WorkerInfo } from "../core/types.js";
import type { ResolvedTheme } from "../theme/resolve.js";
import type { DisplayState, Role } from "../theme/schema.js";
import { displayState } from "../theme/states.js";

export interface Paint { color?: string; bold?: boolean; dimColor?: boolean; inverse?: boolean }

/** Ink text props for a role: the colour, or the stand-in attribute when there is no colour. */
export function paint(theme: ResolvedTheme, role: Role): Paint {
  const color = theme.colors[role];
  if (color !== undefined) return { color };
  switch (theme.plain[role]) {
    case "bold": return { bold: true };
    case "dim": return { dimColor: true };
    case "inverse": return { inverse: true };
    default: return {};
  }
}

// Every component sits under a provider in app.tsx; the placeholder default is never read.
export const ThemeContext = createContext<ResolvedTheme>(undefined as unknown as ResolvedTheme);

const cells = (text: string) => [...text];
const cutTo = (theme: ResolvedTheme, text: string, width: number) => {
  const all = cells(text);
  return all.length <= width ? text : width <= 0 ? "" : `${all.slice(0, width - 1).join("")}${theme.glyphs.more}`;
};

/** A top border with the title set into it: "┌ Tacet ──────┐", cut to width. */
export function titledTop(theme: ResolvedTheme, title: string, width: number): string {
  const { topLeft, top, topRight } = theme.borders;
  if (width < 2) return cells(topLeft).slice(0, Math.max(0, width)).join("");
  const inner = width - 2;
  const label = title && inner >= 3 ? ` ${cutTo(theme, title, inner - 2)} ` : "";
  return topLeft + label + top.repeat(inner - cells(label).length) + topRight;
}

/** A horizontal rule with a title set into it: "─ Tacet ──────", with no corner/vertical walls. */
export function titledRule(theme: ResolvedTheme, title: string, width: number): string {
  const { top } = theme.borders;
  if (width <= 0) return "";
  if (!title || width < 4) return top.repeat(width);
  const label = ` ${cutTo(theme, title, Math.max(1, width - 4))} `;
  const rest = Math.max(0, width - 1 - cells(label).length);
  return top + label + top.repeat(rest);
}

const STATE_ROLE: Record<DisplayState, Role> = {
  starting: "accent", running: "accent", stopping: "accent",
  waiting: "warning",
  idle: "success", done: "success",
  failed: "danger",
  stopped: "textFaint",
};

const fit = (text: string, width: number) => cells(text).slice(0, Math.max(0, width)).join("").padEnd(Math.max(0, width));

/** One worker row as fixed-width pieces: glyph (theme.workerWidth), task id, state word, the rest. Never wider than width. */
export function workerRow(theme: ResolvedTheme, worker: WorkerInfo, glyph: string, width: number, label?: string): { glyph: string; task: string; word: string; rest: string; role: Role } {
  const shown = displayState(worker);
  // A worker that stopped working with a blocked report (it said so, or its checks failed) needs a person; it must not read as idle.
  const blocked = shown === "idle" && worker.lastReport?.status === "blocked";
  // The three single spaces between the four pieces are part of the budget.
  let room = Math.max(0, width - theme.workerWidth - 3);
  const wordWidth = Math.min(8, room);
  room -= wordWidth;
  // The label first, since it says what the worker is for; the cut takes the agent and id before it.
  const restFull = `${label ? `${label} · ` : ""}${worker.agent} ${worker.id}`;
  const task = cells(worker.taskId).length;
  const taskWidth = Math.min(task, Math.max(room - cells(restFull).length, Math.floor(room / 2)));
  const restWidth = Math.min(cells(restFull).length, room - taskWidth);
  return {
    glyph: fit(glyph, theme.workerWidth),
    task: cutTo(theme, worker.taskId, taskWidth),
    word: fit(blocked ? "blocked" : shown, wordWidth),
    rest: cutTo(theme, restFull, restWidth),
    role: blocked ? "warning" : STATE_ROLE[shown],
  };
}

/** Ink Box props for a border drawn from the theme: its characters, and the role's colour or dimming. */
export function borderProps(theme: ResolvedTheme, role: Role): { borderStyle: ResolvedTheme["borders"]; borderColor?: string; borderDimColor?: boolean } {
  const { color, dimColor } = paint(theme, role);
  return { borderStyle: theme.borders, ...(color ? { borderColor: color } : {}), ...(dimColor ? { borderDimColor: true } : {}) };
}

/** When "thinking" began: the moment the conductor left idle, kept through later busy states. */
export function thinkingSince(before: { state: ConductorState; since: number }, next: ConductorState, at: number, fallback = Date.now()): number {
  if (next === "idle") return 0;
  if (before.state !== "idle" && before.since > 0) return before.since;
  return Number.isNaN(at) ? fallback : at;
}

/** True only for an event stamped after the mount; a time that cannot be read counts as old. */
export function isFresh(at: string, mountedAt: number): boolean {
  return Date.parse(at) > mountedAt;
}
