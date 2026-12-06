// Calendar-day helpers shared by the Feed and Sports screens. Days are
// 'YYYYMMDD' strings in the device's local time zone, the format the server's
// /games and /watch-scores endpoints take.

/** 'YYYYMMDD' for the given date in local time (not UTC), matching the
 *  server's time-zone-aware calendar day. */
export function localDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

/** Today as 'YYYYMMDD' in local time. */
export function todayStr(): string {
  return localDateStr(new Date());
}

/** Today / Tomorrow / Yesterday (translated), else a short date in the app's
 *  language (it followed the phone's language before). */
export function dateLabel(yyyymmdd: string, t: (k: string) => string): string {
  const today = todayStr();
  const y = parseInt(yyyymmdd.slice(0, 4), 10);
  const m = parseInt(yyyymmdd.slice(4, 6), 10) - 1;
  const d = parseInt(yyyymmdd.slice(6, 8), 10);
  const date = new Date(y, m, d);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  if (yyyymmdd === today) return t('home.today');
  if (date.toDateString() === tomorrow.toDateString()) return t('home.tomorrow');
  if (date.toDateString() === yesterday.toDateString()) return t('home.yesterday');
  return date.toLocaleDateString(t('ux.dateLocale'), { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Local days from `daysBack` days ago to `daysForward` days ahead, oldest first. */
export function dateRange(daysBack: number, daysForward: number): string[] {
  const dates: string[] = [];
  const now = new Date();
  for (let i = -daysBack; i <= daysForward; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    dates.push(localDateStr(d));
  }
  return dates;
}
