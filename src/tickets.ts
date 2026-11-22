export interface TicketRef {
  source: "github" | "jira" | "unknown";
  /** How sure the match is: a URL is certain, a bare key is a guess. */
  certain: boolean;
  ref: string;
  url?: string;
}

const GITHUB = /https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(issues|pull)\/(\d+)/gi;
const JIRA_URL = /https?:\/\/([\w.-]+)\/browse\/([A-Z][A-Z0-9]+-\d+)/g;
const JIRA_KEY = /\b([A-Z][A-Z0-9]{1,9}-\d+)\b/g;
/** Common terms that are shaped like a tracker key but are not one. */
const NOT_KEYS = /^(UTF|SHA|ISO|RFC|MD|CVE|COVID|HTTP|TLS|SSL|UTC|GPT|ES|PEP|AES|RSA|ECMA|IEEE|ANSI|CP|WCAG|HTML|CSS)-/;

/** Finds ticket references in a chat message so the conductor is told what kind of thing was pasted. */
export function detectTickets(text: string): TicketRef[] {
  const found = new Map<string, TicketRef>();
  for (const m of text.matchAll(GITHUB)) {
    const ref = `${m[1]}/${m[2]}#${m[4]}`;
    found.set(ref, { source: "github", certain: true, ref: `${m[3] === "pull" ? "pull request" : "issue"} ${ref}`, url: m[0] });
  }
  for (const m of text.matchAll(JIRA_URL)) {
    found.set(m[2]!, { source: "jira", certain: true, ref: m[2]!, url: m[0] });
  }
  for (const m of text.matchAll(JIRA_KEY)) {
    if (!found.has(m[1]!) && !NOT_KEYS.test(m[1]!)) found.set(m[1]!, { source: "jira", certain: false, ref: m[1]! });
  }
  return [...found.values()];
}

export function describeTickets(refs: TicketRef[]): string[] {
  return refs.map((t) =>
    t.certain
      ? `ticket reference: ${t.source === "github" ? "GitHub" : "Jira"} ${t.ref} (${t.url})`
      : `"${t.ref}" looks like a tracker key; treat it as a ticket only if the human means one`,
  );
}
