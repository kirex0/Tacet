import { useEffect, useReducer, useState } from "react";
import type { Appearance, AppearanceState } from "../../src/theme/appearance.ts";
import type { ThemeFile, ThemeProblem } from "../../src/theme/schema.ts";
import { clearLegacyChoice, legacyChange, readLegacyChoice } from "./theme.ts";
import type { Card, ChatBlock, ConductorState, GatewayEvent, ModelSettings, Rule, ScheduleInfo, ScheduleRun, WorkerInfo } from "../../src/core/types.ts";

/** One row of GET /v1/themes. Declared here because the gateway's own type lives in a file that uses Node. */
export interface ThemeEntry {
  id: string;
  name: string;
  description?: string;
  source: "builtin" | "user" | "project";
  modes: Array<"dark" | "light">;
  hasScene: boolean;
  file?: ThemeFile;
  problems?: ThemeProblem[];
  /** With problems: the source of the file that failed, when a lower one is in use instead. */
  brokenSource?: "builtin" | "user" | "project";
}

export interface Settings {
  projectRoot: string;
  trustMode: string;
  conductorProfile: string | null;
  conductorState: ConductorState;
  defaultWorkerProfile: string | null;
  maxWorkers: number;
  alwaysHuman: string[];
  budget: { maxTurnsPerTask?: number; maxTurnsPerDay?: number };
  checks: Array<{ name: string; command: string }>;
  watch: { repeatLimit: number; silentMinutes: number; maxTurnMinutes: number };
  review: "optional" | "required" | "off";
  schedules: ScheduleInfo[];
  models: ModelSettings;
  notify: { afterSeconds: number; includeBody: boolean } | null;
  turnsToday: number;
  profiles: Array<{ name: string; agent: string; tags: string[]; available: boolean }>;
  rules: Rule[];
  appearance: AppearanceState;
}

export { initial, reduce, type Line, type State } from "./reducer.ts";
import { initial, reduce, type State } from "./reducer.ts";

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/v1${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const parsed = (await response.json()) as { ok: boolean; result?: T; error?: string };
  if (!parsed.ok) throw Object.assign(new Error(parsed.error ?? `request failed (${response.status})`), { status: response.status });
  return parsed.result as T;
}

export type Connection = "loading" | "signed-out" | "live" | "reconnecting";

export function useGateway() {
  const [state, dispatch] = useReducer(reduce, initial);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [connection, setConnection] = useState<Connection>("loading");
  const [themes, setThemes] = useState<ThemeEntry[]>([]);

  useEffect(() => {
    let source: EventSource | undefined;
    let closed = false;
    const loadThemes = () => {
      api<ThemeEntry[]>("GET", "/themes")
        .then((list) => {
          if (closed) return;
          setThemes(list);
        })
        .catch(() => {});
    };
    api<Settings>("GET", "/state")
      .then((snapshot) => {
        if (closed) return;
        setSettings(snapshot);
        dispatch({ type: "snapshot", rules: snapshot.rules, models: snapshot.models, schedules: snapshot.schedules });
        dispatch({ type: "appearance", appearance: snapshot.appearance });
        loadThemes();
        // Choices made in this browser before themes moved to the gateway are sent once and then forgotten.
        // Only fields the gateway still has at their defaults, so a stale browser never overwrites a later choice.
        const change = legacyChange(readLegacyChoice(), snapshot.appearance.appearance);
        if (!change) clearLegacyChoice();
        else api("PUT", "/appearance", change).then(clearLegacyChoice, () => {});
        // Runs are not in the snapshot: load each schedule's history once; events keep it current after that.
        for (const schedule of snapshot.schedules) {
          api<ScheduleRun[]>("GET", `/schedules/${encodeURIComponent(schedule.name)}/runs`)
            .then((runs) => !closed && dispatch({ type: "runs", name: schedule.name, runs }))
            .catch(() => {});
        }
        // EventSource resends the last event id on reconnect, so nothing is missed or repeated.
        source = new EventSource("/v1/events?after=0");
        source.onopen = () => setConnection("live");
        source.onerror = () => {
          setConnection("reconnecting");
          // A reconnect replays what was missed; that is history too, until the stream says it is done.
          dispatch({ type: "ready", ready: false });
        };
        // Appearance is a named event with no id: it is sent on connect and on every change, and does not come through onmessage.
        source.addEventListener("appearance", (message) => {
          const { note, ...next } = JSON.parse((message as MessageEvent<string>).data) as AppearanceState & { note?: string };
          dispatch({ type: "appearance", appearance: next });
          if (note) dispatch({ type: "note", text: note, at: new Date().toISOString() });
          // Theme files are added, changed and removed while the page is open, and the gateway tells us every time: read the list again.
          loadThemes();
        });
        // Sent once the stored events have all been replayed; it is not an event and has no id.
        source.addEventListener("ready", () => dispatch({ type: "ready", ready: true }));
        source.onmessage = (message) => {
          const event = JSON.parse(message.data) as GatewayEvent;
          dispatch({ type: "event", event });
          if (event.type === "card.raised") notify(event);
        };
      })
      .catch((error: { status?: number }) => setConnection(error.status === 401 ? "signed-out" : "reconnecting"));
    return () => {
      closed = true;
      source?.close();
    };
  }, []);

  const setAppearance = (change: Partial<Appearance>) =>
    api<AppearanceState>("PUT", "/appearance", change).then((next) => {
      dispatch({ type: "appearance", appearance: next });
      return next;
    });

  return { state, settings, connection, themes, setAppearance };
}

/** A desktop notification for a new card, when the tab is in the background and the user allowed it. */
function notify(event: Extract<GatewayEvent, { type: "card.raised" }>): void {
  const fresh = Date.now() - Date.parse(event.at) < 10_000;
  if (!fresh || !document.hidden || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  new Notification(event.card.title, { body: event.card.body, tag: event.card.id });
}
