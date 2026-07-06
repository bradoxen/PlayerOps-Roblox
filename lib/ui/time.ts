/**
 * Presentational-only time formatting. Pure function, no imports.
 * "Sun 5 Jul, 12:06 UTC · 10 hours ago"
 */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) {
    return "unknown time";
  }
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60000);
  let rel: string;
  if (mins < 1) rel = "just now";
  else if (mins < 60) rel = `${mins} min ago`;
  else if (mins < 1440) rel = `${Math.floor(mins / 60)} hr ago`;
  else rel = `${Math.floor(mins / 1440)} days ago`;
  const abs = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(new Date(iso));
  return `${abs} UTC · ${rel}`;
}
