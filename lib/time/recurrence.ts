import {
  addLocalDays,
  compareLocalDates,
  localDateOf,
  localMinuteOfDay,
  weekdayOf,
  zonedToUtc,
  type LocalDate,
} from './zoned';

/**
 * Minimal RRULE subset for recurring free time (FR5.2), evaluated in the user's local wall-clock time:
 * FREQ=DAILY|WEEKLY, INTERVAL, BYDAY (MO..SU), UNTIL (YYYYMMDD or YYYYMMDDTHHMMSSZ), COUNT.
 * Week start is Monday (RFC 5545 default).
 */
export type Recurrence = {
  freq: 'DAILY' | 'WEEKLY';
  interval: number;
  byDay: number[] | null; // 0 = Sunday … 6 = Saturday
  until: number | null; // UTC ms, inclusive
  count: number | null;
};

const DAY_CODES: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

export function parseRRule(rrule: string): Recurrence {
  const body = rrule.trim().replace(/^RRULE:/i, '');
  const parts = new Map<string, string>();
  for (const pair of body.split(';')) {
    if (!pair) continue;
    const [k, v] = pair.split('=');
    if (!k || v === undefined) throw new Error(`Invalid RRULE part "${pair}"`);
    parts.set(k.toUpperCase(), v.toUpperCase());
  }
  const freq = parts.get('FREQ');
  if (freq !== 'DAILY' && freq !== 'WEEKLY') throw new Error(`Unsupported RRULE FREQ "${freq ?? ''}" (use DAILY or WEEKLY)`);

  const supported = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'UNTIL', 'COUNT', 'WKST']);
  for (const k of parts.keys()) if (!supported.has(k)) throw new Error(`Unsupported RRULE part "${k}"`);

  const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1;
  if (!Number.isInteger(interval) || interval < 1) throw new Error('RRULE INTERVAL must be a positive integer');

  let byDay: number[] | null = null;
  const byDayRaw = parts.get('BYDAY');
  if (byDayRaw) {
    byDay = byDayRaw.split(',').map((code) => {
      const d = DAY_CODES[code];
      if (d === undefined) throw new Error(`Unsupported BYDAY value "${code}"`);
      return d;
    });
    byDay = [...new Set(byDay)].sort((a, b) => a - b);
  }

  let until: number | null = null;
  const untilRaw = parts.get('UNTIL');
  if (untilRaw) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(untilRaw);
    if (!m) throw new Error(`Invalid RRULE UNTIL "${untilRaw}"`);
    until = m[4]
      ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4], +m[5]!, +m[6]!)
      : Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, 23, 59, 59);
  }

  let count: number | null = null;
  if (parts.has('COUNT')) {
    count = Number(parts.get('COUNT'));
    if (!Number.isInteger(count) || count < 1) throw new Error('RRULE COUNT must be a positive integer');
  }
  if (until !== null && count !== null) throw new Error('RRULE cannot have both UNTIL and COUNT');

  return { freq, interval, byDay, until, count };
}

export type Interval = { start: number; end: number };

/** Monday-based week index of a local date (for WEEKLY INTERVAL). */
function weekIndex(d: LocalDate): number {
  const days = Math.floor(Date.UTC(d.year, d.month - 1, d.day) / 86_400_000);
  // 1970-01-05 was a Monday (day 4 since epoch).
  return Math.floor((days - 4) / 7);
}

function dayIndex(d: LocalDate): number {
  return Math.floor(Date.UTC(d.year, d.month - 1, d.day) / 86_400_000);
}

const MAX_ITERATIONS = 5000;

/**
 * Occurrences of an event that overlap `window`. Non-recurring events (rrule null) return themselves if they overlap.
 * Each occurrence keeps the first occurrence's local start time and its duration.
 */
export function expandOccurrences(event: Interval, rrule: string | null, tz: string, window: Interval): Interval[] {
  const overlaps = (i: Interval) => i.start < window.end && i.end > window.start;
  if (!rrule) return overlaps(event) ? [event] : [];

  const rule = parseRRule(rrule);
  const duration = event.end - event.start;
  const startDate = localDateOf(event.start, tz);
  const startMinute = localMinuteOfDay(event.start, tz);
  const lastDate = localDateOf(window.end, tz);
  const byDay = rule.byDay ?? [weekdayOf(startDate)];

  const out: Interval[] = [];
  let produced = 0;
  let date = startDate;
  for (let i = 0; i < MAX_ITERATIONS && compareLocalDates(date, lastDate) <= 0; i++, date = addLocalDays(date, 1)) {
    let matches: boolean;
    if (rule.freq === 'DAILY') {
      matches = (dayIndex(date) - dayIndex(startDate)) % rule.interval === 0;
      if (rule.byDay) matches = matches && rule.byDay.includes(weekdayOf(date));
    } else {
      matches =
        (weekIndex(date) - weekIndex(startDate)) % rule.interval === 0 && byDay.includes(weekdayOf(date));
    }
    if (!matches) continue;

    const start = zonedToUtc(date, startMinute, tz);
    if (start < event.start) continue;
    if (rule.until !== null && start > rule.until) break;
    if (rule.count !== null && produced >= rule.count) break;
    produced++;
    const occ = { start, end: start + duration };
    if (overlaps(occ)) out.push(occ);
  }
  return out;
}
