/**
 * SupabaseRepo against the local stack: the same planning / check-in paths the extension uses,
 * through real Postgres + RLS (Phase 1 migration columns, upsert on (block_id, slot_at)).
 */
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTools } from '../lib/agent/tools';
import { recordCheckin } from '../lib/checkins/answer';
import { SupabaseRepo } from '../lib/db/supabase-repo';
import { replan } from '../lib/planning/replan';
import { loadLocalSupabase, requireOrWarn, type LocalSupabase } from './supabase-env';

const env = loadLocalSupabase();
requireOrWarn(env, 'supabase-repo.test');

describe('SupabaseRepo (local Supabase)', { skip: !env }, () => {
  const c = env as LocalSupabase;
  const admin = createClient(c.url, c.serviceKey, { auth: { persistSession: false } });
  let client: SupabaseClient;
  let repo: SupabaseRepo;
  let userId: string;
  // Fixed "now": Monday 16 Nov 2026, 08:00 Colombo.
  const now = Date.parse('2026-11-16T02:30:00Z');

  beforeAll(async () => {
    const email = `repo-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
    client = createClient(c.url, c.anonKey, { auth: { persistSession: false } });
    await client.auth.signInWithPassword({ email, password });
    repo = new SupabaseRepo(client);
  });

  afterAll(async () => {
    if (userId) await admin.auth.admin.deleteUser(userId);
  });

  it('plans, checks in, re-plans and moves work out of free time', async () => {
    const profile = await repo.getProfile();
    expect(profile).toMatchObject({ timezone: 'Asia/Colombo', mode: 'on', off_until: null });

    await repo.replaceRules(
      ['off'],
      [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '23:30', end_time: '06:30', kind: 'off' as const })),
    );
    expect(await repo.listRules()).toHaveLength(7);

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

    const plan = await replan(repo, now);
    expect(plan.placed).toHaveLength(1);
    const blocks = await repo.listBlocks({ from: new Date(now).toISOString(), to: new Date(now + 86_400_000).toISOString() });
    expect(blocks[0]!.reasons.length).toBeGreaterThanOrEqual(2);

    // Check-in: asked slot, then answered "not doing" → skipped + re-planned after the block.
    const slot = new Date(now + 30 * 60_000).toISOString();
    await repo.upsertCheckin({
      block_id: blocks[0]!.id,
      slot_at: slot,
      asked_at: slot,
      answered_at: null,
      status: null,
      note: null,
      actual_minutes: null,
      followup_at: null,
    });
    const out = await recordCheckin(repo, now + 35 * 60_000, { blockId: blocks[0]!.id, status: 'not_doing' });
    expect(out.block.status).toBe('skipped');
    expect(out.replanned?.placed.length).toBeGreaterThan(0);
    const checkins = await repo.listCheckins([blocks[0]!.id]);
    expect(checkins).toHaveLength(1);
    expect(checkins[0]).toMatchObject({ status: 'not_doing' });

    // Free time via the agent tool moves the new block out.
    const tools = buildTools({ repo, now: () => now + 40 * 60_000 });
    const newStart = out.replanned!.placed[0]!.start;
    const res = (await tools.add_free_time!.execute!(
      {
        start: new Date(newStart + 5.5 * 3_600_000).toISOString().slice(0, 16),
        end: new Date(newStart + 5.5 * 3_600_000 + 4 * 3_600_000).toISOString().slice(0, 16),
        label: 'Football',
      },
      { toolCallId: 'x', messages: [] } as never,
    )) as { changes: unknown[] };
    expect(res.changes.length).toBeGreaterThan(0);

    // Usage + messages + memory round-trip.
    await repo.insertUsage({ provider: 'openrouter', model: 'm', prompt_tokens: 1, completion_tokens: 2 });
    await repo.insertMessage({ role: 'user', content: 'hi', tool_calls: null });
    expect((await repo.listRecentMessages(5)).map((m) => m.content)).toEqual(['hi']);
    const mem = await repo.insertMemory({ category: 'focus', fact: 'Mornings' });
    expect(await repo.deleteMemory(mem.id)).toBe(true);
    expect(await repo.deleteMemory(mem.id)).toBe(false);

    const updated = await repo.updateProfile({ mode: 'off', off_until: new Date(now + 3_600_000).toISOString() });
    expect(updated.mode).toBe('off');
    expect(await repo.getTask(task.id)).not.toBeNull();
  });

  it('Phase 2: calendar accounts, synced events, learned stats, privacy title wipe', async () => {
    const a = await repo.upsertCalendarAccount({ provider: 'google', email: 'me@gmail.com', is_primary: true });
    const again = await repo.upsertCalendarAccount({ provider: 'google', email: 'me@gmail.com', is_primary: true });
    expect(again.id).toBe(a.id); // upsert on (user, provider, email)
    const b = await repo.upsertCalendarAccount({ provider: 'google', email: 'uni@school.edu' });
    expect(b.is_primary).toBe(false);
    await expect(repo.updateCalendarAccount(b.id, { is_primary: true })).rejects.toThrow(); // one primary per user
    await repo.updateCalendarAccount(b.id, { last_synced_at: new Date(now).toISOString() });

    const ev = (id: string, title: string | null) => ({
      account_id: a.id,
      provider_event_id: `cal::${id}`,
      title,
      start_at: new Date(now + 3_600_000).toISOString(),
      end_at: new Date(now + 7_200_000).toISOString(),
      is_all_day: false,
      is_busy: true,
    });
    await repo.upsertExternalEvents([ev('1', 'Standup'), ev('2', 'Lecture')]);
    await repo.upsertExternalEvents([ev('1', 'Standup (moved)')]);
    const range = { from: new Date(now).toISOString(), to: new Date(now + 86_400_000).toISOString() };
    let events = await repo.listExternalEvents(range);
    expect(events.map((e) => e.title).sort()).toEqual(['Lecture', 'Standup (moved)']);
    await repo.clearEventTitles();
    events = await repo.listExternalEvents(range);
    expect(events.every((e) => e.title === null)).toBe(true);
    await repo.deleteExternalEvents([events[0]!.id]);
    expect(await repo.listExternalEvents(range)).toHaveLength(1);

    await repo.replaceStats([{ category: 'Study', weekday: 1, hour: 7, planned_count: 3, done_count: 2, completion_rate: 0.67 }]);
    await repo.replaceStats([{ category: 'Study', weekday: 1, hour: 9, planned_count: 4, done_count: 4, completion_rate: 1 }]);
    expect((await repo.listStats()).map((s) => s.hour)).toEqual([9]);

    expect((await repo.listCheckinsSince(new Date(now - 86_400_000).toISOString())).length).toBeGreaterThan(0);

    await repo.deleteCalendarAccount(a.id);
    expect(await repo.listExternalEvents(range)).toHaveLength(0); // cascade
    expect((await repo.listCalendarAccounts()).map((x) => x.email)).toEqual(['uni@school.edu']);
  });

  it('rejects an invalid check-in status (DB constraint)', async () => {
    const { error } = await client
      .from('checkins')
      .insert({ block_id: randomUUID(), slot_at: new Date().toISOString(), status: 'maybe' });
    expect(error).not.toBeNull();
  });
});
