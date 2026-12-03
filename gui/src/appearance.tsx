import { useEffect, useMemo, useRef, useState } from "react";
import { effectiveMotion, type Appearance, type AppearanceState, type CustomPalette, type Motion, type ResolvedPalette } from "../../src/theme/appearance.ts";
import { resolveTheme, type ResolvedTheme } from "../../src/theme/resolve.ts";
import { Icon, Tile, useAction } from "./parts.tsx";
import { asResolved, canAddPalette, coloursNote, deletePalette, fillPalette, HEX6, isTacetColours, paletteTiles, paletteWarnings, ROLE_GROUPS, savePalette, startPalette, withColour, type Mode, type PaletteTile } from "./palette.ts";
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

/** Things drawn for a moment without being chosen: a colour while it is being dragged, a theme's style while it is highlighted in the command list, a palette while it is being edited. */
export interface Preview { accent: string | null; themeId: string | null; palette: ResolvedPalette | null }
export const NO_PREVIEW: Preview = { accent: null, themeId: null, palette: null };

/** Resolves the chosen theme for this browser and paints it. Returns what the rest of the app draws with. */
export function useAppearance(state: AppearanceState | null, explicitMotion: boolean, themes: ThemeEntry[] = [], preview: Preview = NO_PREVIEW): { theme: ResolvedTheme | null; mode: "dark" | "light"; motion: Motion } {
  const systemLight = useMedia("(prefers-color-scheme: light)");
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const chosen = state?.appearance;
  const mode = chosen && chosen.mode !== "auto" ? chosen.mode : systemLight ? "light" : "dark";
  const file = state?.theme.file;
  const id = state?.theme.id ?? "";
  const accent = chosen?.accent ?? null;
  const palette = state?.palette ?? null;
  const theme = useMemo(() => (file ? resolveTheme(id, file, { mode, caps: { depth: "truecolor", ascii: false }, accent, forGui: true, palette }) : null), [id, file, mode, accent, palette]);
  // What is painted may be a preview; the theme returned (its scene, glyphs, motion) stays the chosen one.
  // A highlighted theme in the command list is a preview of its style: the colours chosen apart from it stay.
  const previewEntry = preview.themeId && preview.themeId !== id ? themes.find((t) => t.id === preview.themeId && t.file) : undefined;
  const shownAccent = preview.accent ?? accent;
  const shownPalette = preview.palette ?? palette;
  const painted = useMemo(() => {
    const [paintId, paintFile] = previewEntry?.file ? [previewEntry.id, previewEntry.file] : [id, file];
    return paintFile ? resolveTheme(paintId, paintFile, { mode, caps: { depth: "truecolor", ascii: false }, accent: shownAccent, forGui: true, palette: shownPalette }) : null;
  }, [previewEntry, id, file, mode, shownAccent, shownPalette]);
  const previewing = previewEntry !== undefined || preview.accent !== null || preview.palette !== null;
  useEffect(() => {
    // A preview is not remembered for the next page load.
    if (painted) applyResolved(painted, shownAccent, !previewing, isTacetColours(painted.id, shownPalette));
  }, [painted, shownAccent, previewing, shownPalette]);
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

/** Style and animations (the theme cards), then colours, mode, motion, scene size and the accent override. */
export function AppearanceSection({ state, themes, mode, onChange, onExplicitMotion, onPreviewAccent, onPreviewPalette }: { state: AppearanceState; themes: ThemeEntry[]; mode: "dark" | "light"; onChange: (change: Partial<Appearance>) => Promise<unknown>; onExplicitMotion: () => void; onPreviewAccent: (accent: string | null) => void; onPreviewPalette: (palette: ResolvedPalette | null) => void }) {
  const { error, run } = useAction();
  const set = (change: Partial<Appearance>) => run(onChange(change));
  const { appearance } = state;
  // The palette being edited, if any. It is view state: nothing is kept until Save.
  const [editing, setEditing] = useState<{ palette: CustomPalette; isNew: boolean } | null>(null);
  const palette = editing ? asResolved(editing.palette) : state.palette ?? null;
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
      <div className="appearance-sub">
        <h3>Style and animations</h3>
        <p className="quiet">Borders, the moving scene and the little animations. These keep their shape in any colours.</p>
      </div>
      <div className="theme-grid" role="group" aria-label="Style and animations">
        {usable.map((entry) => (
          <ThemeCard key={entry.id} entry={entry} mode={mode} palette={palette} chosen={entry.id === appearance.theme} onPick={() => set({ theme: entry.id })} />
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
      <div className="appearance-sub">
        <h3>Colours</h3>
        <p className="quiet">{coloursNote(state.palette, appearance.palette, state.theme.file.name)}. Pick any colours with any style.</p>
      </div>
      <PaletteChooser
        state={state}
        themes={themes}
        mode={mode}
        editing={editing}
        onPick={(id) => set({ palette: id })}
        onEdit={setEditing}
        onSave={(p) => run(onChange(savePalette(appearance, p)).then(() => setEditing(null)))}
        onDelete={(id) => run(onChange(deletePalette(appearance, id)).then(() => setEditing(null)))}
        onPreview={onPreviewPalette}
      />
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
            <p>{accent ? (preset ? preset[0] : `Custom ${accent}`) : "The chosen colours' own"}</p>
            {accent && (
              <button type="button" className="ghost" onClick={() => set({ accent: null })}>
                Use the chosen colours' accent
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


const CAPS = { depth: "truecolor", ascii: false } as const;

function ThemeCard({ entry, mode, palette, chosen, onPick }: { entry: ThemeEntry; mode: Mode; palette: ResolvedPalette | null; chosen: boolean; onPick: () => void }) {
  const resolved = useMemo(() => resolvedOf(entry, mode, palette), [entry, mode, palette]);
  const note = brokenNote(entry);
  const colours = SWATCHES.map((role) => resolved?.colors[role] ?? "transparent");
  return (
    <button type="button" className="theme-card" aria-pressed={chosen} onClick={onPick}>
      {/* The dots are the theme's own colours; with other colours chosen they would say something untrue, so the scene shows what you get. */}
      {!palette && (
        <span className="theme-swatches" aria-hidden="true">
          {colours.map((colour, index) => (
            <span key={index} style={{ background: colour }} />
          ))}
        </span>
      )}
      <strong>{entry.name}</strong>
      {entry.description && <span className="quiet">{entry.description}</span>}
      {note && <span className="quiet theme-note">{note}</span>}
      {resolved?.scene && <ScenePreview theme={resolved} />}
    </button>
  );
}

/** A theme that has only one mode shows that one; resolveTheme falls back to it. */
function resolvedOf(entry: ThemeEntry, mode: Mode, palette: ResolvedPalette | null): ResolvedTheme | null {
  const file = entry.file;
  if (!file) return null;
  return resolveTheme(entry.id, file, { mode, caps: CAPS, forGui: true, palette });
}

/** The colours drawn for the chosen style in both modes, so a new palette starts as a copy of what is on screen. */
const drawnBoth = (state: AppearanceState, palette: ResolvedPalette | null) => ({
  dark: resolveTheme(state.theme.id, state.theme.file, { mode: "dark", caps: CAPS, forGui: true, palette }).colors,
  light: resolveTheme(state.theme.id, state.theme.file, { mode: "light", caps: CAPS, forGui: true, palette }).colors,
});

/** Choose where the colours come from, or make colours of your own. */
function PaletteChooser({ state, themes, mode, editing, onPick, onEdit, onSave, onDelete, onPreview }: { state: AppearanceState; themes: ThemeEntry[]; mode: Mode; editing: { palette: CustomPalette; isNew: boolean } | null; onPick: (id: string) => void; onEdit: (editing: { palette: CustomPalette; isNew: boolean } | null) => void; onSave: (palette: CustomPalette) => void; onDelete: (id: string) => void; onPreview: (palette: ResolvedPalette | null) => void }) {
  const { appearance } = state;
  const current = state.palette?.id ?? "theme";
  const tiles = paletteTiles(themes, state.theme.id, appearance.customPalettes, mode);
  const make = () => onEdit({ palette: startPalette("My colours", appearance.customPalettes.map((p) => p.id), drawnBoth(state, state.palette ?? null)), isNew: true });
  const edit = (p: CustomPalette) => onEdit({ palette: fillPalette(p, drawnBoth(state, { id: `custom:${p.id}`, name: p.name, colors: p.colors })), isNew: false });
  return (
    <>
      <div className="theme-grid palette-grid" role="group" aria-label="Colours">
        {tiles.map((tile) => (
          <div className="palette-item" key={tile.id}>
            <PaletteTileButton tile={tile} chosen={tile.id === current} onPick={() => onPick(tile.id)} />
            {tile.kind === "custom" && (
              <button type="button" className="ghost" onClick={() => edit(appearance.customPalettes.find((p) => `custom:${p.id}` === tile.id)!)}>
                Edit {tile.name}
              </button>
            )}
          </div>
        ))}
        {canAddPalette(appearance.customPalettes) && (
          <button type="button" className="theme-card palette-tile palette-new" disabled={editing !== null} onClick={make}>
            <strong>Make your own</strong>
            <span className="quiet">Starts as a copy of the colours you see now</span>
          </button>
        )}
      </div>
      {editing && <PaletteEditor key={editing.palette.id} initial={editing.palette} isNew={editing.isNew} mode={mode} onSave={onSave} onCancel={() => onEdit(null)} onDelete={onDelete} onPreview={onPreview} />}
    </>
  );
}

function PaletteTileButton({ tile, chosen, onPick }: { tile: PaletteTile; chosen: boolean; onPick: () => void }) {
  return (
    <button type="button" className="theme-card palette-tile" aria-pressed={chosen} onClick={onPick}>
      <span className="theme-swatches" aria-hidden="true">
        {tile.swatches.map((colour, index) => (
          <span key={index} style={{ background: colour }} />
        ))}
      </span>
      <strong>{tile.kind === "from" ? `${tile.name} colours` : tile.name}</strong>
      {tile.kind === "theme" && <span className="quiet">Whatever the style comes with</span>}
    </button>
  );
}

/** A colour picker and its hex value; a typed value that is not a colour is flagged and not applied. */
function ColourField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => {
    setText(value);
  }, [value]);
  return (
    <div className="colour-field">
      <label>
        <span>{label}</span>
        <input type="color" value={HEX6.test(value) ? value : "#000000"} onChange={(e) => onChange(e.target.value)} />
      </label>
      <input
        className="hex"
        value={text}
        maxLength={7}
        spellCheck={false}
        aria-label={`${label}, as a hex colour`}
        aria-invalid={!HEX6.test(text)}
        onChange={(e) => {
          setText(e.target.value);
          if (HEX6.test(e.target.value)) onChange(e.target.value);
        }}
      />
    </div>
  );
}

function PaletteEditor({ initial, isNew, mode, onSave, onCancel, onDelete, onPreview }: { initial: CustomPalette; isNew: boolean; mode: Mode; onSave: (palette: CustomPalette) => void; onCancel: () => void; onDelete: (id: string) => void; onPreview: (palette: ResolvedPalette | null) => void }) {
  const [draft, setDraft] = useState(initial);
  const [editMode, setEditMode] = useState<Mode>(mode);
  const [confirm, setConfirm] = useState(false);
  // The page shows the colours as they are edited; closing the editor puts the chosen ones back.
  useEffect(() => {
    onPreview(asResolved(draft));
  }, [draft]);
  useEffect(() => () => {
    onPreview(null);
  }, []);
  const warnings = (["dark", "light"] as const).flatMap((m) => paletteWarnings(draft, m).map((w) => ({ ...w, mode: m })));
  const set = draft.colors[editMode] ?? {};
  return (
    <section className="card palette-editor" aria-label={isNew ? "New colours" : `Edit ${initial.name}`}>
      <div className="palette-editor-head">
        <label className="palette-name">
          <span>Name</span>
          <input value={draft.name} maxLength={40} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
        <Segmented label="Colours for" value={editMode} options={[["dark", "Dark"], ["light", "Light"]]} onPick={setEditMode} />
      </div>
      <p className="quiet">These are the colours used in {editMode} mode. Dark and light are saved together.</p>
      <div className="palette-groups">
        {ROLE_GROUPS.map((group) => (
          <fieldset key={group.title}>
            <legend>{group.title}</legend>
            {group.roles.map(([role, label]) => (
              <ColourField key={role} label={label} value={set[role] ?? ""} onChange={(value) => setDraft((now) => withColour(now, editMode, role, value))} />
            ))}
          </fieldset>
        ))}
      </div>
      {warnings.length > 0 && (
        <ul className="palette-warnings" aria-label="Colours that may be hard to read">
          {warnings.map((w) => (
            <li key={`${w.mode}-${w.role}`}>
              {w.mode === "dark" ? "Dark" : "Light"}: {w.text}
            </li>
          ))}
        </ul>
      )}
      <div className="palette-actions">
        <button type="button" disabled={draft.name.trim() === ""} onClick={() => onSave({ ...draft, name: draft.name.trim() })}>
          {isNew ? "Save and use" : "Save"}
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
        {!isNew && !confirm && (
          <button type="button" className="danger" onClick={() => setConfirm(true)}>
            Delete
          </button>
        )}
        {!isNew && confirm && (
          <>
            <span className="quiet">Delete {initial.name}?</span>
            <button type="button" className="danger" onClick={() => onDelete(initial.id)}>
              Yes, delete
            </button>
            <button type="button" className="ghost" onClick={() => setConfirm(false)}>
              Keep it
            </button>
          </>
        )}
      </div>
    </section>
  );
}