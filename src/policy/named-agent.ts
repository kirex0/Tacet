const ESCAPE = /[.*+?^${}()|[\]\\]/g;

/**
 * Which of the usable worker profiles a person's message names. Used to skip the "Choose an agent" card when the person
 * already said which agent they want and the conductor did not pass it on.
 *
 * A profile is named by its profile name or its agent name, as a whole word, ignoring case. A dash is part of a word, so
 * "claude-code" is one name and "kirov" or "kiro-style" is not "kiro". Negation is not understood: "not kiro" names kiro,
 * so it is acted on when kiro is the one name in the message. Anything but exactly one profile returns undefined.
 */
export function namedProfile(text: string, usable: Array<{ name: string; agent: string }>): string | undefined {
  const named = new Set<string>();
  for (const profile of usable) {
    for (const term of new Set([profile.name, profile.agent])) {
      if (!term) continue;
      const escaped = term.replace(ESCAPE, "\\$&");
      if (new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "i").test(text)) named.add(profile.name);
    }
  }
  return named.size === 1 ? [...named][0] : undefined;
}
