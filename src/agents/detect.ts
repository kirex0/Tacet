import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentProfile } from "../core/types.js";

function onPath(command: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(process.platform === "win32" ? "where" : "which", [command], { windowsHide: true }, (error) => resolve(!error));
  });
}

/** Claude Code starts and opens a session without a login, so its login is checked on disk instead. */
export const hasClaudeLogin = (): boolean =>
  Boolean(process.env.ANTHROPIC_API_KEY) || existsSync(join(homedir(), ".claude", ".credentials.json"));

/**
 * Which profiles can plausibly take work on this machine.
 * This is a cheap check (is the command installed, is there a login on disk), not a guarantee.
 */
export async function detectAvailable(profiles: AgentProfile[]): Promise<string[]> {
  const checks = profiles.map(async (profile) => {
    if (profile.agent === "mock") return false;
    if (profile.agent === "claude-code") return hasClaudeLogin();
    if (profile.command === process.execPath) return true;
    return onPath(profile.command);
  });
  const results = await Promise.all(checks);
  return profiles.filter((_, index) => results[index]).map((p) => p.name);
}
