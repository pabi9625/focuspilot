/**
 * Phase 3 against the local stack: weekly insights (one per week, upsert) and "Delete all my data"
 * (delete_my_account removes the caller and every row they own — and nobody else's).
 */
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import { SupabaseRepo } from '../lib/db/supabase-repo';
import { loadLocalSupabase, requireOrWarn, type LocalSupabase } from './supabase-env';

const env = loadLocalSupabase();
requireOrWarn(env, 'phase3-db.test');

const TABLES = [
  'profiles', 'calendar_accounts', 'external_events', 'tasks', 'schedule_blocks', 'protected_blocks',
  'availability_rules', 'checkins', 'user_memory', 'stats_hourly', 'messages', 'insights', 'llm_usage',
];

describe('Phase 3 DB (local Supabase)', { skip: !env }, () => {
  const c = env as LocalSupabase;
  const admin = createClient(c.url, c.serviceKey, { auth: { persistSession: false } });
  const users: string[] = [];

  async function newUser(): Promise<{ id: string; client: SupabaseClient; repo: SupabaseRepo }> {
    const email = `p3-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    users.push(data.user.id);
    const client = createClient(c.url, c.anonKey, { auth: { persistSession: false } });
    await client.auth.signInWithPassword({ email, password });
    return { id: data.user.id, client, repo: new SupabaseRepo(client) };
  }

  /** Give a user one row in (almost) every table. */
  async function fill(repo: SupabaseRepo) {
    const task = await repo.insertTask({ title: 'T', category: 'Study', est_minutes: 60, remaining_minutes: 60, deadline_at: null, priority: 3, preferred_time: null, splittable: true, min_chunk_minutes: 30 });
    const now = Date.now();
    const [block] = await repo.insertBlocks([{ task_id: task.id, start_at: new Date(now).toISOString(), end_at: new Date(now + 3_600_000).toISOString(), status: 'done', google_event_id: null, created_by: 'ai', reasons: ['x'] }]);
    await repo.upsertCheckin({ block_id: block!.id, slot_at: new Date(now).toISOString(), asked_at: null, answered_at: null, status: 'done', note: null, actual_minutes: 60, followup_at: null });
    const acct = await repo.upsertCalendarAccount({ provider: 'microsoft', email: 'me@company.com' });
    await repo.upsertExternalEvents([{ account_id: acct.id, provider_event_id: 'c::1', title: null, start_at: new Date(now).toISOString(), end_at: new Date(now + 1).toISOString(), is_all_day: false, is_busy: true }]);
    await repo.insertProtected({ type: 'free_time', label: 'Gym', start_at: new Date(now).toISOString(), end_at: new Date(now + 1).toISOString(), rrule: null });
    await repo.replaceRules(['off'], [{ weekday: 1, start_time: '23:00', end_time: '06:00', kind: 'off' }]);
    await repo.insertMemory({ category: 'focus', fact: 'Mornings' });
    await repo.replaceStats([{ category: 'Study', weekday: 1, hour: 7, planned_count: 1, done_count: 1, completion_rate: 1 }]);
    await repo.insertMessage({ role: 'user', content: 'hi', tool_calls: null });
    await repo.upsertInsight({ period_start: '2026-11-16', period_end: '2026-11-22', content: '{"version":1}' });
    await repo.insertUsage({ provider: 'openrouter', model: 'm', prompt_tokens: 1, completion_tokens: 1 });
  }

  const count = async (table: string, userId: string) => {
    const { count: n, error } = await admin.from(table).select('*', { count: 'exact', head: true }).eq('user_id', userId);
    if (error) throw error;
    return n ?? 0;
  };

  afterAll(async () => {
    for (const id of users) await admin.auth.admin.deleteUser(id).catch(() => undefined);
  });

  it('insights: one row per week (upsert replaces), newest first, owner-only', async () => {
    const a = await newUser();
    const b = await newUser();
    await a.repo.upsertInsight({ period_start: '2026-11-09', period_end: '2026-11-15', content: 'old' });
    const first = await a.repo.upsertInsight({ period_start: '2026-11-16', period_end: '2026-11-22', content: 'v1' });
    const second = await a.repo.upsertInsight({ period_start: '2026-11-16', period_end: '2026-11-22', content: 'v2' });
    expect(second.id).toBe(first.id);
    expect((await a.repo.listInsights(5)).map((i) => [i.period_start, i.content])).toEqual([
      ['2026-11-16', 'v2'],
      ['2026-11-09', 'old'],
    ]);
    const updated = await a.repo.updateInsight(first.id, { content: 'applied' });
    expect(updated.content).toBe('applied');
    // Another user can use the same week, and can't see A's.
    await b.repo.upsertInsight({ period_start: '2026-11-16', period_end: '2026-11-22', content: 'b' });
    expect((await b.repo.listInsights(5)).map((i) => i.content)).toEqual(['b']);
  });

  it('delete_my_account removes the caller and every row they own — nobody else’s', async () => {
    const a = await newUser();
    const b = await newUser();
    await fill(a.repo);
    await fill(b.repo);
    for (const t of TABLES) expect(await count(t, a.id), t).toBeGreaterThan(0);

    await a.repo.deleteMyAccount();

    for (const t of TABLES) expect(await count(t, a.id), t).toBe(0);
    for (const t of TABLES) expect(await count(t, b.id), t).toBeGreaterThan(0);
    const { data } = await admin.auth.admin.getUserById(a.id);
    expect(data.user).toBeNull();
    const { data: still } = await admin.auth.admin.getUserById(b.id);
    expect(still.user?.id).toBe(b.id);
  });

  it('anonymous callers cannot run delete_my_account', async () => {
    const anon = createClient(c.url, c.anonKey, { auth: { persistSession: false } });
    const { error } = await anon.rpc('delete_my_account');
    expect(error).not.toBeNull();
  });
});
