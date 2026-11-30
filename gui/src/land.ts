/**
 * Landing a task in the person's branch, as far as the page is concerned and with no DOM: the chat's two lines, the words on
 * the task row, what the Land button is doing, and how a card's options are styled.
 */
import type { Card, GatewayEvent, TaskSummary } from "../../src/core/types.js";

type Landed = Extract<GatewayEvent, { type: "task.landed" }>;
type LandFailed = Extract<GatewayEvent, { type: "task.land_failed" }>;

/** `<task> is now in <branch> (<first 7 of sha>).` */
export const landedLine = (event: Pick<Landed, "task" | "branch" | "sha">): string => `${event.task} is now in ${event.branch} (${event.sha.slice(0, 7)}).`;

/** The gateway's own sentence. It is an error line when something was left changed: `restored` is false. */
export const landFailedLine = (event: Pick<LandFailed, "reason" | "restored">): { text: string; error: boolean } => ({ text: event.reason, error: !event.restored });

/** The branch a task's work is on. Must match the gateway's `slug` in src/git/worktree.ts, which uses Node and cannot be loaded here. */
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "task";
export const integrationBranch = (task: string): string => `tacet/${slug(task)}`;

/** The task row's tooltip for its outcome: where the work is, when it is not in the person's branch yet. */
export function outcomeTitle(task: Pick<TaskSummary, "task" | "landing" | "landBranch">): string | undefined {
  if (task.landing !== "unlanded") return undefined;
  return `Its work is on ${integrationBranch(task.task)}, not in ${task.landBranch ?? "your branch"}.`;
}

/** What the page knows about its own request to land a task. `sinceSeq` is the newest event it had seen when it asked. */
export type LandRequest = { phase: "idle" } | { phase: "sending" } | { phase: "checking"; sinceSeq: number };

export interface LandButton {
  show: boolean;
  label: string;
  disabled: boolean;
  /** Says which task and which branch, since many of these stand on one page. */
  name: string;
}

/**
 * The Land button on a task row. It is not there when the task cannot be landed or the gateway is down. While the request is out it is
 * disabled; while the project's checks run it reads "Checking…" until an event about landing this task (its card, a failure, the merge)
 * is newer than the request. `landSeen` is the sequence number of the latest such event, if any.
 */
export function landButton(task: Pick<TaskSummary, "task" | "canLand" | "landBranch">, request: LandRequest, landSeen: number | undefined, down: boolean): LandButton {
  const branch = task.landBranch ?? "your branch";
  const hidden: LandButton = { show: false, label: "", disabled: true, name: "" };
  if (down || !task.canLand) return hidden;
  const checking = request.phase === "checking" && (landSeen === undefined || landSeen <= request.sinceSeq);
  if (checking) return { show: true, label: "Checking…", disabled: true, name: `Checking ${task.task} before landing it in ${branch}` };
  return { show: true, label: `Land in ${branch}`, disabled: request.phase === "sending", name: `Land ${task.task} in ${branch}` };
}

/** What a refusal belongs to: it is shown until the row's state changes, and then it is out of date. */
export const landRowKey = (task: Pick<TaskSummary, "outcome" | "canLand" | "landBranch" | "lastActivity" | "landing">): string =>
  [task.outcome, task.landing, task.canLand, task.landBranch, task.lastActivity].join("|");

export const visibleLandProblem = (problem: { text: string; key: string } | undefined, key: string): string | undefined => (problem && problem.key === key ? problem.text : undefined);

export type OptionRole = "primary" | "caution";

/**
 * How a card's options are styled, by option id. The card's own default option is the primary one and the others are cautious. With no
 * default, a `land` card's first option (the merge) is primary and the rest are plain; other cards style nothing.
 */
export function optionRoles(card: Pick<Card, "kind" | "options" | "defaultOption">): Record<string, OptionRole | undefined> {
  const roles: Record<string, OptionRole | undefined> = {};
  const known = card.defaultOption !== undefined && card.options.some((o) => o.id === card.defaultOption);
  for (const [index, option] of card.options.entries()) {
    if (known) roles[option.id] = option.id === card.defaultOption ? "primary" : "caution";
    else if (card.kind === "land" && index === 0) roles[option.id] = "primary";
  }
  return roles;
}
