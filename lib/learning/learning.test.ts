import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '../db/memory-repo';
import type { CheckinRow, ScheduleBlockRow, TaskRow } from '../db/schema';
import { replan } from '../planning/replan';
import { parseSettings } from '../planning/settings';
import { addLocalDays, localParts, parseHHMM, zonedToUtc } from '../time';
import { computeHourlyStats, estimateFactors, learnedSummary, paddedEstimate, skipReasons } from './learn';
import { readLearning, runLearning } from './run';

const TZ = 'Asia/Colombo';
const MON = { year: 2026, month: 11, day: 16 };
const at = (hhmm: string, d = 0) => zonedToUtc(addLocalDays(MON, d), parseHHMM(hhmm), TZ);
const iso = (ms: number) => new Date(ms).toISOString();

const task = (id: string, category: string, over: Partial<TaskRow> = {}): TaskRow => ({
  id,
  user_id: 'u',
  title: id,
  category,
  est_minutes: 60,
  remaining_minutes: 0,
  deadline_at: null,
  priority: 3,
  preferred_time: null,
  splittable: true,
  min_chunk_minutes: 30,
  status: 'done',
  created_at: iso(at('06:00', -30)),
  ...over,
});

let n = 0;
const block = (taskId: string, start: number, status: ScheduleBlockRow['status'], minutes = 60): ScheduleBlockRow => ({
  id: `b${++n}`,
  user_id: 'u',
  task_id: taskId,
  start_at: iso(start),
  end_at: iso(start + minutes * 60_000),
  status,
  google_event_id: null,
  created_by: 'ai',
  reasons: [],
});

const checkin = (blockId: string, slot: number, status: CheckinRow['status'], actual: number | null = null, note: string | null = null): CheckinRow => ({
  id: `c${++n}`,
  user_id: 'u',
  block_id: blockId,
  slot_at: iso(slot),
  asked_at: iso(slot),
  answered_at: iso(slot),
  status,
  note,
  actual_minutes: actual,
  followup_at: null,
});

describe('hourly stats (FR7.2)', () => {
  it('computes completion per category × weekday × hour from finished blocks only', () => {
    const tasks = [task('s', 'Study'), task('w', 'Work')];
    const blocks = [
      block('s', at('07:00', -7), 'done'), // Mon 7:00
      block('s', at('07:00', -14), 'partial'), // Mon 7:00
      block('s', at('07:00', -21), 'skipped'), // Mon 7:00
      block('s', at('22:00', -6), 'no_response'), // Tue 22:00
      block('w', at('09:00', -7), 'done'),
      block('w', at('09:00', 1), 'planned'), // future → ignored
      block('w', at('09:00', -100), 'done'), // outside window → ignored
      block('x', at('09:00', -7), 'done'), // unknown task → ignored
    ];
    const rows = computeHourlyStats(blocks, tasks, TZ, at('12:00'));
    expect(rows).toEqual([
      { category: 'Study', weekday: 1, hour: 7, planned_count: 3, done_count: 1, completion_rate: 0.5 },
      { category: 'Study', weekday: 2, hour: 22, planned_count: 1, done_count: 0, completion_rate: 0 },
      { category: 'Work', weekday: 1, hour: 9, planned_count: 1, done_count: 1, completion_rate: 1 },
    ]);
  });
});

describe('estimate accuracy and skip reasons', () => {
  it('learns actual ÷ estimate per category (median of ≥ 2 finished tasks)', () => {
    const t1 = task('t1', 'PaperPal', { est_minutes: 60 });
    const t2 = task('t2', 'paperpal', { est_minutes: 100 });
    const t3 = task('t3', 'Study', { est_minutes: 60 });
    const open = task('t4', 'PaperPal', { status: 'open' });
    const b1 = block('t1', at('09:00', -3), 'done');
    const b2 = block('t2', at('09:00', -2), 'done');
    const b2b = block('t2', at('11:00', -2), 'partial');
    const b3 = block('t3', at('09:00', -1), 'done');
    const b4 = block('t4', at('09:00', -1), 'done');
    const checkins = [
      checkin(b1.id, at('10:00', -3), 'done', 84),
      checkin(b2.id, at('10:00', -2), 'on_it', null),
      checkin(b2.id, at('10:00', -2) + 1, 'done', 60),
      checkin(b2b.id, at('12:00', -2), 'partial', 80),
      checkin(b3.id, at('10:00', -1), 'done', 50),
      checkin(b4.id, at('10:00', -1), 'done', 500),
    ];
    const f = estimateFactors([t1, t2, t3, open], [b1, b2, b2b, b3, b4], checkins);
    expect(f).toEqual({ paperpal: { factor: 1.4, samples: 2 } }); // 1.4 and 1.4; study has 1 sample only
  });

  it('pads estimates only upward and only with enough samples', () => {
    const learning = { estimateFactors: { paperpal: { factor: 1.4, samples: 3 }, study: { factor: 0.8, samples: 4 }, x: { factor: 2, samples: 1 } }, skipReasons: [], updatedAt: 1 };
    expect(paddedEstimate(60, 'PaperPal', learning)).toEqual({ minutes: 85, factor: 1.4 });
    expect(paddedEstimate(60, 'Study', learning)).toEqual({ minutes: 60, factor: null });
    expect(paddedEstimate(60, 'x', learning)).toEqual({ minutes: 60, factor: null });
    expect(paddedEstimate(60, 'PaperPal', null)).toEqual({ minutes: 60, factor: null });
  });

  it('collects the most common skip reasons from the last 30 days', () => {
    const now = at('12:00');
    const c = [
      checkin('b', at('10:00', -1), 'not_doing', null, 'Too tired'),
      checkin('b', at('10:00', -2), 'not_doing', null, 'too tired!'),
      checkin('b', at('10:00', -3), 'something_else', null, 'Meeting ran late'),
      checkin('b', at('10:00', -60), 'not_doing', null, 'old reason'),
      checkin('b', at('10:00', -1), 'done', null, 'not a skip'),
      checkin('b', at('10:00', -1), 'not_doing', null, null),
    ];
    expect(skipReasons(c, now)).toEqual([
      { reason: 'Too tired', count: 2 },
      { reason: 'Meeting ran late', count: 1 },
    ]);
  });

  it('summarises what was learned for the prompt, within budget', () => {
    const stats = [
      { user_id: 'u', category: 'Study', weekday: 1, hour: 7, planned_count: 5, done_count: 5, completion_rate: 0.9, updated_at: '' },
      { user_id: 'u', category: 'Study', weekday: 1, hour: 22, planned_count: 4, done_count: 1, completion_rate: 0.3, updated_at: '' },
      { user_id: 'u', category: 'Work', weekday: 2, hour: 9, planned_count: 1, done_count: 1, completion_rate: 1, updated_at: '' },
    ];
    const s = learnedSummary({ estimateFactors: { paperpal: { factor: 1.4, samples: 2 } }, skipReasons: [{ reason: 'Too tired', count: 2 }], updatedAt: 1 }, stats);
    expect(s).toContain('Study: best Mon 7:00 (90%)');
    expect(s).toContain('weak Mon 22:00 (30%)');
    expect(s).not.toContain('Work'); // too few samples
    expect(s).toContain('paperpal tasks take about 1.4× the estimate');
    expect(s).toContain('"Too tired" (2)');
    expect(learnedSummary(null, [])).toBe('- not enough check-ins yet');
    expect(learnedSummary(null, stats, 60).length).toBeLessThanOrEqual(60);
  });
});

describe('runLearning + scheduler uses learned weights (FR7.3)', () => {
  it('stores stats and factors, and the next plan prefers the better hour', async () => {
    const now = at('06:00');
    const repo = new MemoryRepo(() => now);
    await repo.replaceRules(['off'], [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '23:30', end_time: '06:30', kind: 'off' as const })));
    const t = await repo.insertTask({
      title: 'CA study',
      category: 'Study',
      est_minutes: 60,
      remaining_minutes: 60,
      deadline_at: null,
      priority: 3,
      preferred_time: null,
      splittable: true,
      min_chunk_minutes: 30,
    });
    // History: Mondays at 7:00 always skipped, Mondays at 10:00 always done.
    for (let w = 1; w <= 4; w++) {
      await repo.insertBlocks([
        { task_id: t.id, start_at: iso(at('07:00', -7 * w)), end_at: iso(at('08:00', -7 * w)), status: 'skipped', google_event_id: null, created_by: 'ai', reasons: [] },
        { task_id: t.id, start_at: iso(at('10:00', -7 * w)), end_at: iso(at('11:00', -7 * w)), status: 'done', google_event_id: null, created_by: 'ai', reasons: [] },
      ]);
    }
    await repo.updateProfile({ settings: { checkinIntervalMinutes: 15 } });
    const learning = await runLearning(repo, now);
    expect(repo.stats.find((s) => s.hour === 7)?.completion_rate).toBe(0);
    expect(repo.stats.find((s) => s.hour === 10)?.completion_rate).toBe(1);
    expect(learning.updatedAt).toBe(now);
    // Other settings are preserved and learning is readable.
    expect(parseSettings(repo.profile.settings).checkinIntervalMinutes).toBe(15);
    expect(readLearning(repo.profile.settings)).toEqual(learning);

    const plan = await replan(repo, now);
    expect(localParts(plan.placed[0]!.start, TZ)).toMatchObject({ hour: 10, minute: 0 });
    expect(plan.placed[0]!.reasons.some((r) => r.includes('100% done here before'))).toBe(true);
  });
});
