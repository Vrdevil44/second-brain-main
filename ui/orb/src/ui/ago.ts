/** Short age for a timestamp: "now", "5m", "3h", "2d". */
export function ago(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

const p2 = (n: number) => String(n).padStart(2, '0');
/** YYYY-MM-DD in the viewer's own time zone (never the UTC date, which is tomorrow for part of every evening west of Greenwich). */
export function localDate(at: number | Date = Date.now()): string {
  const d = typeof at === 'number' ? new Date(at) : at;
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}
/**
 * The date to show for a record. The backend stamps "today" in UTC; when a record is fresh as of today
 * (age 0, or a date later than the local day), show the local day instead.
 */
export function shownDate(date: string | null, ageDays: number, now: number = Date.now()): string | null {
  if (!date) return date;
  const today = localDate(now);
  return ageDays <= 0 || date > today ? today : date;
}
