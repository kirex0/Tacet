import { useEffect, useRef, useState } from "react";
import type { ModelSettings } from "../../src/core/types.ts";
import { Icon, useAction } from "./parts.tsx";
import { api } from "./store.ts";

type Catalogue = Record<string, string[]>;

// What the agents offer is asked once per page load and shared. The first request can take a few seconds
// because it starts the agent briefly. A failure is forgotten so the next visit asks again.
let asked: Promise<Catalogue> | null = null;
function loadCatalogue(): Promise<Catalogue> {
  asked ??= api<{ catalogue: Catalogue }>("GET", "/models")
    .then((read) => read.catalogue)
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

  const offered = catalogue && catalogue !== "failed" ? (catalogue[profile] ?? []) : [];
  // A model set in the config file may be spelled differently from the agent's list: keep it selectable.
  const options = model && !offered.includes(model) ? [model, ...offered] : offered;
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
            <span aria-hidden="true">{pending ?? model ?? "Agent's default"}</span>
            <select value={pending ?? model ?? ""} disabled={busy} aria-label="Conductor's model" onChange={(event) => choose(event.target.value)}>
              <option value="">Agent's default</option>
              {options.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <Icon name="chevron" size={14} />
          </span>
        </>
      ) : catalogue === null || catalogue === "failed" ? (
        <>
          <span aria-hidden="true">·</span>
          <span>{model ?? "Agent's default"}</span>
        </>
      ) : null}
    </span>
  );
}
