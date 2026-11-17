import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '../db/memory-repo';
import { memoryKV } from '../local/kv';
import { replan } from '../planning/replan';
import { addLocalDays, parseHHMM, zonedToUtc } from '../time';
import { parseNotificationId, type NotificationContent, type Notifier } from './notify';
import { KV_KEYS, loadEngine, loadOutbox, markActivity, markAnswered } from './state';
import { flushOutbox, handleButton, handleClick, notifyReconnect, runTick, type BackgroundDeps } from './tick';

const TZ = 'Asia/Colombo';
const MON = { year: 2026, month: 11, day: 16 };
const at = (hhmm: string, dayOffset = 0) => zonedToUtc(addLocalDays(MON, dayOffset), parseHHMM(hhmm), TZ);

class FakeNotifier implements Notifier {
  shown: { id: string; content: NotificationContent }[] = [];
  cleared: string[] = [];
  async show(id: string, content: NotificationContent) {
    this.shown.push({ id, content });
  }
  async clear(id: string) {
    this.cleared.push(id);
  }
}

async function setup(opts: { taskMinutes?: number; planAt?: string } = {}) {
  let now = at(opts.planAt ?? '08:00');
  const repo = new MemoryRepo(() => now);
  await repo.replaceRules(
    ['off'],
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '23:30', end_time: '06:30', kind: 'off' as const })),
  );
  if (opts.taskMinutes) {
    await repo.insertTask({
      title: 'AWS course',
      category: 'learning',
      est_minutes: opts.taskMinutes,
      remaining_minutes: opts.taskMinutes,
      deadline_at: null,
      priority: 3,
      preferred_time: null,
      splittable: true,
      min_chunk_minutes: 30,
    });
    await replan(repo, now);
  }
  const kv = memoryKV();
  const notifier = new FakeNotifier();
  let broadcasts = 0;
  // Start-of-day already done today, last tick a minute ago.
  await kv.set(KV_KEYS.engine, { lastStartOfDay: '2026-11-16', lastTickAt: now - 60_000, slots: [] });
  const deps = (): BackgroundDeps => ({ repo, kv, notifier, now, broadcast: () => void broadcasts++ });
  const tick = async (hhmm: string, dayOffset = 0) => {
    // Keep ticks contiguous (no browser-closed gap) unless a test says otherwise.
    const e = await loadEngine(kv);
    now = at(hhmm, dayOffset);
    await kv.set(KV_KEYS.engine, { ...e, lastTickAt: now - 60_000 });
    return runTick(deps());
  };
  return { repo, kv, notifier, deps, tick, setNow: (ms: number) => (now = ms), broadcasts: () => broadcasts };
}

describe('runTick — check-ins', () => {
  it('asks once per slot with the designed copy, and records the ask', async () => {
    const { repo, notifier, tick } = await setup({ taskMinutes: 120 });
    await tick('08:30');
    expect(notifier.shown).toHaveLength(1);
    const n = notifier.shown[0]!;
    expect(parseNotificationId(n.id)).toMatchObject({ kind: 'checkin', final: false });
    expect(n.content).toMatchObject({
      title: 'Are you on “AWS course”?',
      message: 'Planned 8:00–10:00 AM · 90 min left',
      contextMessage: 'Check-in · 8:30 AM',
      buttons: ['On it / Done', 'Not doing it'],
    });
    expect(repo.checkins).toHaveLength(1);

    await tick('08:31');
    expect(notifier.shown).toHaveLength(1); // idempotent
  });

  it('"On it" stops the follow-up; the final check asks "Did you finish"', async () => {
    const { repo, notifier, tick, deps } = await setup({ taskMinutes: 120 });
    await tick('08:30');
    const id = notifier.shown[0]!.id;
    await handleButton(deps(), parseNotificationId(id), 0, id);
    expect(repo.blocks[0]!.status).toBe('active');
    expect(notifier.cleared).toContain(id);

    await tick('08:45');
    expect(notifier.shown).toHaveLength(1);
    await tick('10:00');
    expect(notifier.shown.at(-1)!.content.title).toBe('Did you finish “AWS course”?');
    const finalId = notifier.shown.at(-1)!.id;
    await handleButton(deps(), parseNotificationId(finalId), 0, finalId);
    expect(repo.blocks[0]!.status).toBe('done');
    expect(repo.tasks[0]!.status).toBe('done');
  });

  it('"Not doing it" skips, re-plans and tells the user where it moved', async () => {
    const { repo, notifier, tick, deps, broadcasts } = await setup({ taskMinutes: 120 });
    await tick('08:30');
    const id = notifier.shown[0]!.id;
    await handleButton(deps(), parseNotificationId(id), 1, id);
    const skipped = repo.blocks.find((b) => b.status === 'skipped');
    expect(skipped).toBeDefined();
    const moved = notifier.shown.at(-1)!.content;
    expect(moved.title).toBe('Plan updated');
    expect(moved.message).toMatch(/^Moved “AWS course” to Today 10:/);
    expect(repo.messages.at(-1)).toMatchObject({ role: 'assistant', content: moved.message });
    expect(broadcasts()).toBeGreaterThan(0);
  });

  it('no reply → one follow-up, then the block is marked missed and re-planned', async () => {
    const { repo, notifier, tick } = await setup({ taskMinutes: 60 });
    await tick('08:30');
    await tick('08:45');
    expect(notifier.shown.at(-1)!.content.title).toBe('Still on “AWS course”?');
    expect(repo.checkins.find((c) => c.followup_at)?.status).toBe('no_response');
    await tick('08:50');
    expect(notifier.shown.filter((n) => n.content.title.startsWith('Still'))).toHaveLength(1);

    await tick('09:00'); // final
    await tick('09:15'); // follow-up for final
    await tick('09:30'); // missed
    expect(repo.blocks.find((b) => b.status === 'no_response')).toBeDefined();
    expect(notifier.shown.at(-1)!.content.title).toBe('Plan updated');
  });

  it('no check-ins in off mode or during free time', async () => {
    const { repo, notifier, tick } = await setup({ taskMinutes: 120 });
    await repo.updateProfile({ mode: 'off', off_until: null });
    await tick('08:30');
    expect(notifier.shown).toHaveLength(0);

    await repo.updateProfile({ mode: 'on' });
    await repo.insertProtected({ type: 'free_time', label: 'Break', start_at: new Date(at('08:20')).toISOString(), end_at: new Date(at('09:20')).toISOString(), rrule: null });
    await tick('08:36'); // cache refreshed (> 5 min old)
    expect(notifier.shown).toHaveLength(0);
  });

  it('switches back on when off_until passes', async () => {
    const { repo, tick } = await setup({ taskMinutes: 60 });
    await repo.updateProfile({ mode: 'off', off_until: new Date(at('08:10')).toISOString() });
    await tick('08:20');
    expect(repo.profile.mode).toBe('on');
  });
});

describe('runTick — catch-up, offline prompt, start of day', () => {
  it('shows one catch-up after the browser was closed, not a burst', async () => {
    const { notifier, kv, deps, setNow } = await setup({ taskMinutes: 240 });
    const e = await loadEngine(kv);
    await kv.set(KV_KEYS.engine, { ...e, lastTickAt: at('08:01') });
    setNow(at('12:40'));
    await runTick(deps());
    const catchups = notifier.shown.filter((n) => parseNotificationId(n.id)?.kind === 'catchup');
    expect(catchups).toHaveLength(1);
    expect(catchups[0]!.content.title).toMatch(/^You missed \d+ check-ins$/);
    expect(notifier.shown.filter((n) => parseNotificationId(n.id)?.kind === 'checkin').length).toBeLessThanOrEqual(1);

    await runTick(deps());
    expect(notifier.shown.filter((n) => parseNotificationId(n.id)?.kind === 'catchup')).toHaveLength(1);
  });

  it('asks about going offline near bedtime; "Yes" turns off until wake and says good night', async () => {
    const { repo, notifier, tick, deps } = await setup();
    await tick('23:05');
    const n = notifier.shown.at(-1)!;
    expect(n.content.title).toBe('Are you going offline for the night?');
    expect(n.content.message).toBe("I'll pause check-ins until Tomorrow 6:30 AM.");
    await handleButton(deps(), parseNotificationId(n.id), 0, n.id);
    expect(repo.profile.mode).toBe('off');
    expect(repo.profile.off_until).toBe(new Date(at('06:30', 1)).toISOString());
    expect(notifier.shown.at(-1)!.content).toMatchObject({ title: 'Good night' });
    expect(notifier.shown.at(-1)!.content.message).toMatch(/^Today: 0\/0 blocks done/);
  });

  it('"Not yet" snoozes the offline prompt for an hour', async () => {
    const { notifier, tick, deps, kv } = await setup();
    await tick('21:00');
    await markActivity(kv, at('19:00'));
    await tick('21:01');
    const n = notifier.shown.at(-1)!;
    await handleButton(deps(), parseNotificationId(n.id), 1, n.id);
    const count = notifier.shown.length;
    await tick('21:30');
    expect(notifier.shown).toHaveLength(count);
  });

  it('runs the start-of-day re-plan once per day', async () => {
    const { repo, kv, tick } = await setup();
    await repo.insertTask({
      title: 'Morning task',
      category: 'general',
      est_minutes: 60,
      remaining_minutes: 60,
      deadline_at: null,
      priority: 3,
      preferred_time: null,
      splittable: true,
      min_chunk_minutes: 30,
    });
    const e = await loadEngine(kv);
    await kv.set(KV_KEYS.engine, { ...e, lastStartOfDay: '2026-11-15' });
    const actions = await tick('06:31');
    expect(actions.map((a) => a.type)).toContain('start_of_day');
    expect(repo.blocks).toHaveLength(1);
    expect((await loadEngine(kv)).lastStartOfDay).toBe('2026-11-16');
  });
});

describe('nightly learning and calendar reconnects', () => {
  it('runs learning once per local day after 3 AM (or at the next tick if Chrome was closed)', async () => {
    const { repo, kv, tick } = await setup({ taskMinutes: 60 });
    await tick('02:30');
    expect((await loadEngine(kv)).lastLearningDay).toBeNull();
    await tick('03:01');
    expect((await loadEngine(kv)).lastLearningDay).toBe('2026-11-16');
    const before = JSON.stringify(repo.profile.settings);
    await tick('03:02');
    expect(JSON.stringify(repo.profile.settings)).toBe(before);
  });

  it('shows one reconnect notification per broken account and forgets fixed ones', async () => {
    const { notifier, deps, kv } = await setup();
    const g = { provider: 'google' as const, email: 'me@gmail.com' };
    const ms = { provider: 'microsoft' as const, email: 'me@company.com' };
    await notifyReconnect(deps(), [g]);
    await notifyReconnect(deps(), [g]);
    expect(notifier.shown.map((n) => n.content.title)).toEqual(['Reconnect me@gmail.com']);
    expect(parseNotificationId(notifier.shown[0]!.id)).toEqual({ kind: 'reconnect', provider: 'google', email: 'me@gmail.com' });
    await notifyReconnect(deps(), [g, ms]);
    expect(notifier.shown).toHaveLength(2);
    expect(notifier.shown[1]!.content.message).toContain('Outlook');
    expect(parseNotificationId(notifier.shown[1]!.id)).toEqual({ kind: 'reconnect', provider: 'microsoft', email: 'me@company.com' });
    await notifyReconnect(deps(), []);
    expect((await loadEngine(kv)).reconnectShown).toEqual([]);
    await notifyReconnect(deps(), [g]);
    expect(notifier.shown).toHaveLength(3);
    // Phase 2 notification ids (rc|email) still parse.
    expect(parseNotificationId('rc|old@gmail.com')).toEqual({ kind: 'reconnect', provider: 'google', email: 'old@gmail.com' });
  });
});

describe('offline outbox and page helpers', () => {
  it('queues answers while offline and replays them later', async () => {
    const { repo, notifier, tick, deps } = await setup({ taskMinutes: 120 });
    await tick('08:30');
    const id = notifier.shown[0]!.id;
    const realGetBlock = repo.getBlock.bind(repo);
    repo.getBlock = async () => {
      throw new TypeError('Failed to fetch');
    };
    await handleButton(deps(), parseNotificationId(id), 0, id);
    expect(await loadOutbox((deps()).kv)).toHaveLength(1);
    expect(repo.blocks[0]!.status).toBe('planned');

    repo.getBlock = realGetBlock;
    expect(await flushOutbox(deps())).toBe(1);
    expect(await loadOutbox(deps().kv)).toHaveLength(0);
    expect(repo.blocks[0]!.status).toBe('active');
  });

  it('click stores the pending check-in for the side panel; markAnswered stops follow-ups', async () => {
    const { kv, notifier, tick, deps } = await setup({ taskMinutes: 120 });
    await tick('08:30');
    const id = notifier.shown[0]!.id;
    await handleClick(deps(), parseNotificationId(id), id);
    expect(await kv.get(KV_KEYS.pending)).toMatchObject({ final: false });

    await markAnswered(kv, parseNotificationId(id)!.kind === 'checkin' ? (parseNotificationId(id) as { blockId: string }).blockId : '', at('08:32'));
    await tick('08:45');
    expect(notifier.shown).toHaveLength(1);
  });

  it('ignores unknown notification ids', () => {
    expect(parseNotificationId('weird')).toBeNull();
    expect(parseNotificationId('off|2026-11-16')).toEqual({ kind: 'offline' });
    expect(parseNotificationId('info|1')).toEqual({ kind: 'info' });
  });
});
