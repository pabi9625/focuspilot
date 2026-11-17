import type { AvailabilityRuleRow, CheckinRow, ProtectedBlockRow, ScheduleBlockRow, StatsHourlyRow, TaskRow } from '../db/schema';
import { computeStats, type PeriodStats } from '../planning/stats';
import { expandWeeklyRules } from '../scheduler';
import {
  addLocalDays,
  DAY,
  expandOccurrences,
  formatTimeRange,
  localDateKey,
  localDateOf,
  weekdayOf,
  zonedToUtc,
  type Interval,
  type LocalDate,
} from '../time';

/** Pure dashboard computations (FR8.1–FR8.3). Everything takes rows + timezone + now. */

export type Period = 'week' | 'month';
export type Range = Interval & { days: LocalDate[] };

const WEEKDAY_LABEL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Monday of the local week containing `ms`. */
export function mondayOf(ms: number, tz: string): LocalDate {
  const d = localDateOf(ms, tz);
  return addLocalDays(d, -((weekdayOf(d) + 6) % 7));
}

export function rangeFromDays(first: LocalDate, count: number, tz: string): Range {
  const days = Array.from({ length: count }, (_, i) => addLocalDays(first, i));
  return { start: zonedToUtc(first, 0, tz), end: zonedToUtc(addLocalDays(first, count), 0, tz), days };
}

/** Week = Mon–Sun containing now (dashboard.dc.html); month = the last 30 days including today. */
export function periodRange(period: Period, now: number, tz: string, offset = 0): Range {
  if (period === 'week') return rangeFromDays(addLocalDays(mondayOf(now, tz), 7 * offset), 7, tz);
  return rangeFromDays(addLocalDays(localDateOf(now, tz), -29 + 30 * offset), 30, tz);
}

const minutes = (b: { start_at: string; end_at: string }) => (Date.parse(b.end_at) - Date.parse(b.start_at)) / 60_000;

function inRange(b: { start_at: string }, r: Interval) {
  const s = Date.parse(b.start_at);
  return s >= r.start && s < r.end;
}

export type Kpis = {
  completion: { rate: number | null; delta: number | null };
  focus: { doneMinutes: number; plannedMinutes: number; rescheduledMinutes: number };
  streak: { current: number; best: number };
  rest: { minutes: number; labels: string[] };
};

/** A productive day: something finished, and ≥ 60% of finished blocks done (partly = half). */
function dayScore(blocks: ScheduleBlockRow[]): 'productive' | 'unproductive' | 'none' {
  let finished = 0;
  let score = 0;
  for (const b of blocks) {
    if (b.status === 'done') score += 1;
    else if (b.status === 'partial') score += 0.5;
    if (['done', 'partial', 'skipped', 'no_response'].includes(b.status)) finished++;
  }
  if (!finished) return 'none';
  return score / finished >= 0.6 ? 'productive' : 'unproductive';
}

/** Current and best productive-day streak over the last 60 days. Days with nothing finished don't break it. */
export function streaks(blocks: ScheduleBlockRow[], now: number, tz: string): { current: number; best: number } {
  const today = localDateOf(now, tz);
  const byDay = new Map<string, ScheduleBlockRow[]>();
  for (const b of blocks) {
    if (b.status === 'moved') continue;
    const k = localDateKey(localDateOf(Date.parse(b.start_at), tz));
    byDay.set(k, [...(byDay.get(k) ?? []), b]);
  }
  let best = 0;
  let run = 0;
  let current = 0;
  let currentOpen = true;
  for (let i = 59; i >= 0; i--) {
    const s = dayScore(byDay.get(localDateKey(addLocalDays(today, -i))) ?? []);
    if (s === 'productive') run++;
    else if (s === 'unproductive') run = 0;
    best = Math.max(best, run);
  }
  // Current: walk back from today (today counts only once something finished).
  for (let i = 0; i < 60 && currentOpen; i++) {
    const s = dayScore(byDay.get(localDateKey(addLocalDays(today, -i))) ?? []);
    if (s === 'productive') current++;
    else if (s === 'unproductive') currentOpen = false;
  }
  return { current, best };
}

export function kpis(
  blocks: ScheduleBlockRow[],
  checkins: CheckinRow[],
  protectedRows: ProtectedBlockRow[],
  range: Interval,
  previous: Interval,
  tz: string,
  now: number,
): Kpis {
  const cur = computeStats(blocks, checkins, protectedRows, range, tz);
  const prev = computeStats(blocks, checkins, protectedRows, previous, tz);
  const rescheduled = blocks
    .filter((b) => inRange(b, range) && (b.status === 'skipped' || b.status === 'no_response'))
    .reduce((s, b) => s + minutes(b), 0);
  const labels = [
    ...new Set(
      protectedRows
        .filter((p) => p.type === 'free_time' && expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, tz, range).length)
        .map((p) => p.label ?? 'Free time'),
    ),
  ];
  return {
    completion: {
      rate: cur.completionRate,
      delta: cur.completionRate !== null && prev.completionRate !== null ? cur.completionRate - prev.completionRate : null,
    },
    focus: { doneMinutes: cur.focusMinutesDone, plannedMinutes: cur.focusMinutesPlanned, rescheduledMinutes: rescheduled },
    streak: streaks(blocks, now, tz),
    rest: { minutes: cur.restMinutesHonored, labels },
  };
}

export type DayBar = { key: string; label: string; plannedHours: number; doneHours: number };

/** Planned vs done hours per day (FR8.3). */
export function dailyBars(blocks: ScheduleBlockRow[], checkins: CheckinRow[], range: Range, tz: string, period: Period): DayBar[] {
  return range.days.map((d) => {
    const dayRange = { start: zonedToUtc(d, 0, tz), end: zonedToUtc(addLocalDays(d, 1), 0, tz) };
    const s: PeriodStats = computeStats(blocks, checkins, [], dayRange, tz);
    return {
      key: localDateKey(d),
      label: period === 'week' ? WEEKDAY_LABEL[weekdayOf(d)]! : String(d.day),
      plannedHours: Math.round((s.focusMinutesPlanned / 60) * 10) / 10,
      doneHours: Math.round((s.focusMinutesDone / 60) * 10) / 10,
    };
  });
}

export const HEAT_HOURS = [6, 8, 10, 12, 14, 16, 18, 20, 22];
export const HEAT_DAYS = [1, 2, 3, 4, 5, 6, 0]; // Mon … Sun

export type HeatCell = { hour: number; rate: number | null; off: boolean; samples: number };
export type HeatRow = { weekday: number; label: string; cells: HeatCell[] };

/** Best hours to focus (FR8.3): completion over 2-hour buckets, all categories, weighted by samples. */
export function heatmap(stats: StatsHourlyRow[], rules: AvailabilityRuleRow[], tz: string, now: number): HeatRow[] {
  // Off time per weekday/hour, measured on the current week (local wall clock).
  const monday = mondayOf(now, tz);
  const weekStart = zonedToUtc(monday, 0, tz);
  const off = expandWeeklyRules(
    rules.map((r) => ({ weekday: r.weekday, start: r.start_time, end: r.end_time, kind: r.kind })),
    'off',
    tz,
    weekStart - DAY,
    weekStart + 8 * DAY,
  );
  return HEAT_DAYS.map((wd) => {
    const date = addLocalDays(monday, (wd + 6) % 7);
    return {
      weekday: wd,
      label: WEEKDAY_LABEL[wd]!,
      cells: HEAT_HOURS.map((h) => {
        const rows = stats.filter((s) => s.weekday === wd && (s.hour === h || s.hour === h + 1));
        const samples = rows.reduce((n, r) => n + r.planned_count, 0);
        const rate = samples ? rows.reduce((n, r) => n + r.completion_rate * r.planned_count, 0) / samples : null;
        const slotStart = zonedToUtc(date, h * 60, tz);
        const slotEnd = zonedToUtc(date, (h + 2) * 60, tz);
        const isOff = off.some((o) => o.start <= slotStart && o.end >= slotEnd);
        return { hour: h, rate, off: isOff, samples };
      }),
    };
  });
}

export type CategoryRow = { name: string; rate: number; doneMinutes: number };

/** Completion by category (FR8.3) over finished blocks in the range. */
export function categories(blocks: ScheduleBlockRow[], checkins: CheckinRow[], tasks: TaskRow[], range: Interval, tz: string): CategoryRow[] {
  const cat = new Map(tasks.map((t) => [t.id, t.category]));
  const groups = new Map<string, ScheduleBlockRow[]>();
  for (const b of blocks) {
    if (!inRange(b, range)) continue;
    const c = cat.get(b.task_id);
    if (!c) continue;
    const key = c.trim().toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  const out: CategoryRow[] = [];
  for (const rows of groups.values()) {
    const s = computeStats(rows, checkins, [], range, tz);
    if (s.completionRate === null) continue;
    out.push({ name: cat.get(rows[0]!.task_id)!, rate: s.completionRate, doneMinutes: s.focusMinutesDone });
  }
  return out.sort((a, b) => b.doneMinutes - a.doneMinutes || a.name.localeCompare(b.name));
}

export type TodayItem = {
  key: string;
  start: number;
  time: string;
  title: string;
  status: 'Done' | 'Partly' | 'In progress' | 'Planned' | 'Skipped' | 'Missed' | 'Protected';
  moved: boolean;
};

/** Today's plan for the dashboard list (FR8.1). */
export function todayItems(
  blocks: ScheduleBlockRow[],
  tasks: TaskRow[],
  protectedRows: ProtectedBlockRow[],
  tz: string,
  now: number,
): TodayItem[] {
  const d = localDateOf(now, tz);
  const day = { start: zonedToUtc(d, 0, tz), end: zonedToUtc(addLocalDays(d, 1), 0, tz) };
  const title = new Map(tasks.map((t) => [t.id, t.title]));
  const items: TodayItem[] = [];
  for (const b of blocks) {
    if (b.status === 'moved' || !inRange(b, day)) continue;
    const s = Date.parse(b.start_at);
    const e = Date.parse(b.end_at);
    const status: TodayItem['status'] =
      b.status === 'done'
        ? 'Done'
        : b.status === 'partial'
          ? 'Partly'
          : b.status === 'skipped'
            ? 'Skipped'
            : b.status === 'no_response'
              ? 'Missed'
              : now >= s && now < e
                ? 'In progress'
                : 'Planned';
    const moved = b.reasons.some((r) => r.startsWith('Moved'));
    items.push({ key: b.id, start: s, time: formatTimeRange(s, e, tz), title: title.get(b.task_id) ?? 'Task', status, moved });
  }
  for (const p of protectedRows) {
    if (p.type !== 'free_time') continue;
    for (const o of expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, tz, day)) {
      items.push({ key: `${p.id}-${o.start}`, start: o.start, time: formatTimeRange(o.start, o.end, tz), title: `Free time · ${p.label ?? 'Free time'}`, status: 'Protected', moved: false });
    }
  }
  return items.sort((a, b) => a.start - b.start);
}
