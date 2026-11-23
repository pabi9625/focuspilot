import { describe, expect, it } from 'vitest';
import { addLocalDays, expandOccurrences, localParts, parseHHMM, zonedToUtc, type LocalDate } from '../time';
import { hourPreferenceMatches, schedule, windowKindForTask } from './schedule';
import {
  DEFAULT_SCHEDULER_SETTINGS,
  type AvailabilityRule,
  type ExistingBlock,
  type HourPreference,
  type ScheduleInput,
  type ScheduleResult,
  type SchedulerTask,
} from './types';

// ---------------------------------------------------------------------------
// Fixtures — Monday 16 Nov 2026, Asia/Colombo (+05:30, no DST)
// ---------------------------------------------------------------------------
const TZ = 'Asia/Colombo';
const MON: LocalDate = { year: 2026, month: 11, day: 16 };
const MIN = 60_000;

const at = (dayOffset: number, hhmm: string, tz = TZ, base = MON) =>
  zonedToUtc(addLocalDays(base, dayOffset), parseHHMM(hhmm), tz);

const hm = (ms: number, tz = TZ) => {
  const p = localParts(ms, tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};
const dayKey = (ms: number, tz = TZ) => {
  const p = localParts(ms, tz);
  return `${p.month}/${p.day}`;
};

const sleepRules = (wake = '06:30', sleep = '23:30'): AvailabilityRule[] =>
  [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: sleep, end: wake, kind: 'off' as const }));

const weekdays = [1, 2, 3, 4, 5];

function task(over: Partial<SchedulerTask> = {}): SchedulerTask {
  return {
    id: 't1',
    title: 'Task',
    category: 'general',
    remainingMinutes: 60,
    deadline: null,
    priority: 3,
    preferredTime: null,
    splittable: true,
    minChunkMinutes: 30,
    createdAt: at(-1, '12:00'),
    ...over,
  };
}

function input(over: Partial<ScheduleInput> = {}): ScheduleInput {
  return {
    now: at(0, '08:00'),
    timezone: TZ,
    horizonDays: 7,
    tasks: [],
    rules: sleepRules(),
    busy: [],
    protectedBlocks: [],
    existingBlocks: [],
    stats: [],
    offUntil: null,
    ...over,
  };
}

const minutesOf = (r: ScheduleResult, taskId: string) =>
  r.blocks.filter((b) => b.taskId === taskId).reduce((s, b) => s + (b.end - b.start) / MIN, 0);

const blocksOf = (r: ScheduleResult, taskId: string) => r.blocks.filter((b) => b.taskId === taskId);

/** Hard-rule invariants that must hold for every schedule. */
function assertValid(inp: ScheduleInput, r: ScheduleResult) {
  const s = { ...DEFAULT_SCHEDULER_SETTINGS, ...inp.settings };
  const horizonEnd = inp.now + inp.horizonDays * 24 * 60 * MIN;
  const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) =>
    a.start < b.end && b.start < a.end;
  const buffer = s.bufferMinutes * MIN;

  // Hard exclusions
  const window = { start: inp.now - 2 * 24 * 60 * MIN, end: horizonEnd + 2 * 24 * 60 * MIN };
  const hard: { start: number; end: number }[] = [];
  for (let i = -2; i < inp.horizonDays + 2; i++) {
    const nowDate = localParts(inp.now, inp.timezone);
    const date = addLocalDays({ year: nowDate.year, month: nowDate.month, day: nowDate.day }, i);
    const wd = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
    for (const rule of inp.rules.filter((x) => x.kind === 'off' && x.weekday === wd)) {
      const st = parseHHMM(rule.start);
      let en = parseHHMM(rule.end);
      if (en <= st) en += 1440;
      hard.push({ start: zonedToUtc(date, st, inp.timezone), end: zonedToUtc(date, en, inp.timezone) });
    }
  }
  for (const p of inp.protectedBlocks) hard.push(...expandOccurrences(p, p.rrule, inp.timezone, window));
  if (inp.offUntil) hard.push({ start: inp.now, end: inp.offUntil });

  const kept = inp.existingBlocks.filter((b) => r.keptBlockIds.includes(b.id) && b.status !== 'moved');
  const placed = [...r.blocks].sort((a, b) => a.start - b.start);
  const dailyLoad = new Map<string, number>();
  for (const b of kept) {
    if (['planned', 'active', 'done', 'partial'].includes(b.status)) {
      dailyLoad.set(dayKey(b.start, inp.timezone), (dailyLoad.get(dayKey(b.start, inp.timezone)) ?? 0) + (b.end - b.start) / MIN);
    }
  }

  for (const b of placed) {
    expect(b.end).toBeGreaterThan(b.start);
    expect(b.start).toBeGreaterThanOrEqual(inp.now);
    expect(b.end).toBeLessThanOrEqual(horizonEnd);
    expect(localParts(b.start, inp.timezone).minute % s.gridMinutes).toBe(0);
    expect(b.reasons.length).toBeGreaterThanOrEqual(2);
    expect(b.reasons.length).toBeLessThanOrEqual(4);
    for (const h of hard) expect(overlaps(b, h), `block ${hm(b.start)} overlaps hard exclusion`).toBe(false);
    for (const busy of inp.busy) {
      expect(overlaps(b, { start: busy.start - buffer, end: busy.end + buffer }), 'busy+buffer').toBe(false);
    }
    for (const k of kept.filter((k) => k.end > inp.now)) {
      expect(overlaps(b, { start: k.start - buffer, end: k.end + buffer }), 'kept block+buffer').toBe(false);
    }
    const t = inp.tasks.find((x) => x.id === b.taskId);
    expect(t).toBeDefined();
    if (t?.deadline) expect(b.end).toBeLessThanOrEqual(t.deadline);
    const minutes = (b.end - b.start) / MIN;
    if (t && !t.splittable) expect(minutes).toBe(t.remainingMinutes);
    const key = dayKey(b.start, inp.timezone);
    dailyLoad.set(key, (dailyLoad.get(key) ?? 0) + minutes);
  }
  for (let i = 1; i < placed.length; i++) {
    expect(placed[i]!.start - placed[i - 1]!.end, 'buffer between blocks').toBeGreaterThanOrEqual(buffer);
  }
  for (const [, load] of dailyLoad) expect(load).toBeLessThanOrEqual(s.dailyCapMinutes);
  // Never more than the task needs
  for (const t of inp.tasks) expect(minutesOf(r, t.id)).toBeLessThanOrEqual(t.remainingMinutes);
}

function run(inp: ScheduleInput): ScheduleResult {
  const r = schedule(inp);
  assertValid(inp, r);
  return r;
}

// ---------------------------------------------------------------------------
describe('windowKindForTask', () => {
  it('maps categories to soft availability windows', () => {
    expect(windowKindForTask({ category: 'Internship', priority: 3 })).toBe('work');
    expect(windowKindForTask({ category: 'work', priority: 3 })).toBe('work');
    expect(windowKindForTask({ category: 'CA exam', priority: 3 })).toBe('study');
    expect(windowKindForTask({ category: 'Learning', priority: 3 })).toBe('study');
    expect(windowKindForTask({ category: 'course', priority: 3 })).toBe('study');
    expect(windowKindForTask({ category: 'general', priority: 3 })).toBeNull();
  });
});

describe('basic placement', () => {
  it('places a task in the earliest free slot, on the 5-minute grid, with reasons', () => {
    const r = run(input({ now: at(0, '08:02'), tasks: [task()] }));
    expect(r.blocks).toHaveLength(1);
    expect(hm(r.blocks[0]!.start)).toBe('08:05');
    expect(hm(r.blocks[0]!.end)).toBe('09:05');
    expect(r.unscheduled).toEqual([]);
  });

  it('returns nothing for no tasks and ignores tasks with 0 minutes left', () => {
    expect(run(input()).blocks).toEqual([]);
    expect(run(input({ tasks: [task({ remainingMinutes: 0 })] })).blocks).toEqual([]);
  });

  it('never schedules during sleep (off window crossing midnight)', () => {
    const r = run(input({ now: at(0, '23:20'), tasks: [task()] })); // only 10 min before sleep
    expect(dayKey(r.blocks[0]!.start)).toBe('11/17');
    expect(hm(r.blocks[0]!.start)).toBe('06:30');
  });

  it('respects the early-morning part of the previous evening’s sleep rule', () => {
    const r = run(input({ now: at(0, '02:00'), tasks: [task()] }));
    expect(dayKey(r.blocks[0]!.start)).toBe('11/16');
    expect(hm(r.blocks[0]!.start)).toBe('06:30');
  });

  it('respects off mode until the given time', () => {
    const r = run(input({ offUntil: at(0, '13:00'), tasks: [task()] }));
    expect(hm(r.blocks[0]!.start)).toBe('13:00');
  });

  it('never places blocks beyond the horizon and reports the rest', () => {
    const inp = input({ horizonDays: 1, tasks: [task({ remainingMinutes: 2000 })] });
    const r = run(inp);
    expect(r.unscheduled).toHaveLength(1);
    expect(r.unscheduled[0]).toMatchObject({ taskId: 't1', cause: 'horizon' });
    expect(r.unscheduled[0]!.missingMinutes).toBe(2000 - minutesOf(r, 't1'));
  });
});

describe('busy time, protected time and buffers', () => {
  it('keeps a buffer before and after busy events', () => {
    const busy = [{ start: at(0, '08:00'), end: at(0, '09:00'), label: 'Standup' }];
    const r = run(input({ busy, tasks: [task()] }));
    expect(hm(r.blocks[0]!.start)).toBe('09:10');
    expect(r.blocks[0]!.reasons).toContain('10 min buffer after Standup');
  });

  it('keeps a buffer between consecutive blocks', () => {
    const r = run(input({ tasks: [task({ id: 'a' }), task({ id: 'b', createdAt: at(-1, '13:00') })] }));
    expect(hm(blocksOf(r, 'a')[0]!.start)).toBe('08:00');
    expect(hm(blocksOf(r, 'b')[0]!.start)).toBe('09:10');
  });

  it('never schedules in protected free time', () => {
    const protectedBlocks = [
      { id: 'p1', start: at(0, '08:00'), end: at(0, '12:00'), rrule: null, type: 'free_time' as const, label: 'Football' },
    ];
    const r = run(input({ protectedBlocks, tasks: [task()] }));
    expect(hm(r.blocks[0]!.start)).toBe('12:00');
  });

  it('expands recurring free time (every Saturday 4–6pm)', () => {
    const protectedBlocks = [
      {
        id: 'gym',
        start: at(-2, '16:00'), // Sat 14 Nov
        end: at(-2, '18:00'),
        rrule: 'FREQ=WEEKLY;BYDAY=SA',
        type: 'free_time' as const,
        label: 'Gym',
      },
    ];
    const r = run(input({ now: at(5, '15:30'), protectedBlocks, tasks: [task({ remainingMinutes: 240 })] }));
    for (const b of r.blocks) {
      const overlapsGym = b.start < at(5, '18:00') && b.end > at(5, '16:00');
      expect(overlapsGym).toBe(false);
    }
  });

  it('warns when a user-created block overlaps protected time', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'u1', taskId: 't1', start: at(0, '19:00'), end: at(0, '20:00'), status: 'planned', createdBy: 'user' },
    ];
    const protectedBlocks = [
      { id: 'p1', start: at(0, '18:30'), end: at(0, '21:00'), rrule: null, type: 'free_time' as const, label: 'Football' },
    ];
    const r = schedule(input({ existingBlocks, protectedBlocks, tasks: [task({ remainingMinutes: 60 })] }));
    expect(r.keptBlockIds).toContain('u1');
    expect(r.warnings.some((w) => w.includes('Football'))).toBe(true);
  });
});

describe('splitting', () => {
  it('splits long splittable tasks into chunks of at most 120 min', () => {
    const r = run(input({ tasks: [task({ remainingMinutes: 300 })] }));
    const chunks = blocksOf(r, 't1').map((b) => (b.end - b.start) / MIN);
    expect(chunks.reduce((a, b) => a + b, 0)).toBe(300);
    expect(Math.max(...chunks)).toBeLessThanOrEqual(120);
    expect(Math.min(...chunks)).toBeGreaterThanOrEqual(30);
  });

  it('never leaves a remainder smaller than the minimum chunk (130 → 100 + 30)', () => {
    const r = run(input({ tasks: [task({ remainingMinutes: 130 })] }));
    const chunks = blocksOf(r, 't1').map((b) => (b.end - b.start) / MIN).sort((a, b) => b - a);
    expect(chunks).toEqual([100, 30]);
  });

  it('honours a custom minimum chunk length', () => {
    const busy = [{ start: at(0, '08:50'), end: at(0, '12:00'), label: 'Class' }];
    const r = run(input({ busy, tasks: [task({ remainingMinutes: 120, minChunkMinutes: 60 })] }));
    // 08:00–08:40 is only 40 min free, below the 60-min minimum
    expect(blocksOf(r, 't1').every((b) => b.start >= at(0, '12:10'))).toBe(true);
  });

  it('places a non-splittable task only in one contiguous gap', () => {
    const busy = [
      { start: at(0, '09:00'), end: at(0, '10:00'), label: 'A' },
      { start: at(0, '11:00'), end: at(0, '12:00'), label: 'B' },
    ];
    const r = run(input({ busy, tasks: [task({ remainingMinutes: 90, splittable: false })] }));
    expect(r.blocks).toHaveLength(1);
    expect(hm(r.blocks[0]!.start)).toBe('12:10');
    expect(hm(r.blocks[0]!.end)).toBe('13:40');
  });
});

describe('ordering: earliest deadline first, then priority', () => {
  it('schedules the earlier deadline first even if it is lower priority', () => {
    const a = task({ id: 'a', priority: 1, deadline: at(3, '17:00') });
    const b = task({ id: 'b', priority: 4, deadline: at(1, '17:00'), createdAt: at(-1, '18:00') });
    const r = run(input({ tasks: [a, b] }));
    expect(blocksOf(r, 'b')[0]!.start).toBeLessThan(blocksOf(r, 'a')[0]!.start);
    expect(blocksOf(r, 'b')[0]!.reasons.some((x) => x.startsWith('Deadline'))).toBe(true);
  });

  it('uses priority when there are no deadlines', () => {
    const low = task({ id: 'low', priority: 4 });
    const high = task({ id: 'high', priority: 1, createdAt: at(-1, '18:00') });
    const r = run(input({ tasks: [low, high] }));
    expect(hm(blocksOf(r, 'high')[0]!.start)).toBe('08:00');
  });

  it('tasks with a deadline go before tasks without one', () => {
    const none = task({ id: 'none', priority: 1 });
    const dl = task({ id: 'dl', priority: 5, deadline: at(6, '17:00'), createdAt: at(-1, '18:00') });
    const r = run(input({ tasks: [none, dl] }));
    expect(hm(blocksOf(r, 'dl')[0]!.start)).toBe('08:00');
  });
});

describe('daily cap and overbooking', () => {
  it('caps deep work at 6h per day by default', () => {
    const r = run(input({ now: at(0, '06:30'), tasks: [task({ remainingMinutes: 600 })] }));
    expect(minutesOf(r, 't1')).toBe(600);
    const monday = blocksOf(r, 't1').filter((b) => dayKey(b.start) === '11/16');
    expect(monday.reduce((s, b) => s + (b.end - b.start) / MIN, 0)).toBe(360);
  });

  it('respects a custom daily cap', () => {
    const inp = input({ tasks: [task({ remainingMinutes: 300 })], settings: { dailyCapMinutes: 120 } });
    const r = run(inp);
    const monday = blocksOf(r, 't1').filter((b) => dayKey(b.start) === '11/16');
    expect(monday.reduce((s, b) => s + (b.end - b.start) / MIN, 0)).toBe(120);
  });

  it('reports work that does not fit before a deadline, with suggestions, and never places after it', () => {
    const b = task({ id: 'b', title: 'Reply to emails', remainingMinutes: 60, priority: 4, deadline: at(0, '10:00') });
    const a = task({ id: 'a', title: 'Fix login bug', remainingMinutes: 300, priority: 1, deadline: at(0, '12:00') });
    const r = run(input({ tasks: [a, b] }));
    expect(minutesOf(r, 'b')).toBe(60);
    const u = r.unscheduled.find((x) => x.taskId === 'a');
    expect(u).toBeDefined();
    expect(u!.cause).toBe('deadline');
    expect(u!.missingMinutes).toBe(300 - minutesOf(r, 'a'));
    expect(u!.missingMinutes).toBeGreaterThan(0);
    expect(u!.suggestions.some((s) => s.includes('deadline'))).toBe(true);
    expect(u!.suggestions.some((s) => s.includes('Reply to emails'))).toBe(true);
    expect(u!.suggestions.length).toBeLessThanOrEqual(3);
  });

  it('suggests allowing a split when a non-splittable task does not fit', () => {
    const busy = [{ start: at(0, '09:00'), end: at(0, '10:00'), label: 'A' }];
    const t = task({ remainingMinutes: 90, splittable: false, deadline: at(0, '11:00') });
    const r = run(input({ busy, tasks: [t] }));
    expect(r.blocks).toHaveLength(0);
    expect(r.unscheduled[0]!.suggestions.some((s) => s.toLowerCase().includes('split'))).toBe(true);
  });

  it('a deadline already in the past is reported, not scheduled', () => {
    const r = run(input({ tasks: [task({ deadline: at(0, '07:00') })] }));
    expect(r.blocks).toHaveLength(0);
    expect(r.unscheduled[0]).toMatchObject({ cause: 'deadline', missingMinutes: 60 });
  });
});

describe('soft preferences', () => {
  it('prefers the task’s time of day', () => {
    const r = run(input({ tasks: [task({ preferredTime: 'evening' })] }));
    const start = blocksOf(r, 't1')[0]!.start;
    expect(dayKey(start)).toBe('11/16');
    expect(localParts(start, TZ).hour).toBeGreaterThanOrEqual(17);
    expect(blocksOf(r, 't1')[0]!.reasons.some((x) => x.includes('evening'))).toBe(true);
  });

  it('pulls study tasks into study hours, others stay early', () => {
    const rules = [...sleepRules(), ...[0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '19:00', end: '23:00', kind: 'study' as const }))];
    const study = task({ id: 's', category: 'CA exam' });
    const other = task({ id: 'o', category: 'general', createdAt: at(-1, '18:00') });
    const r = run(input({ rules, tasks: [study, other] }));
    expect(hm(blocksOf(r, 's')[0]!.start)).toBe('19:00');
    expect(blocksOf(r, 's')[0]!.reasons).toContain('Inside your study hours');
    expect(hm(blocksOf(r, 'o')[0]!.start)).toBe('08:00');
  });

  it('pulls internship tasks into work hours', () => {
    const rules = [...sleepRules(), ...weekdays.map((weekday) => ({ weekday, start: '09:00', end: '17:00', kind: 'work' as const }))];
    const r = run(input({ rules, tasks: [task({ category: 'Internship' })] }));
    expect(hm(r.blocks[0]!.start)).toBe('09:00');
    expect(r.blocks[0]!.reasons).toContain('During your work hours');
  });

  it('work hours are NOT blocked: other tasks can use them (any task, any awake time)', () => {
    const rules = [...sleepRules(), ...weekdays.map((weekday) => ({ weekday, start: '09:00', end: '17:00', kind: 'work' as const }))];
    const busy = [
      { start: at(0, '06:30'), end: at(0, '09:00'), label: 'Commute' },
      { start: at(0, '17:00'), end: at(0, '23:30'), label: 'Evening plans' },
    ];
    const r = run(input({ now: at(0, '06:30'), rules, busy, tasks: [task({ category: 'general' })] }));
    expect(dayKey(r.blocks[0]!.start)).toBe('11/16');
    expect(hm(r.blocks[0]!.start)).toBe('09:10');
  });

  it('prefers deep-work hours for high-priority tasks', () => {
    const rules = [...sleepRules(), { weekday: 1, start: '14:00', end: '16:00', kind: 'deep_work' as const }];
    const r = run(input({ rules, tasks: [task({ id: 'hi', priority: 1 })] }));
    expect(hm(r.blocks[0]!.start)).toBe('14:00');
    const r2 = run(input({ rules, tasks: [task({ id: 'lo', priority: 4 })] }));
    expect(hm(r2.blocks[0]!.start)).toBe('08:00');
  });

  it('prefers hours with a high learned completion rate', () => {
    const stats = [{ category: 'general', weekday: 1, hour: 10, plannedCount: 6, doneCount: 6, completionRate: 1 }];
    const r = run(input({ stats, tasks: [task()] }));
    expect(hm(r.blocks[0]!.start)).toBe('10:00');
    expect(r.blocks[0]!.reasons.some((x) => x.includes('100%'))).toBe(true);
  });

  it('avoids hours with a poor learned completion rate', () => {
    const stats = [{ category: 'general', weekday: 1, hour: 8, plannedCount: 5, doneCount: 0, completionRate: 0 }];
    const r = run(input({ stats, tasks: [task()] }));
    expect(localParts(r.blocks[0]!.start, TZ).hour).not.toBe(8);
  });

  it('ignores stats with too few samples', () => {
    const stats = [{ category: 'general', weekday: 1, hour: 10, plannedCount: 1, doneCount: 1, completionRate: 1 }];
    const r = run(input({ stats, tasks: [task()] }));
    expect(hm(r.blocks[0]!.start)).toBe('08:00');
  });
});

describe('hour preferences from weekly insights', () => {
  const pref = (over: Partial<HourPreference> = {}): HourPreference => ({
    category: null,
    weekdays: null,
    fromHour: 8,
    toHour: 12,
    effect: 'avoid',
    label: 'No work before noon',
    ...over,
  });

  it('matches category (case-insensitive), weekday and hour range', () => {
    expect(hourPreferenceMatches(pref({ category: 'Study' }), ' study ', 1, 9)).toBe(true);
    expect(hourPreferenceMatches(pref({ category: 'Study' }), 'Work', 1, 9)).toBe(false);
    expect(hourPreferenceMatches(pref({ weekdays: [2] }), 'x', 1, 9)).toBe(false);
    expect(hourPreferenceMatches(pref({ weekdays: [1] }), 'x', 1, 9)).toBe(true);
    expect(hourPreferenceMatches(pref(), 'x', 1, 12)).toBe(false);
  });

  it('wrapped windows belong to the day they start on', () => {
    const late = pref({ fromHour: 22, toHour: 2, weekdays: [5] });
    expect(hourPreferenceMatches(late, 'x', 5, 23)).toBe(true);
    expect(hourPreferenceMatches(late, 'x', 6, 1)).toBe(true); // Sat 01:00 is Friday night
    expect(hourPreferenceMatches(late, 'x', 6, 23)).toBe(false);
    expect(hourPreferenceMatches(late, 'x', 5, 1)).toBe(false); // Fri 01:00 is Thursday night
  });

  it('avoid: moves work out of the avoided hours', () => {
    const r = run(input({ hourPreferences: [pref()], tasks: [task()] }));
    expect(hm(r.blocks[0]!.start)).toBe('12:00');
    expect(dayKey(r.blocks[0]!.start)).toBe('11/16');
  });

  it('avoid: only for the named category', () => {
    const r = run(input({ hourPreferences: [pref({ category: 'Study' })], tasks: [task({ category: 'general' })] }));
    expect(hm(r.blocks[0]!.start)).toBe('08:00');
  });

  it('avoid is soft: still used when nothing else fits before the deadline, and says so', () => {
    const busy = [{ start: at(0, '12:00'), end: at(0, '23:30'), label: 'Conference' }];
    const t = task({ deadline: at(0, '23:00') });
    const r = run(input({ busy, hourPreferences: [pref()], tasks: [t] }));
    expect(hm(r.blocks[0]!.start)).toBe('08:00');
    expect(r.blocks[0]!.reasons.some((x) => x.includes('breaks “No work before noon”'))).toBe(true);
    expect(r.unscheduled).toHaveLength(0);
  });

  it('prefer: pulls work into the preferred hours with a reason', () => {
    const r = run(input({ hourPreferences: [pref({ effect: 'prefer', fromHour: 15, toHour: 17, label: 'Study in the afternoon' })], tasks: [task()] }));
    expect(hm(r.blocks[0]!.start)).toBe('15:00');
    expect(r.blocks[0]!.reasons).toContain('You chose: Study in the afternoon');
  });
});

describe('existing blocks and re-planning', () => {
  it('keeps done/user blocks, replaces future AI-planned blocks, counts committed time', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'done', taskId: 't1', start: at(0, '06:40'), end: at(0, '07:30'), status: 'done', createdBy: 'ai' },
      { id: 'ai-future', taskId: 't1', start: at(0, '15:00'), end: at(0, '16:00'), status: 'planned', createdBy: 'ai' },
      { id: 'user-future', taskId: 't1', start: at(0, '10:00'), end: at(0, '11:00'), status: 'planned', createdBy: 'user' },
    ];
    const r = run(input({ existingBlocks, tasks: [task({ remainingMinutes: 120 })] }));
    expect(r.keptBlockIds.sort()).toEqual(['done', 'user-future']);
    expect(r.removedBlockIds).toEqual(['ai-future']);
    expect(minutesOf(r, 't1')).toBe(60); // 120 − 60 committed in the user block
  });

  it('only re-places the requested tasks', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'b2', taskId: 't2', start: at(0, '08:00'), end: at(0, '09:00'), status: 'planned', createdBy: 'ai' },
    ];
    const tasks = [task({ id: 't1' }), task({ id: 't2', remainingMinutes: 60 })];
    const r = run(input({ existingBlocks, tasks, taskIds: ['t1'] }));
    expect(r.keptBlockIds).toContain('b2');
    expect(blocksOf(r, 't2')).toHaveLength(0);
    expect(hm(blocksOf(r, 't1')[0]!.start)).toBe('09:10');
  });

  it('moves AI blocks out of new free time even for tasks not being re-planned', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'b2', taskId: 't2', start: at(0, '19:00'), end: at(0, '20:00'), status: 'planned', createdBy: 'ai' },
    ];
    const protectedBlocks = [
      { id: 'p1', start: at(0, '18:30'), end: at(0, '21:00'), rrule: null, type: 'free_time' as const, label: 'Football' },
    ];
    const tasks = [task({ id: 't2', remainingMinutes: 60 })];
    const r = run(input({ now: at(0, '18:00'), existingBlocks, protectedBlocks, tasks, taskIds: [] }));
    expect(r.removedBlockIds).toEqual(['b2']);
    expect(blocksOf(r, 't2')).toHaveLength(1);
    expect(hm(blocksOf(r, 't2')[0]!.start)).toBe('21:00');
  });

  it('moves AI blocks that now clash with a new calendar event, even for tasks not being re-planned', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'b1', taskId: 't1', start: at(0, '10:00'), end: at(0, '11:00'), status: 'planned', createdBy: 'ai' },
      { id: 'u1', taskId: 't1', start: at(0, '15:00'), end: at(0, '16:00'), status: 'planned', createdBy: 'user' },
    ];
    const busy = [
      { start: at(0, '10:30'), end: at(0, '11:30'), label: 'Project meeting' },
      { start: at(0, '15:30'), end: at(0, '16:30'), label: 'Dentist' },
    ];
    const r = run(input({ existingBlocks, busy, tasks: [task({ remainingMinutes: 120 })], taskIds: [] }));
    expect(r.removedBlockIds).toEqual(['b1']);
    expect(blocksOf(r, 't1')).toHaveLength(1);
    expect(r.warnings.some((w) => w.includes('Dentist'))).toBe(true); // user blocks are only warned about
  });

  it('moves an AI block that a user block was dropped onto, even for tasks not being re-planned', () => {
    // The user moved t1's block to 10:00, right on top of t2's AI block.
    const existingBlocks: ExistingBlock[] = [
      { id: 'ai2', taskId: 't2', start: at(0, '10:00'), end: at(0, '11:00'), status: 'planned', createdBy: 'ai' },
      { id: 'u1', taskId: 't1', start: at(0, '10:30'), end: at(0, '11:30'), status: 'planned', createdBy: 'user' },
    ];
    const tasks = [task({ id: 't1', remainingMinutes: 60 }), task({ id: 't2', remainingMinutes: 60 })];
    const r = run(input({ existingBlocks, tasks, taskIds: [] }));
    expect(r.keptBlockIds).toEqual(['u1']);
    expect(r.removedBlockIds).toEqual(['ai2']);
    const [moved] = blocksOf(r, 't2');
    expect(moved).toBeDefined();
    expect(moved!.end <= at(0, '10:30') || moved!.start >= at(0, '11:30')).toBe(true);
  });

  it('cleans up AI blocks that overlap each other (e.g. from two re-plans racing)', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'a', taskId: 't1', start: at(0, '10:00'), end: at(0, '11:00'), status: 'planned', createdBy: 'ai' },
      { id: 'b', taskId: 't2', start: at(0, '10:00'), end: at(0, '11:00'), status: 'planned', createdBy: 'ai' },
    ];
    const tasks = [task({ id: 't1', remainingMinutes: 60 }), task({ id: 't2', remainingMinutes: 60 })];
    const r = run(input({ existingBlocks, tasks, taskIds: [] }));
    expect(r.keptBlockIds).toEqual(['a']);
    expect(r.removedBlockIds).toEqual(['b']);
    expect(blocksOf(r, 't2')).toHaveLength(1);
  });

  it('keeps an in-progress block and plans around it', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'now', taskId: 't1', start: at(0, '08:00'), end: at(0, '09:00'), status: 'active', createdBy: 'ai' },
    ];
    const tasks = [task({ id: 't1', remainingMinutes: 60 }), task({ id: 't2', createdAt: at(-1, '18:00') })];
    const r = run(input({ now: at(0, '08:30'), existingBlocks, tasks }));
    expect(r.keptBlockIds).toContain('now');
    expect(blocksOf(r, 't1')).toHaveLength(0); // its 60 min are covered by the active block
    expect(hm(blocksOf(r, 't2')[0]!.start)).toBe('09:10');
  });

  it('ignores blocks with status "moved"', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'old', taskId: 't1', start: at(0, '08:00'), end: at(0, '09:00'), status: 'moved', createdBy: 'ai' },
    ];
    const r = run(input({ existingBlocks, tasks: [task()] }));
    expect(hm(r.blocks[0]!.start)).toBe('08:00');
  });

  it('does not start a task before its notBefore time (e.g. after a skipped block)', () => {
    const r = run(input({ tasks: [task({ notBefore: at(0, '10:02') })] }));
    expect(hm(r.blocks[0]!.start)).toBe('10:05');
  });

  it('shows the re-plan note as the first reason', () => {
    const r = run(input({ tasks: [task({ replanNote: 'Moved: you skipped 4:00 PM' })] }));
    expect(r.blocks[0]!.reasons[0]).toBe('Moved: you skipped 4:00 PM');
  });

  it('past unresolved blocks do not count as committed work', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'missed', taskId: 't1', start: at(0, '06:30'), end: at(0, '07:30'), status: 'no_response', createdBy: 'ai' },
    ];
    const r = run(input({ existingBlocks, tasks: [task({ remainingMinutes: 60 })] }));
    expect(minutesOf(r, 't1')).toBe(60);
  });
});

describe('determinism', () => {
  it('gives identical output for identical input, regardless of task order', () => {
    const tasks = [
      task({ id: 'a', remainingMinutes: 200, deadline: at(2, '17:00') }),
      task({ id: 'b', remainingMinutes: 90, priority: 2 }),
      task({ id: 'c', remainingMinutes: 45, preferredTime: 'evening' }),
      task({ id: 'd', remainingMinutes: 120, splittable: false, category: 'study' }),
    ];
    const r1 = schedule(input({ tasks }));
    const r2 = schedule(input({ tasks: [...tasks].reverse() }));
    expect(r2).toEqual(r1);
    assertValid(input({ tasks }), r1);
  });

  it('every placed block has 2–4 reasons', () => {
    const tasks = Array.from({ length: 6 }, (_, i) => task({ id: `t${i}`, remainingMinutes: 75 + i * 20, priority: (i % 5) + 1 }));
    const r = run(input({ tasks }));
    expect(r.blocks.length).toBeGreaterThan(0);
  });
});

describe('timezones and DST', () => {
  const NY = 'America/New_York';

  it('Colombo +05:30: local times are exact', () => {
    const r = run(input({ tasks: [task()] }));
    expect(new Date(r.blocks[0]!.start).toISOString()).toBe('2026-11-16T02:30:00.000Z');
  });

  it('New York spring-forward day (23h): sleep rules and placement use local time', () => {
    const SUN = { year: 2026, month: 3, day: 8 };
    const now = zonedToUtc(SUN, 0, NY);
    const inp = input({
      now,
      timezone: NY,
      rules: sleepRules('07:00', '23:00'),
      tasks: [task({ remainingMinutes: 120 })],
    });
    const r = run(inp);
    expect(localParts(r.blocks[0]!.start, NY)).toMatchObject({ day: 8, hour: 7, minute: 0 });
    expect(new Date(r.blocks[0]!.start).toISOString()).toBe('2026-03-08T11:00:00.000Z'); // EDT
  });

  it('New York fall-back day (25h)', () => {
    const SUN = { year: 2026, month: 11, day: 1 };
    const now = zonedToUtc(SUN, 0, NY);
    const r = run(input({ now, timezone: NY, rules: sleepRules('07:00', '23:00'), tasks: [task()] }));
    expect(new Date(r.blocks[0]!.start).toISOString()).toBe('2026-11-01T12:00:00.000Z'); // EST
  });

  it('a 6h daily cap still holds on a 23h DST day', () => {
    const SUN = { year: 2026, month: 3, day: 8 };
    const now = zonedToUtc(SUN, 7 * 60, NY);
    const inp = input({ now, timezone: NY, rules: sleepRules('07:00', '23:00'), tasks: [task({ remainingMinutes: 600 })] });
    const r = run(inp);
    const sunday = r.blocks.filter((b) => localParts(b.start, NY).day === 8);
    expect(sunday.reduce((s, b) => s + (b.end - b.start) / MIN, 0)).toBe(360);
  });
});

describe('edge cases', () => {
  it('a morning preference does not match the small hours (before 05:00)', () => {
    const r = run(input({ now: at(0, '03:00'), rules: [], tasks: [task({ preferredTime: 'morning' })] }));
    expect(hm(r.blocks[0]!.start)).toBe('05:00');
  });

  it('suggests dropping lower-priority work that is already kept before the deadline', () => {
    const existingBlocks: ExistingBlock[] = [
      { id: 'u', taskId: 'low', start: at(0, '08:00'), end: at(0, '10:00'), status: 'planned', createdBy: 'user' },
    ];
    const low = task({ id: 'low', title: 'Tidy notes', priority: 5, remainingMinutes: 120 });
    const urgent = task({ id: 'urgent', title: 'Submit report', priority: 1, remainingMinutes: 180, deadline: at(0, '11:00') });
    const r = run(input({ existingBlocks, tasks: [low, urgent], taskIds: ['urgent'] }));
    const u = r.unscheduled.find((x) => x.taskId === 'urgent');
    expect(u?.suggestions.some((s) => s.includes('Tidy notes'))).toBe(true);
  });

  it('suggests raising the cap when the cap is what blocks the work', () => {
    const t = task({ remainingMinutes: 480, deadline: at(0, '23:00') });
    const r = run(input({ now: at(0, '06:30'), tasks: [t] }));
    expect(r.unscheduled[0]!.suggestions.some((s) => s.includes('daily focus cap'))).toBe(true);
  });
});
