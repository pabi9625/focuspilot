import { describe, expect, it } from 'vitest';
import {
  addLocalDays,
  ceilToMinutes,
  expandOccurrences,
  localParts,
  parseHHMM,
  parseRRule,
  startOfLocalDay,
  weekdayOf,
  zonedToUtc,
} from './index';

const COLOMBO = 'Asia/Colombo';
const NY = 'America/New_York';
const LONDON = 'Europe/London';
const d = (year: number, month: number, day: number) => ({ year, month, day });
const iso = (ms: number) => new Date(ms).toISOString();

describe('parseHHMM', () => {
  it('parses times, including Postgres seconds and 24:00', () => {
    expect(parseHHMM('09:30')).toBe(570);
    expect(parseHHMM('7:05')).toBe(425);
    expect(parseHHMM('23:30:00')).toBe(1410);
    expect(parseHHMM('24:00')).toBe(1440);
  });
  it('rejects bad input', () => {
    expect(() => parseHHMM('25:00')).toThrow();
    expect(() => parseHHMM('24:30')).toThrow();
    expect(() => parseHHMM('9am')).toThrow();
  });
});

describe('zonedToUtc / localParts', () => {
  it('handles Colombo +05:30', () => {
    expect(iso(zonedToUtc(d(2026, 11, 16), 9 * 60, COLOMBO))).toBe('2026-11-16T03:30:00.000Z');
    const p = localParts(Date.parse('2026-11-16T03:30:00Z'), COLOMBO);
    expect(p).toMatchObject({ year: 2026, month: 11, day: 16, hour: 9, minute: 0, weekday: 1 });
  });

  it('treats 1440 minutes as next midnight', () => {
    expect(zonedToUtc(d(2026, 11, 16), 1440, COLOMBO)).toBe(zonedToUtc(d(2026, 11, 17), 0, COLOMBO));
  });

  it('DST spring-forward gap moves forward (New York 2026-03-08 02:30 → 03:30 EDT)', () => {
    expect(iso(zonedToUtc(d(2026, 3, 8), 150, NY))).toBe('2026-03-08T07:30:00.000Z');
    expect(localParts(zonedToUtc(d(2026, 3, 8), 150, NY), NY)).toMatchObject({ hour: 3, minute: 30 });
  });

  it('DST fall-back overlap picks the earlier instant (New York 2026-11-01 01:30 EDT)', () => {
    expect(iso(zonedToUtc(d(2026, 11, 1), 90, NY))).toBe('2026-11-01T05:30:00.000Z');
  });

  it('London: BST start and end', () => {
    expect(iso(zonedToUtc(d(2026, 3, 29), 12 * 60, LONDON))).toBe('2026-03-29T11:00:00.000Z');
    expect(iso(zonedToUtc(d(2026, 10, 25), 12 * 60, LONDON))).toBe('2026-10-25T12:00:00.000Z');
  });

  it('local day length follows DST (23h / 25h)', () => {
    const springStart = startOfLocalDay(Date.parse('2026-03-08T15:00:00Z'), NY);
    const springNext = zonedToUtc(d(2026, 3, 9), 0, NY);
    expect((springNext - springStart) / 3_600_000).toBe(23);
    const fallStart = zonedToUtc(d(2026, 11, 1), 0, NY);
    const fallNext = zonedToUtc(d(2026, 11, 2), 0, NY);
    expect((fallNext - fallStart) / 3_600_000).toBe(25);
  });
});

describe('calendar helpers', () => {
  it('adds days across month/year ends and knows weekdays', () => {
    expect(addLocalDays(d(2026, 12, 31), 1)).toEqual(d(2027, 1, 1));
    expect(addLocalDays(d(2026, 3, 1), -1)).toEqual(d(2026, 2, 28));
    expect(weekdayOf(d(2026, 11, 16))).toBe(1); // Monday
    expect(weekdayOf(d(2026, 11, 22))).toBe(0); // Sunday
  });
  it('ceilToMinutes rounds up to the grid', () => {
    const t = Date.parse('2026-11-16T03:31:10Z');
    expect(iso(ceilToMinutes(t, 5))).toBe('2026-11-16T03:35:00.000Z');
    expect(ceilToMinutes(Date.parse('2026-11-16T03:35:00Z'), 5)).toBe(Date.parse('2026-11-16T03:35:00Z'));
  });
});

describe('parseRRule', () => {
  it('parses the supported subset', () => {
    expect(parseRRule('FREQ=WEEKLY;BYDAY=SA')).toEqual({ freq: 'WEEKLY', interval: 1, byDay: [6], until: null, count: null });
    expect(parseRRule('RRULE:FREQ=DAILY;INTERVAL=2;COUNT=3')).toMatchObject({ freq: 'DAILY', interval: 2, count: 3 });
    expect(parseRRule('FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261231').until).toBe(Date.UTC(2026, 11, 31, 23, 59, 59));
  });
  it('rejects unsupported rules', () => {
    expect(() => parseRRule('FREQ=MONTHLY')).toThrow(/FREQ/);
    expect(() => parseRRule('FREQ=WEEKLY;BYMONTH=1')).toThrow(/BYMONTH/);
    expect(() => parseRRule('FREQ=WEEKLY;BYDAY=XX')).toThrow(/BYDAY/);
    expect(() => parseRRule('FREQ=DAILY;COUNT=2;UNTIL=20261231')).toThrow();
  });
});

describe('expandOccurrences', () => {
  // Saturday 2026-11-21 16:00–18:00 Colombo: "Every Saturday 4–6pm is gym"
  const gym = { start: zonedToUtc(d(2026, 11, 21), 16 * 60, COLOMBO), end: zonedToUtc(d(2026, 11, 21), 18 * 60, COLOMBO) };

  it('returns a one-off event only when it overlaps the window', () => {
    expect(expandOccurrences(gym, null, COLOMBO, { start: gym.start - 1, end: gym.end + 1 })).toEqual([gym]);
    expect(expandOccurrences(gym, null, COLOMBO, { start: gym.end, end: gym.end + 1000 })).toEqual([]);
  });

  it('expands weekly occurrences inside the window', () => {
    const window = { start: zonedToUtc(d(2026, 11, 16), 0, COLOMBO), end: zonedToUtc(d(2026, 12, 7), 0, COLOMBO) };
    const occ = expandOccurrences(gym, 'FREQ=WEEKLY;BYDAY=SA', COLOMBO, window);
    expect(occ.map((o) => localParts(o.start, COLOMBO).day)).toEqual([21, 28, 5]);
    expect(occ.every((o) => o.end - o.start === 2 * 3_600_000)).toBe(true);
  });

  it('respects COUNT, UNTIL and INTERVAL', () => {
    const window = { start: gym.start, end: gym.start + 60 * 86_400_000 };
    expect(expandOccurrences(gym, 'FREQ=WEEKLY;COUNT=2', COLOMBO, window)).toHaveLength(2);
    expect(expandOccurrences(gym, 'FREQ=WEEKLY;UNTIL=20261205', COLOMBO, window)).toHaveLength(3);
    const biweekly = expandOccurrences(gym, 'FREQ=WEEKLY;INTERVAL=2', COLOMBO, { start: gym.start, end: gym.start + 30 * 86_400_000 });
    expect(biweekly.map((o) => localParts(o.start, COLOMBO).day)).toEqual([21, 5, 19]);
  });

  it('daily with BYDAY (weekdays)', () => {
    const lunch = { start: zonedToUtc(d(2026, 11, 16), 13 * 60, COLOMBO), end: zonedToUtc(d(2026, 11, 16), 14 * 60, COLOMBO) };
    const occ = expandOccurrences(lunch, 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', COLOMBO, {
      start: lunch.start,
      end: zonedToUtc(d(2026, 11, 23), 0, COLOMBO),
    });
    expect(occ).toHaveLength(5);
  });

  it('keeps local wall-clock time across DST (New York, weekly Saturday 10:00)', () => {
    const start = zonedToUtc(d(2026, 10, 31), 10 * 60, NY); // DST ends Sun 2026-11-01
    const occ = expandOccurrences({ start, end: start + 3_600_000 }, 'FREQ=WEEKLY', NY, {
      start,
      end: start + 14 * 86_400_000,
    });
    expect(occ.map((o) => localParts(o.start, NY).hour)).toEqual([10, 10]);
    expect(occ[1]!.start - occ[0]!.start).toBe(7 * 86_400_000 + 3_600_000); // 25h day inside
  });
});

describe('more time helpers', () => {
  it('formats HH:MM and validates time zones', async () => {
    const { formatHHMM, isValidTimeZone } = await import('./index');
    expect(formatHHMM(570)).toBe('09:30');
    expect(formatHHMM(0)).toBe('00:00');
    expect(isValidTimeZone('Asia/Colombo')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });

  it('rejects malformed RRULE values', () => {
    expect(() => parseRRule('FREQ=WEEKLY;INTERVAL=0')).toThrow(/INTERVAL/);
    expect(() => parseRRule('FREQ=WEEKLY;COUNT=-1')).toThrow(/COUNT/);
    expect(() => parseRRule('FREQ=WEEKLY;UNTIL=2026-12-31')).toThrow(/UNTIL/);
    expect(() => parseRRule('FREQ')).toThrow(/Invalid/);
    expect(parseRRule('FREQ=WEEKLY;;BYDAY=SA,SA').byDay).toEqual([6]);
    expect(parseRRule('FREQ=WEEKLY;UNTIL=20261231T120000Z').until).toBe(Date.UTC(2026, 11, 31, 12, 0, 0));
  });

  it('skips occurrences before the first one and stops at UNTIL', () => {
    // First occurrence Wednesday; BYDAY includes Monday of the same week (before start) → skipped.
    const wed = zonedToUtc(d(2026, 11, 18), 600, COLOMBO);
    const occ = expandOccurrences({ start: wed, end: wed + 3_600_000 }, 'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261124', COLOMBO, {
      start: wed - 7 * 86_400_000,
      end: wed + 30 * 86_400_000,
    });
    expect(occ.map((o) => localParts(o.start, COLOMBO).day)).toEqual([18, 23]);
  });
});

describe('format & parse', () => {
  it('parses local, absolute and date-only values', async () => {
    const { parseDateTime } = await import('./index');
    expect(iso(parseDateTime('2026-11-20T17:00', COLOMBO).ms)).toBe('2026-11-20T11:30:00.000Z');
    expect(iso(parseDateTime('2026-11-20 17:00', COLOMBO).ms)).toBe('2026-11-20T11:30:00.000Z');
    expect(parseDateTime('2026-11-20T11:30:00Z', COLOMBO)).toEqual({ ms: Date.parse('2026-11-20T11:30:00Z'), dateOnly: false });
    expect(iso(parseDateTime('2026-11-20T17:00+05:30', NY).ms)).toBe('2026-11-20T11:30:00.000Z');
    expect(parseDateTime('2026-11-20', COLOMBO).dateOnly).toBe(true);
    expect(() => parseDateTime('next friday', COLOMBO)).toThrow();
    expect(() => parseDateTime('2026-13-01', COLOMBO)).toThrow();
    expect(() => parseDateTime('2026-11-20T25:00', COLOMBO)).toThrow();
    expect(() => parseDateTime('2026-11-20Tnope+05:30', COLOMBO)).toThrow();
  });

  it('formats times, ranges, days and durations like the designs', async () => {
    const { formatTime, formatTimeRange, formatDay, formatDayTime, formatDuration, toLocalIso } = await import('./index');
    const four = zonedToUtc(d(2026, 11, 16), 16 * 60, COLOMBO);
    const five = zonedToUtc(d(2026, 11, 16), 17 * 60, COLOMBO);
    const morning = zonedToUtc(d(2026, 11, 16), 11 * 60 + 30, COLOMBO);
    const midnight = zonedToUtc(d(2026, 11, 16), 0, COLOMBO);
    expect(formatTime(four, COLOMBO)).toBe('4:00 PM');
    expect(formatTime(midnight, COLOMBO)).toBe('12:00 AM');
    expect(formatTimeRange(four, five, COLOMBO)).toBe('4:00–5:00 PM');
    expect(formatTimeRange(morning, five, COLOMBO)).toBe('11:30 AM–5:00 PM');
    expect(formatDay(four, COLOMBO, four)).toBe('Today');
    expect(formatDay(four + 86_400_000, COLOMBO, four)).toBe('Tomorrow');
    expect(formatDay(four - 86_400_000, COLOMBO, four)).toBe('Yesterday');
    expect(formatDay(four + 3 * 86_400_000, COLOMBO, four)).toBe('Thu 19 Nov');
    expect(formatDayTime(four, COLOMBO, four)).toBe('4:00 PM');
    expect(formatDayTime(four, COLOMBO, four, true)).toBe('Today 4:00 PM');
    expect(formatDayTime(four + 86_400_000, COLOMBO, four)).toBe('Tomorrow 4:00 PM');
    expect(formatDuration(160)).toBe('2h 40m');
    expect(formatDuration(120)).toBe('2h');
    expect(formatDuration(45)).toBe('45 min');
    expect(toLocalIso(four, COLOMBO)).toBe('2026-11-16T16:00');
  });
});
