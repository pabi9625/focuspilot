import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { getSupabase } from './client';
import type {
  BlockPatch,
  CalendarAccountPatch,
  NewCalendarAccount,
  NewExternalEvent,
  NewStat,
  NewBlock,
  NewCheckin,
  NewMemory,
  NewMessage,
  NewProtected,
  NewRule,
  NewTask,
  NewInsight,
  NewUsage,
  ProfilePatch,
  Range,
  Repo,
  TaskPatch,
} from './repo';
import {
  AvailabilityRuleRow,
  CalendarAccountRow,
  CheckinRow,
  ExternalEventRow,
  InsightRow,
  MessageRow,
  ProfileRow,
  ProtectedBlockRow,
  ScheduleBlockRow,
  StatsHourlyRow,
  TaskRow,
  UsageTotalRow,
  UserMemoryRow,
} from './schema';

type Result = { data: unknown; error: { message: string } | null };

function rows<T>(schema: z.ZodType<T>, what: string, r: Result): T[] {
  if (r.error) throw new Error(`Could not load ${what}: ${r.error.message}`);
  return z.array(schema).parse(r.data ?? []);
}

function one<T>(schema: z.ZodType<T>, what: string, r: Result): T {
  if (r.error) throw new Error(`Could not save ${what}: ${r.error.message}`);
  return schema.parse(r.data);
}

function check(what: string, r: { error: { message: string } | null }): void {
  if (r.error) throw new Error(`Could not update ${what}: ${r.error.message}`);
}

/** Repo backed by Supabase. RLS scopes every query to the signed-in user. */
export class SupabaseRepo implements Repo {
  constructor(private readonly db: SupabaseClient = getSupabase()) {}

  async getProfile() {
    return one(ProfileRow, 'profile', await this.db.from('profiles').select('*').single());
  }
  async updateProfile(patch: ProfilePatch) {
    const { data: auth } = await this.db.auth.getUser();
    if (!auth.user) throw new Error('Not signed in.');
    return one(ProfileRow, 'profile', await this.db.from('profiles').update(patch).eq('user_id', auth.user.id).select('*').single());
  }

  async listTasks(status?: TaskRow['status'][]) {
    let q = this.db.from('tasks').select('*').order('created_at');
    if (status) q = q.in('status', status);
    return rows(TaskRow, 'tasks', await q);
  }
  async getTask(id: string) {
    const r = await this.db.from('tasks').select('*').eq('id', id).maybeSingle();
    return r.data ? one(TaskRow, 'task', r) : null;
  }
  async insertTask(task: NewTask) {
    return one(TaskRow, 'task', await this.db.from('tasks').insert(task).select('*').single());
  }
  async updateTask(id: string, patch: TaskPatch) {
    return one(TaskRow, 'task', await this.db.from('tasks').update(patch).eq('id', id).select('*').single());
  }

  async listBlocks(range: Range) {
    return rows(
      ScheduleBlockRow,
      'blocks',
      await this.db.from('schedule_blocks').select('*').lt('start_at', range.to).gt('end_at', range.from).order('start_at'),
    );
  }
  async getBlock(id: string) {
    const r = await this.db.from('schedule_blocks').select('*').eq('id', id).maybeSingle();
    return r.data ? one(ScheduleBlockRow, 'block', r) : null;
  }
  async insertBlocks(blocks: NewBlock[]) {
    if (!blocks.length) return [];
    return rows(ScheduleBlockRow, 'blocks', await this.db.from('schedule_blocks').insert(blocks).select('*'));
  }
  async updateBlock(id: string, patch: BlockPatch) {
    return one(ScheduleBlockRow, 'block', await this.db.from('schedule_blocks').update(patch).eq('id', id).select('*').single());
  }
  async deleteBlocks(ids: string[]) {
    if (!ids.length) return;
    check('blocks', await this.db.from('schedule_blocks').delete().in('id', ids));
  }

  async listProtected(range: Range) {
    const oneOff = this.db
      .from('protected_blocks')
      .select('*')
      .is('rrule', null)
      .lt('start_at', range.to)
      .gt('end_at', range.from);
    const recurring = this.db.from('protected_blocks').select('*').not('rrule', 'is', null);
    const [a, b] = await Promise.all([oneOff, recurring]);
    return [...rows(ProtectedBlockRow, 'free time', a), ...rows(ProtectedBlockRow, 'free time', b)];
  }
  async insertProtected(row: NewProtected) {
    return one(ProtectedBlockRow, 'free time', await this.db.from('protected_blocks').insert(row).select('*').single());
  }
  async deleteProtected(id: string) {
    check('free time', await this.db.from('protected_blocks').delete().eq('id', id));
  }

  async listRules() {
    return rows(AvailabilityRuleRow, 'hours', await this.db.from('availability_rules').select('*').order('weekday'));
  }
  async replaceRules(kinds: AvailabilityRuleRow['kind'][], newRows: NewRule[]) {
    if (kinds.length) check('hours', await this.db.from('availability_rules').delete().in('kind', kinds));
    if (newRows.length) check('hours', await this.db.from('availability_rules').insert(newRows));
    return this.listRules();
  }

  async listExternalEvents(range: Range) {
    return rows(
      ExternalEventRow,
      'events',
      await this.db.from('external_events').select('*').lt('start_at', range.to).gt('end_at', range.from),
    );
  }

  async upsertExternalEvents(rows: NewExternalEvent[]) {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500).map((r) => ({ ...r, updated_at: new Date().toISOString() }));
      check('events', await this.db.from('external_events').upsert(chunk, { onConflict: 'account_id,provider_event_id' }));
    }
  }
  async deleteExternalEvents(ids: string[]) {
    for (let i = 0; i < ids.length; i += 100) {
      check('events', await this.db.from('external_events').delete().in('id', ids.slice(i, i + 100)));
    }
  }

  async clearEventTitles() {
    check('events', await this.db.from('external_events').update({ title: null }).not('title', 'is', null));
  }

  async listCalendarAccounts() {
    return rows(CalendarAccountRow, 'calendars', await this.db.from('calendar_accounts').select('*').order('email'));
  }
  async upsertCalendarAccount(row: NewCalendarAccount) {
    const { data: auth } = await this.db.auth.getUser();
    if (!auth.user) throw new Error('Not signed in.');
    return one(
      CalendarAccountRow,
      'calendar',
      await this.db
        .from('calendar_accounts')
        .upsert({ ...row, user_id: auth.user.id }, { onConflict: 'user_id,provider,email' })
        .select('*')
        .single(),
    );
  }
  async updateCalendarAccount(id: string, patch: CalendarAccountPatch) {
    return one(CalendarAccountRow, 'calendar', await this.db.from('calendar_accounts').update(patch).eq('id', id).select('*').single());
  }
  async deleteCalendarAccount(id: string) {
    check('calendar', await this.db.from('calendar_accounts').delete().eq('id', id));
  }

  async listCheckinsSince(iso: string) {
    return rows(CheckinRow, 'check-ins', await this.db.from('checkins').select('*').gte('slot_at', iso));
  }

  async listCheckins(blockIds: string[]) {
    if (!blockIds.length) return [];
    return rows(CheckinRow, 'check-ins', await this.db.from('checkins').select('*').in('block_id', blockIds));
  }
  async upsertCheckin(row: NewCheckin) {
    return one(
      CheckinRow,
      'check-in',
      await this.db.from('checkins').upsert(row, { onConflict: 'block_id,slot_at' }).select('*').single(),
    );
  }

  async listMemory() {
    return rows(UserMemoryRow, 'memory', await this.db.from('user_memory').select('*').order('created_at'));
  }
  async insertMemory(row: NewMemory) {
    return one(UserMemoryRow, 'memory', await this.db.from('user_memory').insert(row).select('*').single());
  }
  async deleteMemory(id: string) {
    const r = await this.db.from('user_memory').delete().eq('id', id).select('id');
    check('memory', r);
    return (r.data ?? []).length > 0;
  }

  async listStats() {
    return rows(StatsHourlyRow, 'stats', await this.db.from('stats_hourly').select('*'));
  }

  async replaceStats(newRows: NewStat[]) {
    const { data: auth } = await this.db.auth.getUser();
    if (!auth.user) throw new Error('Not signed in.');
    check('stats', await this.db.from('stats_hourly').delete().eq('user_id', auth.user.id));
    for (let i = 0; i < newRows.length; i += 500) {
      check('stats', await this.db.from('stats_hourly').insert(newRows.slice(i, i + 500)));
    }
  }

  async insertMessage(row: NewMessage) {
    return one(MessageRow, 'message', await this.db.from('messages').insert(row).select('*').single());
  }
  async listRecentMessages(limit: number) {
    const list = rows(
      MessageRow,
      'messages',
      await this.db.from('messages').select('*').order('created_at', { ascending: false }).limit(limit),
    );
    return list.reverse();
  }
  async deleteMessagesBefore(iso: string) {
    check('messages', await this.db.from('messages').delete().lt('created_at', iso));
  }

  async usageTotals(sinceIso: string | null) {
    return rows(UsageTotalRow, 'usage', await this.db.rpc('usage_totals', { since: sinceIso }));
  }
  async insertUsage(row: NewUsage) {
    check('usage', await this.db.from('llm_usage').insert(row));
  }

  async listInsights(limit: number) {
    return rows(
      InsightRow,
      'insights',
      await this.db.from('insights').select('*').order('period_start', { ascending: false }).limit(limit),
    );
  }
  async upsertInsight(row: NewInsight) {
    return one(
      InsightRow,
      'insight',
      await this.db.from('insights').upsert(row, { onConflict: 'user_id,period_start' }).select('*').single(),
    );
  }
  async updateInsight(id: string, patch: Pick<InsightRow, 'content'>) {
    return one(InsightRow, 'insight', await this.db.from('insights').update(patch).eq('id', id).select('*').single());
  }

  async deleteMyAccount() {
    const { error } = await this.db.rpc('delete_my_account');
    if (error) throw new Error(`Could not delete your data: ${error.message}`);
  }
}
