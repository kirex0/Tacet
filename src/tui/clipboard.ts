import { spawnSync } from "node:child_process";

export interface CopyResult {
  ok: boolean;
  method: string;
  error?: string;
}

/**
 * Copies plain text to the system clipboard.
 * Uses native OS tools first (`clip` on Windows, `pbcopy` on macOS, `wl-copy`/`xclip`/`xsel` on Linux),
 * and emits an OSC 52 sequence over stdout when running over SSH or when no native tool is available.
 */
export function copyToClipboard(text: string, stdout: Pick<NodeJS.WritableStream, "write"> = process.stdout): CopyResult {
  const tryCmd = (cmd: string, args: string[]): boolean => {
    const res = spawnSync(cmd, args, { input: text, encoding: "utf8", windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
    return !res.error && res.status === 0;
  };

  if (process.platform === "win32") {
    if (tryCmd("clip", [])) return { ok: true, method: "clip" };
  } else if (process.platform === "darwin") {
    if (tryCmd("pbcopy", [])) return { ok: true, method: "pbcopy" };
  } else {
    if (tryCmd("wl-copy", [])) return { ok: true, method: "wl-copy" };
    if (tryCmd("xclip", ["-selection", "clipboard"])) return { ok: true, method: "xclip" };
    if (tryCmd("xsel", ["--clipboard", "--input"])) return { ok: true, method: "xsel" };
  }

  // OSC 52 fallback (also works over SSH in supporting terminals)
  try {
    const encoded = Buffer.from(text, "utf8").toString("base64");
    stdout.write(`\x1b]52;c;${encoded}\x07`);
    return { ok: true, method: "osc52" };
  } catch (error) {
    return { ok: false, method: "none", error: error instanceof Error ? error.message : String(error) };
  }
}
