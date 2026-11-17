import { addLocalDays, compareLocalDates, localDateOf, localParts, zonedToUtc } from './zoned';

/**
 * Parse a date/time from the LLM or a form.
 * - "2026-11-20T17:00" / "2026-11-20 17:00" → local wall time in `tz`
 * - "2026-11-20T11:30:00Z" / "…+05:30" → absolute instant
 * - "2026-11-20" → local midnight (dateOnly: true)
 */
export function parseDateTime(value: string, tz: string): { ms: number; dateOnly: boolean } {
  const v = value.trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(v) && v.includes('T')) {
    const ms = Date.parse(v);
    if (Number.isNaN(ms)) throw new Error(`Invalid date/time "${value}"`);
    return { ms, dateOnly: false };
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2})?)?$/.exec(v);
  if (!m) throw new Error(`Invalid date/time "${value}" (use YYYY-MM-DDTHH:MM)`);
  const date = { year: +m[1]!, month: +m[2]!, day: +m[3]! };
  if (date.month < 1 || date.month > 12 || date.day < 1 || date.day > 31) throw new Error(`Invalid date "${value}"`);
  if (m[4] === undefined) return { ms: zonedToUtc(date, 0, tz), dateOnly: true };
  const h = +m[4];
  const min = +m[5]!;
  if (h > 23 || min > 59) throw new Error(`Invalid time "${value}"`);
  return { ms: zonedToUtc(date, h * 60 + min, tz), dateOnly: false };
}

/** "2026-11-16T09:00" in local time — the format the agent reads and writes. */
export function toLocalIso(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

function clock(ms: number, tz: string): { hm: string; ampm: 'AM' | 'PM' } {
  const p = localParts(ms, tz);
  const ampm = p.hour < 12 ? 'AM' : 'PM';
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return { hm: `${h12}:${String(p.minute).padStart(2, '0')}`, ampm };
}

/** "4:00 PM" */
export function formatTime(ms: number, tz: string): string {
  const c = clock(ms, tz);
  return `${c.hm} ${c.ampm}`;
}

/** "4:00–5:00 PM" or "11:30 AM–1:00 PM" */
export function formatTimeRange(start: number, end: number, tz: string): string {
  const a = clock(start, tz);
  const b = clock(end, tz);
  return a.ampm === b.ampm ? `${a.hm}–${b.hm} ${b.ampm}` : `${a.hm} ${a.ampm}–${b.hm} ${b.ampm}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today" / "Tomorrow" / "Thu 19 Nov" relative to `now`. */
export function formatDay(ms: number, tz: string, now: number): string {
  const d = localDateOf(ms, tz);
  const today = localDateOf(now, tz);
  if (compareLocalDates(d, today) === 0) return 'Today';
  if (compareLocalDates(d, addLocalDays(today, 1)) === 0) return 'Tomorrow';
  if (compareLocalDates(d, addLocalDays(today, -1)) === 0) return 'Yesterday';
  const p = localParts(ms, tz);
  return `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month - 1]}`;
}

/** "Tomorrow 7:00 AM", "Thu 19 Nov 4:00 PM"; just the time for today unless `alwaysDay`. */
export function formatDayTime(ms: number, tz: string, now: number, alwaysDay = false): string {
  const day = formatDay(ms, tz, now);
  return day === 'Today' && !alwaysDay ? formatTime(ms, tz) : `${day} ${formatTime(ms, tz)}`;
}

/** 160 → "2h 40m", 45 → "45 min", 120 → "2h" */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h && r) return `${h}h ${r}m`;
  return h ? `${h}h` : `${r} min`;
}
