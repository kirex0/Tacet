import { useEffect, useReducer, useState } from "react";
import type { Appearance, AppearanceState } from "../../src/theme/appearance.ts";
import type { ThemeFile, ThemeProblem } from "../../src/theme/schema.ts";
import { afterRestart, decide, probeOf, type Decision, type Link } from "./connection.ts";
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
  /** Absent on an older gateway, which is a native one. */
  mode?: "native" | "headless";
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

export type Connection = "loading" | Link;

export function useGateway() {
  const [state, dispatch] = useReducer(reduce, initial);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [connection, setConnection] = useState<Connection>("loading");
  /** This page had a working sign-in before the link was lost, so a later "signed out" is a restart. View state only. */
  const [hadSignIn, setHadSignIn] = useState(false);
  const [themes, setThemes] = useState<ThemeEntry[]>([]);

  useEffect(() => {
    let source: EventSource | undefined;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Probes in a row since the stream last worked. */
    let attempt = 0;
    /** The newest event the stream gave, so a stream opened again asks only for what is after it. */
    let lastId = 0;
    let first = true;
    const loadThemes = () => {
      api<ThemeEntry[]>("GET", "/themes")
        .then((list) => {
          if (closed) return;
          setThemes(list);
        })
        .catch(() => {});
    };
    const apply = (snapshot: Settings) => {
      setSettings(snapshot);
      dispatch({ type: "snapshot", rules: snapshot.rules, models: snapshot.models, schedules: snapshot.schedules });
      dispatch({ type: "appearance", appearance: snapshot.appearance });
      loadThemes();
    };
    const openStream = () => {
      source?.close();
      // EventSource resends the last event id on its own reconnects, so nothing is missed or repeated.
      source = new EventSource(`/v1/events?after=${lastId}`);
      source.onopen = () => {
        attempt = 0;
        clearTimeout(timer);
        setHadSignIn(true);
        setConnection("live");
      };
      source.onerror = () => {
        // A reconnect replays what was missed; that is history too, until the stream says it is done.
        dispatch({ type: "ready", ready: false });
        // The browser does not say why. Ask a signed-in route, once now and then on a backoff, until the stream is back.
        clearTimeout(timer);
        probe();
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
        lastId = Math.max(lastId, event.seq);
        dispatch({ type: "event", event });
        if (event.type === "card.raised") notify(event);
      };
    };
    /** Asks the gateway one thing the page already asks at load, and acts on what the answer says. */
    const probe = () => {
      attempt++;
      api<Settings>("GET", "/state").then(
        (snapshot) => {
          // The stream came back while this was in flight: nothing to decide.
          if (closed || source?.readyState === EventSource.OPEN) return;
          if (first) return start(snapshot);
          apply(snapshot);
          settle(decide("ok", attempt, source?.readyState === EventSource.CLOSED));
        },
        (failure: { status?: number }) => {
          if (closed || source?.readyState === EventSource.OPEN) return;
          settle(decide(probeOf(failure), attempt, false));
        },
      );
    };
    const settle = (decision: Decision) => {
      setConnection(decision.link);
      if (decision.reopen) openStream();
      clearTimeout(timer);
      if (decision.retryMs !== null) timer = setTimeout(probe, decision.retryMs);
    };
    const start = (snapshot: Settings) => {
      first = false;
      apply(snapshot);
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
      attempt = 0;
      openStream();
    };
    probe();
    return () => {
      closed = true;
      clearTimeout(timer);
      source?.close();
    };
  }, []);

  const setAppearance = (change: Partial<Appearance>) =>
    api<AppearanceState>("PUT", "/appearance", change).then((next) => {
      dispatch({ type: "appearance", appearance: next });
      return next;
    });

  return { state, settings, connection, restarted: afterRestart(connection, hadSignIn), themes, setAppearance };
}

/** A desktop notification for a new card, when the tab is in the background and the user allowed it. */
function notify(event: Extract<GatewayEvent, { type: "card.raised" }>): void {
  const fresh = Date.now() - Date.parse(event.at) < 10_000;
  if (!fresh || !document.hidden || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  new Notification(event.card.title, { body: event.card.body, tag: event.card.id });
}
