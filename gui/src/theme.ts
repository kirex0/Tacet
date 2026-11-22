export type Theme = "dark" | "light";

const KEY = "tacet.theme";

/** The viewer's saved choice, or the system's setting when they have not chosen. */
export function storedTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Storage can be unavailable (private windows); fall through to the system setting.
  }
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export const ACCENTS: Array<[name: string, colour: string]> = [
  ["Blue", "#2f7df6"],
  ["Teal", "#12b5a0"],
  ["Cyan", "#0fb3e0"],
  ["Orange", "#f47b20"],
  ["Pink", "#e8478f"],
  ["Lime", "#7fc41c"],
];
const ACCENT_KEY = "tacet.accent";
const HEX = /^#[0-9a-f]{6}$/i;

export function storedAccent(): string {
  try {
    const saved = localStorage.getItem(ACCENT_KEY);
    if (saved && HEX.test(saved)) return saved;
  } catch {
    // Fall through to the default.
  }
  return ACCENTS[0]![1];
}

/** Sets the accent everything else is derived from, and picks black or white text to sit on it. */
export function applyAccent(colour: string, remember = false): void {
  if (!HEX.test(colour)) return;
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255) as [number, number, number];
  const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  const root = document.documentElement.style;
  root.setProperty("--accent-base", colour);
  root.setProperty("--on-accent", luminance > 0.42 ? "#101014" : "#ffffff");
  if (!remember) return;
  try {
    localStorage.setItem(ACCENT_KEY, colour);
  } catch {
    // The choice still applies for this visit.
  }
}

export function applyTheme(theme: Theme, remember = false): void {
  document.documentElement.dataset.theme = theme;
  if (!remember) return;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // The choice still applies for this visit.
  }
}
