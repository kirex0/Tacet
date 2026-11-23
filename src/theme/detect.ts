/**
 * Works out what the terminal can draw so themes degrade safely. Reads the environment and, once, asks
 * the terminal for its background colour. Node-only: the GUI never imports this.
 */
import type { Capabilities } from "./resolve.js";

export function detectCapabilities(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Capabilities {
  let depth: Capabilities["depth"] = "16";
  if (env.NO_COLOR) depth = "none";
  else if (env.COLORTERM === "truecolor" || env.COLORTERM === "24bit" || env.WT_SESSION) depth = "truecolor";
  else if (env.TERM?.includes("256color")) depth = "256";

  let ascii: boolean;
  if (env.TACET_ASCII === "1") ascii = true;
  else if (env.TACET_ASCII === "0") ascii = false;
  else if (env.TERM === "dumb" || env.TERM === "linux") ascii = true;
  // The legacy Windows console cannot draw box or block glyphs; Windows Terminal and editors' terminals can.
  else ascii = platform === "win32" && !env.WT_SESSION && !env.TERM_PROGRAM;
  return { depth, ascii };
}

export function motionSignals(env: NodeJS.ProcessEnv): { reduced: boolean; ssh: boolean } {
  return {
    reduced: Boolean(env.NO_MOTION || env.REDUCE_MOTION) || env.TERM === "dumb",
    ssh: Boolean(env.SSH_CONNECTION || env.SSH_TTY),
  };
}

const REPLY = /\]11;rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})/i;

const channel = (hex: string): number => parseInt(hex, 16) / (16 ** hex.length - 1);

function parseReply(text: string): "dark" | "light" | undefined {
  const m = REPLY.exec(text);
  if (!m) return undefined;
  const lum = 0.2126 * channel(m[1]!) + 0.7152 * channel(m[2]!) + 0.0722 * channel(m[3]!);
  return lum > 0.5 ? "light" : "dark";
}

// COLORFGBG is "fg;bg" (sometimes "fg;default;bg"); ANSI 7 and 9-15 are light backgrounds.
function fromColorFgBg(value: string | undefined): "dark" | "light" | undefined {
  if (!value) return undefined;
  const last = value.split(";").pop();
  // "0;" has no background field; Number("") would read it as black.
  if (!last) return undefined;
  const bg = Number(last);
  if (!Number.isInteger(bg) || bg < 0 || bg > 15) return undefined;
  return bg === 7 || bg >= 9 ? "light" : "dark";
}

/** Asks the terminal for its background colour. Resolves undefined after timeoutMs or when either stream is not a TTY. */
export function queryBackground(input: NodeJS.ReadStream, output: NodeJS.WriteStream, env: NodeJS.ProcessEnv, timeoutMs = 200): Promise<"dark" | "light" | undefined> {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    // A fresh stdin is neither flowing nor paused (readableFlowing is null), so only an explicit true counts.
    const wasFlowing = input.readableFlowing === true;
    const wasRaw = Boolean(input.isRaw);
    let buffer = "";
    let timer: NodeJS.Timeout | undefined;
    const finish = (answer: "dark" | "light" | undefined): void => {
      clearTimeout(timer);
      input.removeListener("data", onData);
      try {
        input.setRawMode(wasRaw);
      } catch {
        // The stream is going away or was never ours to change; the answer still stands.
      }
      // Reading stdin started flowing it; the terminal UI starts its own reader next.
      if (!wasFlowing) input.pause();
      resolve(answer);
    };
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString();
      // A reply can arrive in pieces; it is read only once its terminator is in.
      if (!/\x07|\x1b\\/.test(buffer)) return;
      const answer = parseReply(buffer);
      if (answer) finish(answer);
    };
    try {
      input.setRawMode(true);
      input.on("data", onData);
      input.resume();
      timer = setTimeout(() => finish(fromColorFgBg(env.COLORFGBG)), timeoutMs);
      output.write("\x1b]11;?\x07");
    } catch {
      // A stream that refuses raw mode or a write leaves no answer, and must be left as it was found.
      finish(undefined);
    }
  });
}

/** True for text that is a terminal's reply to a query, not typing: it must not reach the input line. */
export function isTerminalReply(text: string): boolean {
  return /^\x1b?\]1[01];rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4}/i.test(text);
}
