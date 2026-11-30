const ESCAPE = /[.*+?^${}()|[\]\\]/g;

/** Words that may stand between a negation and the name: "not a kiro", "never use the codex", "without using kiro". */
const FILLER = "a|an|the|use|using|with|to|on|for|any|of";
const NEGATION = [
  "not", "no", "never", "don['’]?t", "do\\s+not", "dont", "without", "except", "but\\s+not", "instead\\s+of", "rather\\s+than",
  "other\\s+than", "anything\\s+but", "anyone\\s+but", "avoid", "skip",
].join("|");
/** What the text before a name ends with when the name is ruled out: a negation, up to two fillers (spaces only, so a comma ends it), then the name. */
const NEGATED = new RegExp(`(?<![\\w'’-])(?:${NEGATION})(?:\\s+(?:${FILLER})){0,2}\\s+["'“‘(]?$`, "i");

/** Whether the name found at `at` is ruled out by a negation just before it, in the same sentence. */
function negated(text: string, at: number): boolean {
  const before = text.slice(0, at);
  const start = Math.max(before.lastIndexOf("."), before.lastIndexOf("!"), before.lastIndexOf("?"), before.lastIndexOf(";"), before.lastIndexOf("\n"), before.lastIndexOf("\r"));
  return NEGATED.test(before.slice(start + 1));
}

/**
 * Which of the usable worker profiles a person's message names. Used to skip the "Choose an agent" card when the person
 * already said which agent they want and the conductor did not pass it on.
 *
 * A profile is named by its profile name or its agent name, as a whole word, ignoring case. A dash is part of a word, so
 * "claude-code" is one name and "kirov" or "kiro-style" is not "kiro".
 *
 * An occurrence of a name that is negated does not count: "not kiro", "never use kiro", "instead of kiro", "anything but
 * kiro", "without kiro" and the like, with at most two filler words between and in the same sentence. A profile is named when
 * at least one occurrence is not negated. The rule only ever removes occurrences, so it cannot name an agent the person
 * did not write. Double negation is not understood: "don't avoid kiro" reads the "avoid" as ruling kiro out, so it names
 * nobody and the person gets the card. What is left after that is the old rule: exactly one profile returns it, none or
 * several return undefined.
 */
export function namedProfile(text: string, usable: Array<{ name: string; agent: string }>): string | undefined {
  const named = new Set<string>();
  for (const profile of usable) {
    for (const term of new Set([profile.name, profile.agent])) {
      if (!term) continue;
      const escaped = term.replace(ESCAPE, "\\$&");
      for (const found of text.matchAll(new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "gi"))) {
        if (!negated(text, found.index)) named.add(profile.name);
      }
    }
  }
  return named.size === 1 ? [...named][0] : undefined;
}
