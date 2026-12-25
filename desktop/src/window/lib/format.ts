// Small text helpers. Times are seconds since 1970, as the engine writes them.

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function ago(ts: number, now: number): string {
  const seconds = Math.max(0, now - ts);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${plural(Math.floor(seconds / 86400), "day")} ago`;
}

export function since(ts: number, now: number): string {
  const seconds = Math.max(0, Math.floor(now - ts));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export const splitList = (text: string): string[] =>
  text.split(",").map((part) => part.trim()).filter(Boolean);
