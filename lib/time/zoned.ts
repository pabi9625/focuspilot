import { TZDate } from '@date-fns/tz';

/** A calendar date in some timezone. month is 1–12. */
export type LocalDate = { year: number; month: number; day: number };

export type LocalParts = LocalDate & { weekday: number; hour: number; minute: number };

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** "HH:MM" (or "HH:MM:SS" from Postgres `time`) → minutes after midnight. "24:00" → 1440. */
export function parseHHMM(value: string): number {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!m) throw new Error(`Invalid time "${value}" (expected HH:MM)`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) throw new Error(`Invalid time "${value}"`);
  return h * 60 + min;
}

export function formatHHMM(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Pure calendar arithmetic (no timezone involved). */
export function addLocalDays(d: LocalDate, days: number): LocalDate {
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + days));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

/** 0 = Sunday … 6 = Saturday (same as availability_rules.weekday). */
export function weekdayOf(d: LocalDate): number {
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
}

export function compareLocalDates(a: LocalDate, b: LocalDate): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

export function localDateKey(d: LocalDate): string {
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

/** Local wall-clock parts of a UTC instant in `tz`. */
export function localParts(ms: number, tz: string): LocalParts {
  const z = new TZDate(ms, tz);
  return {
    year: z.getFullYear(),
    month: z.getMonth() + 1,
    day: z.getDate(),
    weekday: z.getDay(),
    hour: z.getHours(),
    minute: z.getMinutes(),
  };
}

export function localDateOf(ms: number, tz: string): LocalDate {
  const p = localParts(ms, tz);
  return { year: p.year, month: p.month, day: p.day };
}

/** Minutes after local midnight for an instant. */
export function localMinuteOfDay(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  return p.hour * 60 + p.minute;
}

/**
 * UTC instant for a local wall-clock time. `minutes` may be 1440 (= next day's midnight).
 * DST gap (time doesn't exist): moves forward by the gap, e.g. 02:30 → 03:30 on spring-forward.
 * DST overlap (time happens twice): the earlier instant.
 */
export function zonedToUtc(d: LocalDate, minutes: number, tz: string): number {
  if (minutes >= 1440) return zonedToUtc(addLocalDays(d, Math.floor(minutes / 1440)), minutes % 1440, tz);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const wantedUtcGuess = Date.UTC(d.year, d.month - 1, d.day, h, m);
  // Try the offsets in force around that wall time; pick the earliest instant that maps back exactly.
  const candidates = new Set<number>();
  for (const probe of [wantedUtcGuess - DAY, wantedUtcGuess, wantedUtcGuess + DAY]) {
    const offset = tzOffsetMs(probe, tz);
    candidates.add(wantedUtcGuess - offset);
  }
  const exact = [...candidates]
    .filter((t) => {
      const p = localParts(t, tz);
      return p.year === d.year && p.month === d.month && p.day === d.day && p.hour === h && p.minute === m;
    })
    .sort((a, b) => a - b);
  if (exact[0] !== undefined) return exact[0];
  // Gap: use the offset from before the transition, which lands after the gap.
  return wantedUtcGuess - tzOffsetMs(wantedUtcGuess - DAY, tz);
}

/** Offset of `tz` from UTC at instant `ms` (local − UTC), in ms. */
export function tzOffsetMs(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const floored = ms - (((ms % MINUTE) + MINUTE) % MINUTE);
  return asUtc - floored;
}

/** Local midnight (start of the local day) containing `ms`. */
export function startOfLocalDay(ms: number, tz: string): number {
  return zonedToUtc(localDateOf(ms, tz), 0, tz);
}

/** Round up to the next multiple of `stepMinutes` (UTC-aligned; all supported zones are 15-min aligned). */
export function ceilToMinutes(ms: number, stepMinutes: number): number {
  const step = stepMinutes * MINUTE;
  return Math.ceil(ms / step) * step;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
