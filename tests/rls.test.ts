/**
 * Phase 0 acceptance: Row Level Security isolates users.
 * Runs against the local Supabase stack (`npx supabase start`, Docker).
 * Skipped with a warning if the stack isn't running, unless RLS_REQUIRED=1 (`npm run test:rls`).
 */
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProfileRow, TaskRow } from '../lib/db/schema';
import { loadLocalSupabase, requireOrWarn, type LocalSupabase } from './supabase-env';

const creds = loadLocalSupabase();
requireOrWarn(creds, 'rls.test');

const ALL_TABLES = [
  'profiles',
  'calendar_accounts',
  'external_events',
  'tasks',
  'schedule_blocks',
  'protected_blocks',
  'availability_rules',
  'checkins',
  'user_memory',
  'stats_hourly',
  'messages',
  'insights',
  'llm_usage',
] as const;

const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

describe('RLS: user A and user B are isolated', { skip: !creds }, () => {
  const c = creds as LocalSupabase;
  const admin = createClient(c.url, c.serviceKey, noSession);
  const userIds: string[] = [];
  let a: SupabaseClient;
  let b: SupabaseClient;
  let aId: string;
  let bId: string;
  const ids: Record<string, string> = {};

  async function newUser(): Promise<{ client: SupabaseClient; id: string }> {
    const email = `rls-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    userIds.push(data.user.id);
    const client = createClient(c.url, c.anonKey, noSession);
    const { error: signInError } = await client.auth.signInWithPassword({ email, password });
    if (signInError) throw signInError;
    return { client, id: data.user.id };
  }

  async function insertOne(client: SupabaseClient, table: string, row: Record<string, unknown>): Promise<string> {
    const { data, error } = await client.from(table).insert(row).select('*').single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return (data as { id?: string }).id ?? '';
  }

  beforeAll(async () => {
    ({ client: a, id: aId } = await newUser());
    ({ client: b, id: bId } = await newUser());

    // User A writes one row into every table.
    const now = Date.now();
    const iso = (min: number) => new Date(now + min * 60_000).toISOString();
    ids.account = await insertOne(a, 'calendar_accounts', { provider: 'google', email: 'a@example.test', is_primary: true });
    ids.event = await insertOne(a, 'external_events', {
      account_id: ids.account,
      provider_event_id: 'evt-1',
      title: 'Standup',
      start_at: iso(0),
      end_at: iso(30),
    });
    ids.task = await insertOne(a, 'tasks', { title: 'AWS course', est_minutes: 300, remaining_minutes: 300 });
    ids.block = await insertOne(a, 'schedule_blocks', { task_id: ids.task, start_at: iso(60), end_at: iso(120) });
    ids.protected = await insertOne(a, 'protected_blocks', { type: 'free_time', label: 'Football', start_at: iso(200), end_at: iso(320) });
    ids.rule = await insertOne(a, 'availability_rules', { weekday: 1, start_time: '09:00', end_time: '17:00', kind: 'work' });
    ids.checkin = await insertOne(a, 'checkins', { block_id: ids.block, slot_at: iso(90), status: 'done' });
    ids.memory = await insertOne(a, 'user_memory', { category: 'focus', fact: 'I focus best in the morning' });
    await insertOne(a, 'stats_hourly', { category: 'learning', weekday: 1, hour: 9, planned_count: 2, done_count: 1, completion_rate: 0.5 });
    ids.message = await insertOne(a, 'messages', { role: 'user', content: 'hello' });
    ids.insight = await insertOne(a, 'insights', { period_start: '2026-11-09', period_end: '2026-11-15', content: 'Good week' });
    ids.usage = await insertOne(a, 'llm_usage', { provider: 'openrouter', model: 'test-model', prompt_tokens: 10, completion_tokens: 5 });
  });

  afterAll(async () => {
    for (const id of userIds) await admin.auth.admin.deleteUser(id); // cascades to all rows
  });

  it('creates a profile on sign-up with the default timezone, visible only to its owner', async () => {
    const { data, error } = await a.from('profiles').select('*');
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    const profile = ProfileRow.parse(data?.[0]);
    expect(profile.user_id).toBe(aId);
    expect(profile.timezone).toBe('Asia/Colombo');
    expect(profile.mode).toBe('on');
  });

  it('user A can read their own rows in every table', async () => {
    for (const table of ALL_TABLES) {
      const { data, error } = await a.from(table).select('user_id');
      expect(error, table).toBeNull();
      expect(data?.length, table).toBe(1);
      expect(data?.[0]?.user_id, table).toBe(aId);
    }
    const { data } = await a.from('tasks').select('*').eq('id', ids.task).single();
    expect(TaskRow.parse(data).title).toBe('AWS course');
  });

  it("user B can't read any of user A's rows, in any table", async () => {
    for (const table of ALL_TABLES) {
      const { data, error } = await b.from(table).select('user_id');
      expect(error, table).toBeNull();
      // B sees only B's own profile (created on sign-up), nothing else.
      expect(data?.every((r) => r.user_id === bId), table).toBe(true);
      expect(data?.some((r) => r.user_id === aId), table).toBe(false);
    }
  });

  it("usage_totals() sums only the caller's own llm_usage rows", async () => {
    const { data: mine, error } = await a.rpc('usage_totals', { since: null });
    expect(error).toBeNull();
    expect(mine).toEqual([{ provider: 'openrouter', model: 'test-model', prompt_tokens: 10, completion_tokens: 5, calls: 1 }]);
    const { data: theirs, error: bErr } = await b.rpc('usage_totals', { since: null });
    expect(bErr).toBeNull();
    expect(theirs).toEqual([]);
    const { data: future } = await a.rpc('usage_totals', { since: new Date(Date.now() + 86_400_000).toISOString() });
    expect(future).toEqual([]);
  });

  it("user B can't update user A's rows", async () => {
    const { data, error } = await b.from('tasks').update({ title: 'hijacked' }).eq('id', ids.task).select();
    expect(error).toBeNull();
    expect(data).toHaveLength(0);
    const { data: profiles } = await b.from('profiles').update({ mode: 'off' }).eq('user_id', aId).select();
    expect(profiles).toHaveLength(0);

    const { data: task } = await a.from('tasks').select('title').eq('id', ids.task).single();
    expect(task?.title).toBe('AWS course');
    const { data: aProfile } = await a.from('profiles').select('mode').single();
    expect(aProfile?.mode).toBe('on');
  });

  it("user B can't delete user A's rows", async () => {
    const { data } = await b.from('user_memory').delete().eq('id', ids.memory).select();
    expect(data).toHaveLength(0);
    const { data: still } = await a.from('user_memory').select('id').eq('id', ids.memory);
    expect(still).toHaveLength(1);
  });

  it("user B can't insert rows owned by user A", async () => {
    const { error } = await b.from('tasks').insert({ user_id: aId, title: 'x', est_minutes: 30, remaining_minutes: 30 });
    expect(error?.code).toBe('42501'); // RLS violation
  });

  it("user B can't move a row to user A by updating user_id", async () => {
    const { data: own } = await b
      .from('tasks')
      .insert({ title: 'B task', est_minutes: 30, remaining_minutes: 30 })
      .select('id')
      .single();
    const { error } = await b.from('tasks').update({ user_id: aId }).eq('id', own?.id);
    expect(error?.code).toBe('42501');
  });

  it("user B can't attach their rows to user A's parent rows", async () => {
    const now = Date.now();
    const { error: blockErr } = await b.from('schedule_blocks').insert({
      task_id: ids.task,
      start_at: new Date(now).toISOString(),
      end_at: new Date(now + 3_600_000).toISOString(),
    });
    expect(blockErr?.code).toBe('23503'); // composite FK (task_id, user_id)

    const { error: checkinErr } = await b.from('checkins').insert({ block_id: ids.block, slot_at: new Date(now).toISOString() });
    expect(checkinErr?.code).toBe('23503');
  });

  it('anonymous requests see no app data', async () => {
    const anon = createClient(c.url, c.anonKey, noSession);
    for (const table of ALL_TABLES) {
      const { data } = await anon.from(table).select('user_id');
      expect(data ?? [], table).toHaveLength(0);
    }
  });

  it('check-ins are idempotent per (block_id, slot_at)', async () => {
    const { data: existing } = await a.from('checkins').select('slot_at').eq('id', ids.checkin).single();
    const { error } = await a.from('checkins').insert({ block_id: ids.block, slot_at: existing?.slot_at });
    expect(error?.code).toBe('23505'); // unique violation
  });

  it('user A can change their own mode', async () => {
    const { data, error } = await a.from('profiles').update({ mode: 'off' }).eq('user_id', aId).select().single();
    expect(error).toBeNull();
    expect(ProfileRow.parse(data).mode).toBe('off');
  });
});
