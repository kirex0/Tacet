import { useEffect, useMemo, useRef, useState } from "react";
import { effectiveMotion, type Appearance, type AppearanceState, type Motion } from "../../src/theme/appearance.ts";
import { resolveTheme, type ResolvedTheme } from "../../src/theme/resolve.ts";
import { Icon, Tile, useAction } from "./parts.tsx";
import { ScenePreview } from "./scene.tsx";
import type { ThemeEntry } from "./store.ts";
import { ACCENTS, applyResolved } from "./theme.ts";

const media = (query: string) => (typeof window === "undefined" ? undefined : window.matchMedia?.(query));

/** Follows a media query: it is view state, owned by the browser. */
function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => media(query)?.matches ?? false);
  useEffect(() => {
    const list = media(query);
    if (!list) return;
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => {
      list.removeEventListener("change", update);
    };
  }, [query]);
  return matches;
}

/** What went wrong with a theme's file, and which version is being used meanwhile. Null when the file is fine. */
export function brokenNote(entry: ThemeEntry): string | null {
  const first = entry.problems?.[0];
  if (!first) return null;
  const more = entry.problems!.length > 1 ? ` (and ${entry.problems!.length - 1} more)` : "";
  const label = { builtin: "The built-in", user: "Your", project: "This project's" }[entry.brokenSource ?? entry.source];
  const using = !entry.file ? "" : entry.brokenSource === entry.source ? "; using the last good version" : `; using the ${entry.source === "builtin" ? "built-in" : entry.source === "user" ? "user" : "project"} one`;
  return `${label} ${entry.id}.json could not be loaded: ${first.path}: ${first.message}${more}${using}`;
}

/** Things drawn for a moment without being chosen: a colour while it is being dragged, a theme while it is highlighted in the command list. */
export interface Preview { accent: string | null; themeId: string | null }
export const NO_PREVIEW: Preview = { accent: null, themeId: null };

/** Resolves the chosen theme for this browser and paints it. Returns what the rest of the app draws with. */
export function useAppearance(state: AppearanceState | null, explicitMotion: boolean, themes: ThemeEntry[] = [], preview: Preview = NO_PREVIEW): { theme: ResolvedTheme | null; mode: "dark" | "light"; motion: Motion } {
  const systemLight = useMedia("(prefers-color-scheme: light)");
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const chosen = state?.appearance;
  const mode = chosen && chosen.mode !== "auto" ? chosen.mode : systemLight ? "light" : "dark";
  const file = state?.theme.file;
  const id = state?.theme.id ?? "";
  const accent = chosen?.accent ?? null;
  const theme = useMemo(() => (file ? resolveTheme(id, file, { mode, caps: { depth: "truecolor", ascii: false }, accent, forGui: true }) : null), [id, file, mode, accent]);
  // The colours painted may be a preview; the theme returned (its scene, glyphs, motion) stays the chosen one.
  const previewEntry = preview.themeId && preview.themeId !== id ? themes.find((t) => t.id === preview.themeId && t.file) : undefined;
  const shownAccent = preview.accent ?? accent;
  const painted = useMemo(
    () => (previewEntry?.file ? resolveTheme(previewEntry.id, previewEntry.file, { mode, caps: { depth: "truecolor", ascii: false }, accent: shownAccent, forGui: true }) : file ? resolveTheme(id, file, { mode, caps: { depth: "truecolor", ascii: false }, accent: shownAccent, forGui: true }) : null),
    [previewEntry, id, file, mode, shownAccent],
  );
  const previewing = previewEntry !== undefined || preview.accent !== null;
  useEffect(() => {
    // A preview is not remembered for the next page load.
    if (painted) applyResolved(painted, shownAccent, !previewing);
  }, [painted, shownAccent, previewing]);
  const motion = chosen ? effectiveMotion(chosen.motion, { reduced, ssh: false, explicit: explicitMotion }) : "off";
  return { theme, mode, motion };
}

const ACCENT_SETTLE_MS = 300;
const SWATCHES = ["bg", "surface", "text", "accent", "success"] as const;

type Choice<T extends string> = Array<[value: T, label: string]>;

function Segmented<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: Choice<T>; onPick: (value: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <button key={option} type="button" aria-pressed={value === option} onClick={() => onPick(option)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** The theme cards, then mode, motion, scene size and the accent override. */
export function AppearanceSection({ state, themes, mode, onChange, onExplicitMotion, onPreviewAccent }: { state: AppearanceState; themes: ThemeEntry[]; mode: "dark" | "light"; onChange: (change: Partial<Appearance>) => Promise<unknown>; onExplicitMotion: () => void; onPreviewAccent: (accent: string | null) => void }) {
  const { error, run } = useAction();
  const set = (change: Partial<Appearance>) => run(onChange(change));
  const { appearance } = state;
  // A theme whose file broke is still usable while there is a file to use; only one that never loaded is out.
  const usable = themes.filter((t) => t.file);
  const broken = themes.filter((t) => !t.file && t.problems?.length);

  // Dragging the colour picker fires many times a second. The colour is shown at once, and sent once it has stopped moving.
  const settle = useRef<{ timer: number | undefined; colour: string | null }>({ timer: undefined, colour: null });
  const send = () => {
    const { colour } = settle.current;
    window.clearTimeout(settle.current.timer);
    settle.current = { timer: undefined, colour: null };
    if (colour) run(onChange({ accent: colour }).finally(() => onPreviewAccent(null)));
  };
  const drag = (colour: string) => {
    onPreviewAccent(colour);
    window.clearTimeout(settle.current.timer);
    settle.current = { timer: window.setTimeout(send, ACCENT_SETTLE_MS), colour };
  };
  // Leaving the screen with a colour still waiting sends it rather than losing it.
  useEffect(() => () => {
    if (settle.current.colour) send();
  }, []);
  const accent = appearance.accent;
  const preset = accent ? ACCENTS.find(([, colour]) => colour.toLowerCase() === accent.toLowerCase()) : undefined;

  return (
    <>
      <h2 className="label">Appearance</h2>
      <div className="theme-grid" role="group" aria-label="Theme">
        {usable.map((entry) => (
          <ThemeCard key={entry.id} entry={entry} mode={mode} chosen={entry.id === appearance.theme} onPick={() => set({ theme: entry.id })} />
        ))}
      </div>
      {broken.length > 0 && (
        <ul className="theme-problems">
          {broken.map((entry) => (
            <li key={entry.id}>
              <strong>{entry.name || entry.id}</strong> <span className="quiet">{brokenNote(entry)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="rows">
        <div className="card row">
          <Tile tone="accent">
            <Icon name="moon" size={22} />
          </Tile>
          <div className="row-main">
            <strong>Mode</strong>
            <p>Auto follows this device</p>
          </div>
          <Segmented label="Mode" value={appearance.mode} options={[["auto", "Auto"], ["dark", "Dark"], ["light", "Light"]]} onPick={(mode) => set({ mode })} />
        </div>
        <div className="card row">
          <Tile tone="accent">
            <Icon name="spark" size={22} />
          </Tile>
          <div className="row-main">
            <strong>Motion</strong>
            <p>Calm moves only what is working</p>
          </div>
          <Segmented label="Motion" value={appearance.motion} options={[["off", "Off"], ["calm", "Calm"], ["full", "Full"]]} onPick={(motion) => run(onChange({ motion }).then(onExplicitMotion))} />
        </div>
        <div className="card row">
          <Tile tone="accent">
            <Icon name="board" size={22} />
          </Tile>
          <div className="row-main">
            <strong>Scene</strong>
            <p>Shown at full motion</p>
          </div>
          <Segmented label="Scene" value={appearance.scene} options={[["off", "Off"], ["small", "Small"], ["tall", "Tall"]]} onPick={(scene) => set({ scene })} />
        </div>
        <div className="card row">
          <Tile tone="accent">
            <Icon name="spark" size={22} />
          </Tile>
          <div className="row-main">
            <strong>Accent colour</strong>
            <p>{accent ? (preset ? preset[0] : `Custom ${accent}`) : "The theme's own"}</p>
            {accent && (
              <button type="button" className="ghost" onClick={() => set({ accent: null })}>
                Use the theme's colour
              </button>
            )}
          </div>
          <div className="swatches" role="group" aria-label="Accent colour">
            {ACCENTS.map(([name, colour]) => (
              <button key={colour} type="button" className="swatch" style={{ background: colour }} aria-label={name} aria-pressed={preset?.[1] === colour} onClick={() => set({ accent: colour })} />
            ))}
            <label className="swatch custom" aria-label="Choose a custom colour" title="Custom colour">
              <input type="color" value={accent ?? ACCENTS[0]![1]} onChange={(e) => drag(e.target.value)} />
            </label>
          </div>
        </div>
      </div>
      {error && <p className="error block">{error}</p>}
    </>
  );
}

function ThemeCard({ entry, mode, chosen, onPick }: { entry: ThemeEntry; mode: "dark" | "light"; chosen: boolean; onPick: () => void }) {
  const resolved = useMemo(() => resolvedOf(entry, mode), [entry, mode]);
  const note = brokenNote(entry);
  const colours = SWATCHES.map((role) => resolved?.colors[role] ?? "transparent");
  return (
    <button type="button" className="theme-card" aria-pressed={chosen} onClick={onPick}>
      <span className="theme-swatches" aria-hidden="true">
        {colours.map((colour, index) => (
          <span key={index} style={{ background: colour }} />
        ))}
      </span>
      <strong>{entry.name}</strong>
      {entry.description && <span className="quiet">{entry.description}</span>}
      {note && <span className="quiet theme-note">{note}</span>}
      {resolved?.scene && <ScenePreview theme={resolved} />}
    </button>
  );
}

/** A theme that has only one mode shows that one; resolveTheme falls back to it. */
function resolvedOf(entry: ThemeEntry, mode: "dark" | "light"): ResolvedTheme | null {
  const file = entry.file;
  if (!file) return null;
  return resolveTheme(entry.id, file, { mode, caps: { depth: "truecolor", ascii: false }, forGui: true });
}
