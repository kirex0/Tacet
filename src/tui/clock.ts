/** `m:ss`, and `h:mm:ss` from an hour. Shared by the terminal UI and the web GUI, which builds on it. */
export function formatClock(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const s = String(total % 60).padStart(2, "0");
  if (total < 3600) return `${Math.floor(total / 60)}:${s}`;
  return `${Math.floor(total / 3600)}:${String(Math.floor((total % 3600) / 60)).padStart(2, "0")}:${s}`;
}
