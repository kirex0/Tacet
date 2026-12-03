/**
 * Turns a model name as a human says it ("fable", "the fast one") into an id the agent accepts.
 * Pure: the caller supplies the agent's catalogue and the project's aliases.
 */

const norm = (text: string) => text.trim().toLowerCase();

/**
 * `labels` maps an id to the agent's own name for it ("opus" to "Opus 5.5"). Agents often select their newest
 * models by a bare alias, so the version a human asks for is only in the name.
 */
export function resolveModel(available: string[], name: string, aliases: Record<string, string> = {}, agent = "this agent", labels: Record<string, string> = {}): string {
  const wanted = norm(name);
  // One level only: an alias that names another alias is looked up as a model, not followed.
  const target = Object.entries(aliases).find(([from]) => norm(from) === wanted)?.[1];
  const query = target === undefined ? wanted : norm(target);

  const exact = available.find((id) => norm(id) === query);
  if (exact !== undefined) return exact;

  // "Opus 5.5", "claude sonnet 5.5": what the agent itself calls the model. A human who gives a version means that one.
  const plain = (text: string) => norm(text).replace(/^claude[\s-]+/, "").replace(/\s+/g, " ");
  const named = available.find((id) => labels[id] !== undefined && plain(labels[id]!) === plain(query));
  if (named !== undefined) return named;

  // Claude's long ids can carry a context-window suffix, while the same version is spoken with dots.
  const version = (text: string) => plain(text).replace(/\[\d+[km]\]$/, "").replace(/[.\s-]+/g, "-");
  // Two ids that differ only by that suffix are different models (context size), so a request that cannot tell them apart fails.
  const versioned = available.filter((id) => version(id) === version(query));
  if (versioned.length === 1) return versioned[0]!;
  if (versioned.length > 1) throw new Error(`${agent} has more than one model matching "${name.trim()}". It offers: ${versioned.join(", ")}.`);

  // Agents list their preferred and newest models first, so the first token match is the one to take.
  const token = available.find((id) => norm(id).split(/[-.\s]+/).includes(query));
  if (token !== undefined) return token;

  // The other way round: agents rename models between sessions, and Claude Code lists a model under a short
  // name at some times and its full id at others. An id saved earlier ("claude-fable-5-2") must still find
  // the entry that now stands for it ("fable").
  const parts = query.split(/[-.\s]+/);
  const digits = (text: string) => version(text).replace(/\D/g, "");
  const short = available.find((id) => {
    if (norm(id) === "default" || !parts.includes(norm(id))) return false;
    // Only for something shaped like an id, and never across versions: "claude-sonnet-9" is not today's "sonnet".
    if (/\s/.test(query)) return false;
    const label = labels[id];
    return !label || !digits(query) || !digits(label) || digits(query) === digits(label);
  });
  if (short !== undefined) return short;

  if (available.length === 0) throw new Error(`${agent} offers no choice of model.`);
  const offered = available.map((id) => (labels[id] ? `${id} (${labels[id]})` : id));
  throw new Error(`${agent} has no model matching "${name.trim()}". It offers: ${offered.join(", ")}.`);
}
