/**
 * Turns a model name as a human says it ("fable", "the fast one") into an id the agent accepts.
 * Pure: the caller supplies the agent's catalogue and the project's aliases.
 */

const norm = (text: string) => text.trim().toLowerCase();

export function resolveModel(available: string[], name: string, aliases: Record<string, string> = {}, agent = "this agent"): string {
  const wanted = norm(name);
  // One level only: an alias that names another alias is looked up as a model, not followed.
  const target = Object.entries(aliases).find(([from]) => norm(from) === wanted)?.[1];
  const query = target === undefined ? wanted : norm(target);

  const exact = available.find((id) => norm(id) === query);
  if (exact !== undefined) return exact;

  // Agents list their preferred and newest models first, so the first token match is the one to take.
  const token = available.find((id) => norm(id).split(/[-.\s]+/).includes(query));
  if (token !== undefined) return token;

  if (available.length === 0) throw new Error(`${agent} offers no choice of model.`);
  throw new Error(`${agent} has no model matching "${name.trim()}". It offers: ${available.join(", ")}.`);
}
