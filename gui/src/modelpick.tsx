import { useEffect, useRef, useState } from "react";
import type { ModelChoice, ModelSettings } from "../../src/core/types.ts";
import { Icon, useAction } from "./parts.tsx";
import { api } from "./store.ts";

type Catalogue = Record<string, string[]>;
type Details = Record<string, ModelChoice[]>;

// What the agent calls each model. An id is often only an alias ("opus"); the name ("Opus 5.5") says which model it is.
let details: Details = {};
/** The agent's own name for each of a profile's models, by id. Empty until the catalogue has loaded. */
export function modelNames(profile: string | null): Record<string, string> {
  return Object.fromEntries((profile ? (details[profile] ?? []) : []).flatMap((m) => (m.name ? [[m.id, m.name]] : [])));
}

// What the agents offer is asked once per page load and shared. The first request can take a few seconds
// because it starts the agent briefly. A failure is forgotten so the next visit asks again.
let asked: Promise<Catalogue> | null = null;
function loadCatalogue(): Promise<Catalogue> {
  asked ??= api<{ catalogue: Catalogue; details?: Details }>("GET", "/models")
    .then((read) => {
      details = read.details ?? {};
      return read.catalogue;
    })
    .catch((problem) => {
      asked = null;
      throw problem;
    });
  return asked;
}

/** null while loading, "failed" when the agent could not be asked. */
export function useCatalogue(wanted: boolean): Catalogue | "failed" | null {
  const [catalogue, setCatalogue] = useState<Catalogue | "failed" | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    loadCatalogue().then(
      (read) => current && setCatalogue(read),
      () => current && setCatalogue("failed"),
    );
    return () => {
      current = false;
    };
  }, [wanted]);
  return catalogue;
}

/** The conductor's model, in the composer's footer. What is chosen comes from the event stream. */
export function ModelPicker({ models, busy: working }: { models: ModelSettings; busy: boolean }) {
  const { profile, model } = models.conductor;
  const catalogue = useCatalogue(Boolean(profile));
  const [pending, setPending] = useState<string | null>(null);
  const [note, setNote] = useState(false);
  const { error, busy, run } = useAction();
  const timer = useRef<number>(0);

  useEffect(() => {
    return () => window.clearTimeout(timer.current);
  }, []);

  if (!profile) return null;

  // Some agents list an entry of their own called "default". "Agent's default" already stands for it.
  const offered = (catalogue && catalogue !== "failed" ? (catalogue[profile] ?? []) : []).filter((id) => id.trim().toLowerCase() !== "default");
  // A model set in the config file may be spelled differently from the agent's list: keep it selectable.
  const options = model && !offered.includes(model) ? [model, ...offered] : offered;
  const info = new Map((details[profile] ?? []).map((m) => [m.id, m]));
  // Shown by the agent's name where it gives one; an id that is not just that name in other clothes is kept beside it.
  const label = (id: string) => {
    const name = info.get(id)?.name;
    if (!name) return id;
    const same = name.toLowerCase().replace(/[^a-z0-9]+/g, "") === id.toLowerCase().replace(/^claude-/, "").replace(/[^a-z0-9]+/g, "");
    return same || id.length <= 8 ? name : `${name} (${id})`;
  };
  // What the agent's own default is today, when it says.
  const standard = info.get("default")?.description;
  const fallback = standard ? `Agent's default · ${standard}` : "Agent's default";
  const choose = (value: string) => {
    setPending(value);
    setNote(false);
    window.clearTimeout(timer.current);
    run(
      api("PUT", "/models", { conductorModel: value || null })
        .then(() => {
          if (!working) return;
          setNote(true);
          timer.current = window.setTimeout(() => setNote(false), 5000);
        })
        .finally(() => setPending(null)),
    );
  };

  return (
    <span className="model-pick">
      {error ? <span className="error">{error}</span> : note ? <span>Applies after the current turn</span> : null}
      <span className="model-name">{profile}</span>
      {options.length > 0 ? (
        <>
          <span aria-hidden="true">·</span>
          <span className="model-select" data-disabled={busy}>
            <span aria-hidden="true">{pending ? label(pending) : model ? label(model) : fallback}</span>
            <select value={pending ?? model ?? ""} disabled={busy} aria-label="Conductor's model" onChange={(event) => choose(event.target.value)}>
              <option value="">{fallback}</option>
              {options.map((id) => (
                <option key={id} value={id} title={info.get(id)?.description}>
                  {label(id)}
                </option>
              ))}
            </select>
            <Icon name="chevron" size={14} />
          </span>
        </>
      ) : catalogue === null || catalogue === "failed" ? (
        <>
          <span aria-hidden="true">·</span>
          <span>{model ? label(model) : fallback}</span>
        </>
      ) : null}
    </span>
  );
}
