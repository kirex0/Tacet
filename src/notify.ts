/** Where to send a message when something is waiting for the human and they may not be looking. */
export interface NotifyOptions {
  /**
   * The webhook to post to. Often a secret, so it can be left out of the config file
   * and given in the TACET_NOTIFY_URL environment variable instead.
   */
  url?: string;
  /** How the receiver wants it: Slack and Discord incoming webhooks, an ntfy topic, or plain JSON. Default: worked out from the address. */
  format?: "slack" | "discord" | "ntfy" | "json";
  /** Seconds a card must go unanswered before a message is sent. Default 60: no message if you are at your desk. */
  afterSeconds?: number;
  /** Send the card's text as well as its title. Off by default: a card can quote code or a command. */
  includeBody?: boolean;
}

export interface Notice {
  title: string;
  body?: string;
  kind: string;
  project: string;
}

export function notifyFormat(url: string, format?: NotifyOptions["format"]): NonNullable<NotifyOptions["format"]> {
  if (format) return format;
  if (/hooks\.slack\.com/.test(url)) return "slack";
  if (/discord(app)?\.com\/api\/webhooks/.test(url)) return "discord";
  if (/ntfy\./.test(url)) return "ntfy";
  return "json";
}

/** The request each kind of receiver expects. */
export function notifyRequest(url: string, format: NonNullable<NotifyOptions["format"]>, notice: Notice): { headers: Record<string, string>; body: string } {
  const text = notice.body ? `${notice.title}\n${notice.body}` : notice.title;
  const where = `Tacet · ${notice.project}`;
  switch (format) {
    case "slack":
      return { headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `*${where}*\n${text}` }) };
    case "discord":
      return { headers: { "content-type": "application/json" }, body: JSON.stringify({ content: `**${where}**\n${text}`.slice(0, 1900) }) };
    case "ntfy":
      // ntfy takes the message as the body and the rest as headers, which must be plain ASCII.
      return { headers: { "content-type": "text/plain; charset=utf-8", title: where.replace(/[^\x20-\x7e]/g, "-"), tags: "bell" }, body: text };
    case "json":
      return { headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "tacet", ...notice }) };
  }
}

/** Posts a notice. Never throws: a notification that fails must not disturb the work it is about. */
export async function sendNotice(options: NotifyOptions, notice: Notice): Promise<{ sent: boolean; error?: string }> {
  const url = options.url ?? process.env.TACET_NOTIFY_URL;
  if (!url) return { sent: false, error: "no address is configured" };
  try {
    const request = notifyRequest(url, notifyFormat(url, options.format), notice);
    const response = await fetch(url, { method: "POST", headers: request.headers, body: request.body, signal: AbortSignal.timeout(10_000) });
    return response.ok ? { sent: true } : { sent: false, error: `the receiver answered ${response.status}` };
  } catch (error) {
    return { sent: false, error: (error as Error).message };
  }
}
