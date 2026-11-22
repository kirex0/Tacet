/**
 * The appearance settings both surfaces share, and the rules that turn them into what is drawn.
 * Pure: the GUI imports this file, so it uses no Node APIs.
 */
import type { ThemeFile } from "./schema.js";

export type Motion = "off" | "calm" | "full";
export interface Appearance {
  theme: string;
  mode: "auto" | "dark" | "light";
  motion: Motion;
  scene: "off" | "small" | "tall";
  idleMinutes: number;
  paintBackground: boolean;
  accent: string | null;
}

export const DEFAULT_APPEARANCE: Appearance = { theme: "tacet", mode: "auto", motion: "calm", scene: "small", idleMinutes: 5, paintBackground: false, accent: null };

export interface AppearanceState {
  appearance: Appearance;
  theme: { id: string; file: ThemeFile };
}

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed as readonly unknown[]).includes(value) ? (value as T) : fallback;

/** Stored settings are hand-editable, so each bad or missing field takes its default instead of failing the whole object. */
export function parseAppearance(value: unknown): Appearance {
  const d = DEFAULT_APPEARANCE;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ...d };
  const v = value as Record<string, unknown>;
  return {
    theme: typeof v.theme === "string" && v.theme !== "" ? v.theme : d.theme,
    mode: pick(v.mode, ["auto", "dark", "light"], d.mode),
    motion: pick(v.motion, ["off", "calm", "full"], d.motion),
    scene: pick(v.scene, ["off", "small", "tall"], d.scene),
    idleMinutes: typeof v.idleMinutes === "number" && Number.isInteger(v.idleMinutes) && v.idleMinutes >= 0 ? v.idleMinutes : d.idleMinutes,
    paintBackground: typeof v.paintBackground === "boolean" ? v.paintBackground : d.paintBackground,
    accent: typeof v.accent === "string" && /^#[0-9a-fA-F]{6}$/.test(v.accent) ? v.accent : null,
  };
}

/** A reduced-motion signal beats everything but an explicit request; ssh only lowers full to calm. */
export function effectiveMotion(stored: Motion, signals: { reduced: boolean; ssh: boolean; explicit: boolean }): Motion {
  if (signals.explicit) return stored;
  if (signals.reduced) return "off";
  if (signals.ssh && stored === "full") return "calm";
  return stored;
}

/** Scenes are drawn only at full motion and only when the window has room for them. */
export function sceneRows(appearance: Appearance, motion: Motion, size: { columns: number; rows: number }): 0 | 4 | 8 {
  if (motion !== "full" || appearance.scene === "off") return 0;
  if (size.columns < 80 || size.rows < 30) return 0;
  return appearance.scene === "tall" && size.rows >= 40 ? 8 : 4;
}
