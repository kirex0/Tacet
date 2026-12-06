import type { RuleWhen } from "./types.js";

/**
 * Where a rule applies, in words: "every worker and reviewer" for an empty `when`, otherwise the fields it gives
 * joined with "; ". Imports nothing from Node, so the web GUI can use it as it does commands.ts.
 */
export function whenSummary(when: RuleWhen): string {
  const parts = [
    when.roles?.length ? when.roles.join(", ") : "",
    when.tags?.length ? `tags ${when.tags.join(", ")}` : "",
    when.phases?.length ? `phases ${when.phases.join(", ")}` : "",
    when.agents?.length ? `agents ${when.agents.join(", ")}` : "",
    when.paths?.length ? `files ${when.paths.join(", ")}` : "",
    when.commands?.length ? `commands ${when.commands.join(", ")}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join("; ") : "every worker and reviewer";
}
