import { describe, expect, it } from 'vitest';
import { recordCheckin } from '../checkins/answer';
import { MemoryRepo } from '../db/memory-repo';
import { addLocalDays, localParts, parseHHMM, zonedToUtc } from '../time';
import { describePlaced, offUntilOf, replan, toSchedulerTask } from './replan';
import { parseSettings } from './settings';

const TZ = 'Asia/Colombo';
const MON = { year: 2026, month: 11, day: 16 };
const at = (dayOffset: number, hhmm: string) => zonedToUtc(addLocalDays(MON, dayOffset), parseHHMM(hhmm), TZ);
const iso = (ms: number) => new Date(ms).toISOString();
const hm = (ms: number | string) => {
  const p = localParts(typeof ms === 'string' ? Date.parse(ms) : ms, TZ);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

async function setup(now = at(0, '08:00')) {
  const repo = new MemoryRepo(() => now);
  await repo.replaceRules(
    ['off'],
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '23:30', end_time: '06:30', kind: 'off' as const })),
  );
  const task = await repo.insertTask({
    title: 'AWS course',
    category: 'learning',
    est_minutes: 120,
    remaining_minutes: 120,
    deadline_at: null,
    priority: 3,
    preferred_time: null,
    splittable: true,
    min_chunk_minutes: 30,
  });
  return { repo, task, now };
}

describe('settings', () => {
  it('fills defaults and keeps valid fields from partially invalid settings', () => {
    expect(parseSettings(undefined).checkinIntervalMinutes).toBe(30);
    const s = parseSettings({ checkinIntervalMinutes: 15, bufferMinutes: 'x', dailyCapMinutes: 240 });
    expect(s).toMatchObject({ checkinIntervalMinutes: 15, bufferMinutes: 10, dailyCapMinutes: 240 });
  });
});

describe('replan', () => {
  it('writes scheduler blocks with reasons and returns a summary', async () => {
    const { repo, now } = await setup();
    const r = await replan(repo, now);
    expect(r.placed).toHaveLength(1);
    expect(hm(r.placed[0]!.start)).toBe('08:00');
    expect(repo.blocks).toHaveLength(1);
    expect(repo.blocks[0]!.reasons.length).toBeGreaterThanOrEqual(2);
    expect(repo.blocks[0]!.created_by).toBe('ai');
    expect(describePlaced(r, TZ, now)).toEqual(['Today 8:00 AM · AWS course (2h)']);
  });

  it('replaces future AI blocks on the next run instead of duplicating them', async () => {
    const { repo, now } = await setup();
    await replan(repo, now);
    const r2 = await replan(repo, now);
    expect(r2.removedBlockIds).toHaveLength(1);
    expect(repo.blocks).toHaveLength(1);
  });

  it('moves work out of newly added free time', async () => {
    const { repo, now } = await setup();
    await replan(repo, now);
    await repo.insertProtected({ type: 'free_time', label: 'Football', start_at: iso(at(0, '07:30')), end_at: iso(at(0, '12:00')), rrule: null });
    const r = await replan(repo, now, { taskIds: [] });
    expect(hm(r.placed[0]!.start)).toBe('12:00');
  });

  it('respects off mode (open-ended and until a time)', async () => {
    const { repo, now } = await setup();
    await repo.updateProfile({ mode: 'off', off_until: iso(at(0, '13:00')) });
    expect(hm((await replan(repo, now)).placed[0]!.start)).toBe('13:00');

    const profile = await repo.getProfile();
    expect(offUntilOf({ ...profile, off_until: null }, now, now + 1000)).toBe(now + 1000);
    expect(offUntilOf({ ...profile, mode: 'on' }, now, now + 1000)).toBeNull();
    expect(offUntilOf({ ...profile, off_until: iso(now - 1) }, now, now + 1000)).toBeNull();
  });

  it('maps task rows to scheduler tasks', async () => {
    const { task } = await setup();
    expect(toSchedulerTask({ ...task, preferred_time: 'evening' }).preferredTime).toBe('evening');
    expect(toSchedulerTask({ ...task, preferred_time: 'whenever' }).preferredTime).toBeNull();
    expect(toSchedulerTask({ ...task, deadline_at: iso(at(1, '17:00')) }, 'note')).toMatchObject({
      deadline: at(1, '17:00'),
      replanNote: 'note',
    });
  });

  it('treats busy external events as busy', async () => {
    const { repo, now } = await setup();
    repo.events.push({
      id: crypto.randomUUID(),
      user_id: repo.profile.user_id,
      account_id: crypto.randomUUID(),
      provider_event_id: 'e1',
      title: null,
      start_at: iso(at(0, '08:00')),
      end_at: iso(at(0, '09:00')),
      is_all_day: false,
      is_busy: true,
      updated_at: iso(now),
    });
    const r = await replan(repo, now);
    expect(hm(r.placed[0]!.start)).toBe('09:10');
    expect(r.placed[0]!.reasons).toContain('10 min buffer after Busy');
  });
});

describe('no overlapping blocks', () => {
  const overlapping = (blocks: { start_at: string; end_at: string; status: string }[]) => {
    const live = blocks.filter((b) => b.status === 'planned').sort((a, b) => a.start_at.localeCompare(b.start_at));
    return live.some((b, i) => i > 0 && Date.parse(b.start_at) < Date.parse(live[i - 1]!.end_at));
  };
  const all = (repo: MemoryRepo, now: number) => repo.listBlocks({ from: iso(now - 86_400_000), to: iso(now + 15 * 86_400_000) });

  it('two re-plans started at the same time do not fill the same slot twice', async () => {
    const { repo, now } = await setup();
    await Promise.all([replan(repo, now), replan(repo, now), replan(repo, now, { taskIds: [] })]);
    const blocks = await all(repo, now);
    expect(overlapping(blocks)).toBe(false);
    expect(blocks.reduce((m, b) => m + (Date.parse(b.end_at) - Date.parse(b.start_at)) / 60_000, 0)).toBe(120);
  });

  it('moving a block onto another task’s block re-plans that block elsewhere', async () => {
    const { repo, task, now } = await setup();
    const { id: _id, user_id: _u, created_at: _c, status: _s, ...fields } = task;
    const other = await repo.insertTask({ ...fields, title: 'Report', est_minutes: 60, remaining_minutes: 60 });
    expect(other.id).not.toBe(task.id);
    await replan(repo, now);
    const blocks = await all(repo, now);
    const mine = blocks.find((b) => b.task_id === task.id)!;
    const theirs = blocks.find((b) => b.task_id === other.id)!;
    const { moveBlock } = await import('./actions');
    await moveBlock(repo, now, mine.id, Date.parse(theirs.start_at));
    expect(overlapping(await all(repo, now))).toBe(false);
  });
});

describe('recordCheckin', () => {
  async function planned() {
    const ctx = await setup();
    await replan(ctx.repo, ctx.now);
    return { ...ctx, block: ctx.repo.blocks[0]! };
  }

  it('on_it → block active, no re-plan', async () => {
    const { repo, block, now } = await planned();
    const r = await recordCheckin(repo, now + 30 * 60_000, { blockId: block.id, status: 'on_it' });
    expect(r.block.status).toBe('active');
    expect(r.replanned).toBeNull();
    expect(repo.checkins).toHaveLength(1);
  });

  it('done → block done, minutes deducted, task done at zero', async () => {
    const { repo, block, now, task } = await planned();
    const r = await recordCheckin(repo, now + 120 * 60_000, { blockId: block.id, status: 'done' });
    expect(r.block.status).toBe('done');
    expect(r.task).toMatchObject({ id: task.id, remaining_minutes: 0, status: 'done' });
    expect(r.checkin.actual_minutes).toBe(120);
  });

  it('partial → minutes deducted and the rest re-planned', async () => {
    const { repo, block, now } = await planned();
    const later = now + 120 * 60_000;
    const r = await recordCheckin(repo, later, { blockId: block.id, status: 'partial', actualMinutes: 50 });
    expect(r.task?.remaining_minutes).toBe(70);
    expect(r.replanned?.placed.reduce((s, p) => s + (p.end - p.start) / 60_000, 0)).toBe(70);
    expect(r.replanned?.placed[0]!.reasons[0]).toBe('Moved: partly done at 8:00 AM');
  });

  it('not doing → block skipped, work moved (never dropped), and told where', async () => {
    const { repo, block, now } = await planned();
    const r = await recordCheckin(repo, now + 10 * 60_000, { blockId: block.id, status: 'not_doing', note: 'tired' });
    expect(r.block.status).toBe('skipped');
    expect(r.task?.remaining_minutes).toBe(120);
    expect(r.replanned!.placed.length).toBeGreaterThan(0);
    expect(r.replanned!.placed[0]!.start).toBeGreaterThan(now + 10 * 60_000);
    expect(r.replanned!.placed[0]!.reasons[0]).toBe('Moved: you skipped 8:00 AM');
    expect(r.checkin.note).toBe('tired');
  });

  it('answers the open (asked) slot instead of creating a new one', async () => {
    const { repo, block, now } = await planned();
    const slot = iso(now + 30 * 60_000);
    await repo.upsertCheckin({
      block_id: block.id,
      slot_at: slot,
      asked_at: slot,
      answered_at: null,
      status: null,
      note: null,
      actual_minutes: null,
      followup_at: null,
    });
    await recordCheckin(repo, now + 35 * 60_000, { blockId: block.id, status: 'on_it' });
    expect(repo.checkins).toHaveLength(1);
    expect(repo.checkins[0]).toMatchObject({ slot_at: slot, status: 'on_it', asked_at: slot });
  });

  it('no_response → block marked and work re-planned, check-in stays unanswered', async () => {
    const { repo, block, now } = await planned();
    const r = await recordCheckin(repo, now + 125 * 60_000, { blockId: block.id, status: 'no_response' });
    expect(r.block.status).toBe('no_response');
    expect(r.checkin.answered_at).toBeNull();
    expect(r.replanned?.placed[0]!.reasons[0]).toMatch(/no reply/);
  });

  it('rejects unknown blocks', async () => {
    const { repo, now } = await setup();
    await expect(recordCheckin(repo, now, { blockId: 'nope', status: 'done' })).rejects.toThrow(/no longer exists/);
  });
});

describe('hours form ↔ rules', () => {
  it('turns the form into off / work / deep-work rules', async () => {
    const { hoursToRules, DEFAULT_HOURS } = await import('./hours');
    const rules = hoursToRules(DEFAULT_HOURS);
    expect(rules.filter((r) => r.kind === 'off')).toHaveLength(7);
    expect(rules.find((r) => r.kind === 'off')).toMatchObject({ start_time: '23:30', end_time: '06:30' });
    expect(rules.filter((r) => r.kind === 'work').map((r) => r.weekday)).toEqual([1, 2, 3, 4, 5]);
    expect(rules.find((r) => r.kind === 'deep_work')).toMatchObject({ start_time: '06:30', end_time: '12:00' });

    const evening = hoursToRules({ ...DEFAULT_HOURS, deepWork: 'evening', workStart: null, workEnd: null });
    expect(evening.filter((r) => r.kind === 'work')).toHaveLength(0);
    expect(evening.find((r) => r.kind === 'deep_work')).toMatchObject({ start_time: '18:00', end_time: '23:30' });

    const lateSleeper = hoursToRules({ ...DEFAULT_HOURS, sleep: '01:00', wake: '09:00', deepWork: 'evening' });
    expect(lateSleeper.find((r) => r.kind === 'deep_work')).toMatchObject({ start_time: '18:00', end_time: '23:59' });

    expect(() => hoursToRules({ ...DEFAULT_HOURS, wake: '07:00', sleep: '07:00' })).toThrow(/differ/);
    expect(() => hoursToRules({ ...DEFAULT_HOURS, workStart: '17:00', workEnd: '09:00' })).toThrow(/end after/);
  });

  it('reads the form back from rules', async () => {
    const { hoursToRules, rulesToHours, DEFAULT_HOURS } = await import('./hours');
    const repo = new MemoryRepo();
    const saved = await repo.replaceRules(['off', 'work', 'deep_work'], hoursToRules(DEFAULT_HOURS));
    expect(rulesToHours(saved, 'morning')).toEqual(DEFAULT_HOURS);
    expect(rulesToHours([], null)).toMatchObject({ wake: '06:30', sleep: '23:30', workDays: [], workStart: null });
  });
});

describe('setMode', () => {
  it('turns off until the next wake-up and back on', async () => {
    const { setMode } = await import('./mode');
    const { repo } = await setup(at(0, '22:00'));
    const off = await setMode(repo, at(0, '22:00'), 'off');
    expect(off.until).toBe(at(1, '06:30'));
    expect(repo.profile).toMatchObject({ mode: 'off', off_until: iso(at(1, '06:30')) });
    const on = await setMode(repo, at(0, '22:05'), 'on');
    expect(on.until).toBeNull();
    expect(repo.profile.off_until).toBeNull();
  });
});
