import { describe, expect, it } from 'vitest';
import type { CheckinRow, ExternalEventRow, ProtectedBlockRow, ScheduleBlockRow, TaskRow } from '../db/schema';
import { parseSettings } from '../planning/settings';
import { addLocalDays, parseHHMM, zonedToUtc } from '../time';
import {
  blockState,
  collectItems,
  subtractAll,
  GRID_PX,
  hourLabels,
  labelFor,
  layoutDay,
  nowLineTop,
  offBands,
  rulesUsed,
  weekWork,
} from './calendar-layout';
import { categories, dailyBars, heatmap, kpis, mondayOf, periodRange, streaks, todayItems } from './metrics';

const TZ = 'Asia/Colombo';
const TUE = { year: 2026, month: 11, day: 17 };
const at = (hhmm: string, d = 0) => zonedToUtc(addLocalDays(TUE, d), parseHHMM(hhmm), TZ);
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = at('16:30');

let n = 0;
const task = (id: string, over: Partial<TaskRow> = {}): TaskRow => ({
  id,
  user_id: 'u',
  title: id,
  category: 'Study',
  est_minutes: 120,
  remaining_minutes: 60,
  deadline_at: null,
  priority: 3,
  preferred_time: null,
  splittable: true,
  min_chunk_minutes: 30,
  status: 'open',
  created_at: iso(at('06:00', -10)),
  ...over,
});
const block = (taskId: string, start: number, end: number, status: ScheduleBlockRow['status'], reasons: string[] = []): ScheduleBlockRow => ({
  id: `b${++n}`,
  user_id: 'u',
  task_id: taskId,
  start_at: iso(start),
  end_at: iso(end),
  status,
  google_event_id: null,
  created_by: 'ai',
  reasons,
});
const free = (start: number, end: number, label: string, rrule: string | null = null): ProtectedBlockRow => ({
  id: `p${++n}`,
  user_id: 'u',
  type: 'free_time',
  label,
  start_at: iso(start),
  end_at: iso(end),
  rrule,
});

describe('periods', () => {
  it('week = Monday–Sunday containing now; month = last 30 days; offsets move by a period', () => {
    expect(mondayOf(NOW, TZ)).toEqual({ year: 2026, month: 11, day: 16 });
    const w = periodRange('week', NOW, TZ);
    expect(w.days[0]).toEqual({ year: 2026, month: 11, day: 16 });
    expect(w.days[6]).toEqual({ year: 2026, month: 11, day: 22 });
    expect(periodRange('week', NOW, TZ, -1).days[0]).toEqual({ year: 2026, month: 11, day: 9 });
    const m = periodRange('month', NOW, TZ);
    expect(m.days).toHaveLength(30);
    expect(m.days[29]).toEqual(TUE);
  });
});

describe('KPIs (FR8.2)', () => {
  it('completion with change vs the previous week, focus hours, rescheduled, rest honored', () => {
    const blocks = [
      block('a', at('09:00', -1), at('10:00', -1), 'done'),
      block('a', at('11:00', -1), at('12:00', -1), 'partial'),
      block('a', at('14:00', -1), at('15:00', -1), 'skipped'),
      block('a', at('09:00'), at('10:00'), 'done'),
      block('a', at('09:00', -8), at('10:00', -8), 'skipped'), // last week
      block('a', at('11:00', -8), at('12:00', -8), 'done'),
    ];
    const checkins: CheckinRow[] = [];
    const prot = [free(at('19:00'), at('21:00'), 'Football'), free(at('16:00', 4), at('18:00', 4), 'Gym', 'FREQ=WEEKLY;BYDAY=SA')];
    const week = periodRange('week', NOW, TZ);
    const prev = periodRange('week', NOW, TZ, -1);
    const k = kpis(blocks, checkins, prot, week, prev, TZ, NOW);
    expect(k.completion.rate).toBeCloseTo(2.5 / 4);
    expect(k.completion.delta).toBeCloseTo(2.5 / 4 - 0.5);
    expect(k.focus).toEqual({ doneMinutes: 150, plannedMinutes: 240, rescheduledMinutes: 60 });
    expect(k.rest).toEqual({ minutes: 240, labels: ['Football', 'Gym'] });
  });

  it('counts productive-day streaks; empty days do not break them', () => {
    const blocks = [
      block('a', at('09:00', -5), at('10:00', -5), 'done'),
      block('a', at('09:00', -4), at('10:00', -4), 'skipped'), // unproductive → breaks
      block('a', at('09:00', -3), at('10:00', -3), 'done'),
      // -2: nothing finished → neutral
      block('a', at('09:00', -1), at('10:00', -1), 'done'),
      block('a', at('11:00', -1), at('12:00', -1), 'partial'),
      block('a', at('09:00'), at('10:00'), 'done'),
    ];
    expect(streaks(blocks, NOW, TZ)).toEqual({ current: 3, best: 3 });
    expect(streaks([], NOW, TZ)).toEqual({ current: 0, best: 0 });
  });
});

describe('charts (FR8.3)', () => {
  it('daily planned vs done hours', () => {
    const blocks = [block('a', at('09:00', -1), at('11:00', -1), 'done'), block('a', at('09:00'), at('10:00'), 'planned')];
    const bars = dailyBars(blocks, [], periodRange('week', NOW, TZ), TZ, 'week');
    expect(bars.map((b) => b.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(bars[0]).toMatchObject({ plannedHours: 2, doneHours: 2 });
    expect(bars[1]).toMatchObject({ plannedHours: 1, doneHours: 0 });
    expect(dailyBars([], [], periodRange('month', NOW, TZ), TZ, 'month')[29]!.label).toBe('17');
  });

  it('heatmap: 2-hour buckets weighted by samples, grey off time', () => {
    const stats = [
      { user_id: 'u', category: 'Study', weekday: 1, hour: 6, planned_count: 2, done_count: 2, completion_rate: 1, updated_at: '' },
      { user_id: 'u', category: 'Work', weekday: 1, hour: 7, planned_count: 2, done_count: 1, completion_rate: 0.5, updated_at: '' },
    ];
    const rules = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ id: `r${weekday}`, user_id: 'u', weekday, start_time: '22:00:00', end_time: '06:00:00', kind: 'off' as const }));
    const rows = heatmap(stats, rules, TZ, NOW);
    expect(rows.map((r) => r.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(rows[0]!.cells[0]).toEqual({ hour: 6, rate: 0.75, off: false, samples: 4 });
    expect(rows[0]!.cells.at(-1)).toMatchObject({ hour: 22, off: true, rate: null });
    expect(rows[1]!.cells[0]!.rate).toBeNull();
  });

  it('completion by category', () => {
    const tasks = [task('s', { category: 'Study' }), task('w', { category: 'Work' })];
    const blocks = [
      block('s', at('09:00', -1), at('11:00', -1), 'done'),
      block('s', at('12:00', -1), at('13:00', -1), 'skipped'),
      block('w', at('14:00', -1), at('15:00', -1), 'done'),
      block('w', at('18:00'), at('19:00'), 'planned'),
    ];
    expect(categories(blocks, [], tasks, periodRange('week', NOW, TZ), TZ)).toEqual([
      { name: 'Study', rate: 0.5, doneMinutes: 120 },
      { name: 'Work', rate: 1, doneMinutes: 60 },
    ]);
  });

  it("today's list with statuses and protected free time", () => {
    const tasks = [task('AWS course'), task('CA study')];
    const blocks = [
      block('AWS course', at('09:00'), at('10:00'), 'done'),
      block('AWS course', at('16:00'), at('17:00'), 'planned'),
      block('CA study', at('21:15'), at('22:15'), 'planned', ['Moved: you skipped 4:00 PM', 'x']),
      block('CA study', at('09:00', 1), at('10:00', 1), 'planned'),
    ];
    const items = todayItems(blocks, tasks, [free(at('19:00'), at('21:00'), 'Football')], TZ, NOW);
    expect(items.map((i) => [i.time, i.title, i.status, i.moved])).toEqual([
      ['9:00–10:00 AM', 'AWS course', 'Done', false],
      ['4:00–5:00 PM', 'AWS course', 'In progress', false],
      ['7:00–9:00 PM', 'Free time · Football', 'Protected', false],
      ['9:15–10:15 PM', 'CA study', 'Planned', true],
    ]);
  });
});

describe('calendar layout (FR8.6)', () => {
  const tasks = [task('t', { title: 'AWS course' })];

  it('maps block states and labels like the design', () => {
    const b = (status: ScheduleBlockRow['status'], s = at('09:00'), e = at('10:00')) => block('t', s, e, status);
    expect(blockState(b('done'), NOW)).toBe('done');
    expect(blockState(b('partial'), NOW)).toBe('partly');
    expect(blockState(b('skipped'), NOW)).toBe('skipped');
    expect(blockState(b('no_response'), NOW)).toBe('skipped');
    expect(blockState(b('planned', at('16:00'), at('17:00')), NOW)).toBe('now');
    expect(blockState(b('active', at('09:00'), at('10:00')), NOW)).toBe('now');
    expect(blockState(b('planned', at('18:00'), at('19:00')), NOW)).toBe('planned');
    expect(labelFor({ key: 'k', kind: 'block', state: 'skipped', title: 'PaperPal', start: 0, end: 1 })).toBe('✕ PaperPal → moved');
    expect(labelFor({ key: 'k', kind: 'block', state: 'done', title: 'AWS', start: 0, end: 1 })).toBe('✓ AWS');
  });

  it('positions items at 52px/hour from 6:00, splits overlaps into lanes, clips to the day', () => {
    expect(GRID_PX).toBe(936);
    const events: ExternalEventRow[] = [
      { id: 'e1', user_id: 'u', account_id: 'a', provider_event_id: 'x', title: 'Internship', start_at: iso(at('09:00')), end_at: iso(at('13:00')), is_all_day: false, is_busy: true, updated_at: '' },
      { id: 'e2', user_id: 'u', account_id: 'a', provider_event_id: 'y', title: null, start_at: iso(at('12:00')), end_at: iso(at('14:00')), is_all_day: false, is_busy: true, updated_at: '' },
      { id: 'e3', user_id: 'u', account_id: 'a', provider_event_id: 'z', title: 'Holiday', start_at: iso(at('00:00')), end_at: iso(at('00:00', 1)), is_all_day: true, is_busy: false, updated_at: '' },
    ];
    const blocks = [block('t', at('16:00'), at('17:00'), 'planned', ['Earliest free slot']), block('t', at('05:00'), at('07:00'), 'done')];
    const range = { start: at('00:00'), end: at('00:00', 1) };
    const items = collectItems(blocks, tasks, events, [free(at('19:00'), at('21:00'), 'Football')], range, TZ, NOW);
    expect(items.map((i) => i.title).sort()).toEqual(['AWS course', 'AWS course', 'Busy', 'Football', 'Internship']);
    const laid = layoutDay(items, TUE, TZ);
    const intern = laid.find((i) => i.title === 'Internship')!;
    const busy = laid.find((i) => i.title === 'Busy')!;
    expect(intern).toMatchObject({ top: 3 * 52 + 1, height: 4 * 52 - 3, lane: 0, lanes: 2 });
    expect(busy).toMatchObject({ lane: 1, lanes: 2 });
    const early = laid.find((i) => i.state === 'done')!;
    expect(early.top).toBe(1); // clipped at 6:00
    expect(laid.find((i) => i.state === 'now')).toMatchObject({ lanes: 1, reasons: ['Earliest free slot'] });
  });

  it('does not draw free time over off time, and shows busy time like an event', () => {
    const range = { start: at('00:00'), end: at('00:00', 1) };
    const off = [{ start: at('00:00'), end: at('09:00') }];
    const weekend = free(at('00:00', -2), at('09:00'), 'Weekend free'); // ends at 9 AM, all off before that
    const evening = free(at('06:00'), at('11:00'), 'Late start'); // only 9–11 is outside off time
    const meeting: ProtectedBlockRow = { ...free(at('09:00'), at('09:30'), 'Meeting'), type: 'other' };
    const items = collectItems([], [], [], [weekend, evening, meeting], range, TZ, NOW, off);
    expect(items.find((i) => i.title === 'Weekend free')).toBeUndefined();
    expect(items.filter((i) => i.title === 'Late start')).toMatchObject([{ kind: 'free', start: at('09:00'), end: at('11:00') }]);
    expect(items.find((i) => i.title === 'Meeting')).toMatchObject({ kind: 'busy', state: 'event', start: at('09:00') });
    expect(subtractAll({ start: 0, end: 10 }, [{ start: 2, end: 3 }, { start: 8, end: 20 }, { start: 2.5, end: 4 }])).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 8 },
    ]);
  });

  it('off bands, now line and hour labels', () => {
    const off = [{ start: at('23:30', -1), end: at('06:30') }, { start: at('23:30'), end: at('06:30', 1) }];
    expect(offBands(off, TUE, TZ)).toEqual([
      { top: 0, height: 26 },
      { top: 17.5 * 52, height: 26 },
    ]);
    expect(nowLineTop(NOW, TUE, TZ)).toBe(10.5 * 52);
    expect(nowLineTop(NOW, addLocalDays(TUE, 1), TZ)).toBeNull();
    expect(hourLabels()[0]).toEqual({ top: 52 - 7, label: '7AM' });
    expect(hourLabels().at(-1)!.label).toBe('11PM');
  });

  it("this week's work: planned vs needed with deadline and spread notes", () => {
    const week = periodRange('week', NOW, TZ);
    const ca = task('ca', { title: 'CA study', remaining_minutes: 120 });
    const bug = task('bug', { title: 'Login bug', remaining_minutes: 120, deadline_at: iso(at('17:00', 2)) });
    const later = task('later', { title: 'Later', deadline_at: iso(at('09:00', 20)) });
    const blocks = [
      block('ca', at('07:00', -1), at('08:00', -1), 'done'),
      block('ca', at('07:00', 1), at('09:00', 1), 'planned'),
      block('bug', at('18:00'), at('19:00'), 'planned'),
    ];
    const rows = weekWork(blocks, [ca, bug, later], week, TZ, NOW, new Map([[blocks[0]!.id, 50]]));
    expect(rows).toEqual([
      { taskId: 'ca', name: 'CA study', plannedMinutes: 170, neededMinutes: 170, note: 'Spread over 2 days, mostly mornings' },
      { taskId: 'bug', name: 'Login bug', plannedMinutes: 60, neededMinutes: 120, note: "Deadline Thu · 1h doesn't fit yet" },
    ]);
    const fits = weekWork([block('bug', at('09:00', 1), at('11:00', 1), 'planned')], [{ ...bug, remaining_minutes: 120 }], week, TZ, NOW, new Map());
    expect(fits[0]!.note).toBe('Deadline Thu · fits with 1 day spare');
  });

  it('lists the rules actually used', () => {
    const r = rulesUsed(parseSettings({ bufferMinutes: 15, dailyCapMinutes: 300 }), true);
    expect(r).toContain('15-min buffer between blocks');
    expect(r).toContain('Max 5h focused work per day');
    expect(r).toContain('Prefers the hours you usually finish work');
    expect(rulesUsed(parseSettings({}), false)).not.toContain('Prefers the hours you usually finish work');
  });
});
