import type {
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

/** ISO range; rows overlapping [from, to) are returned. */
export type Range = { from: string; to: string };

type Owned = 'id' | 'user_id';
export type NewTask = Omit<TaskRow, Owned | 'created_at' | 'status'> & { status?: TaskRow['status'] };
export type NewBlock = Omit<ScheduleBlockRow, Owned> & { id?: string };
export type NewProtected = Omit<ProtectedBlockRow, Owned>;
export type NewRule = Omit<AvailabilityRuleRow, Owned>;
export type NewCheckin = Omit<CheckinRow, Owned> & { id?: string };
export type NewMemory = Pick<UserMemoryRow, 'category' | 'fact'>;
export type NewMessage = Pick<MessageRow, 'role' | 'content' | 'tool_calls'> &
  Partial<Pick<MessageRow, 'prompt_tokens' | 'completion_tokens'>>;
export type NewCalendarAccount = Pick<CalendarAccountRow, 'provider' | 'email'> & Partial<Pick<CalendarAccountRow, 'is_primary' | 'focuspilot_calendar_id' | 'last_synced_at'>>;
export type CalendarAccountPatch = Partial<Pick<CalendarAccountRow, 'is_primary' | 'focuspilot_calendar_id' | 'last_synced_at'>>;
export type NewExternalEvent = Omit<ExternalEventRow, Owned | 'updated_at'>;
export type NewStat = Omit<StatsHourlyRow, 'user_id' | 'updated_at'>;
export type NewInsight = Pick<InsightRow, 'period_start' | 'period_end' | 'content'>;
export type NewUsage = { provider: string; model: string; prompt_tokens: number; completion_tokens: number };

export type ProfilePatch = Partial<Pick<ProfileRow, 'display_name' | 'timezone' | 'mode' | 'off_until' | 'settings'>>;
export type TaskPatch = Partial<Omit<TaskRow, Owned | 'created_at'>>;
export type BlockPatch = Partial<Omit<ScheduleBlockRow, Owned>>;

/**
 * All data access for planning, agent tools and check-ins. Every query is scoped to the signed-in
 * user by RLS (Supabase) — implementations never take a user id from the caller.
 */
export interface Repo {
  getProfile(): Promise<ProfileRow>;
  updateProfile(patch: ProfilePatch): Promise<ProfileRow>;

  listTasks(status?: TaskRow['status'][]): Promise<TaskRow[]>;
  getTask(id: string): Promise<TaskRow | null>;
  insertTask(task: NewTask): Promise<TaskRow>;
  updateTask(id: string, patch: TaskPatch): Promise<TaskRow>;

  listBlocks(range: Range): Promise<ScheduleBlockRow[]>;
  getBlock(id: string): Promise<ScheduleBlockRow | null>;
  insertBlocks(blocks: NewBlock[]): Promise<ScheduleBlockRow[]>;
  updateBlock(id: string, patch: BlockPatch): Promise<ScheduleBlockRow>;
  deleteBlocks(ids: string[]): Promise<void>;

  /** One-off blocks overlapping the range, plus every recurring block. */
  listProtected(range: Range): Promise<ProtectedBlockRow[]>;
  insertProtected(row: NewProtected): Promise<ProtectedBlockRow>;
  deleteProtected(id: string): Promise<void>;

  listRules(): Promise<AvailabilityRuleRow[]>;
  /** Replace all rules of the given kinds with `rows`. */
  replaceRules(kinds: AvailabilityRuleRow['kind'][], rows: NewRule[]): Promise<AvailabilityRuleRow[]>;

  listExternalEvents(range: Range): Promise<ExternalEventRow[]>;
  /** Insert or update by (account_id, provider_event_id). */
  upsertExternalEvents(rows: NewExternalEvent[]): Promise<void>;
  deleteExternalEvents(ids: string[]): Promise<void>;
  /** FR9.2: forget stored event titles when "Send event titles to AI" is turned off. */
  clearEventTitles(): Promise<void>;

  listCalendarAccounts(): Promise<CalendarAccountRow[]>;
  /** Insert or update by (provider, email). Never holds tokens. */
  upsertCalendarAccount(row: NewCalendarAccount): Promise<CalendarAccountRow>;
  updateCalendarAccount(id: string, patch: CalendarAccountPatch): Promise<CalendarAccountRow>;
  /** Also removes the account's synced events (FK cascade). */
  deleteCalendarAccount(id: string): Promise<void>;

  /** Check-ins with slot_at >= since (learning). */
  listCheckinsSince(iso: string): Promise<CheckinRow[]>;

  listCheckins(blockIds: string[]): Promise<CheckinRow[]>;
  /** Insert or update by (block_id, slot_at) — idempotent. */
  upsertCheckin(row: NewCheckin): Promise<CheckinRow>;

  listMemory(): Promise<UserMemoryRow[]>;
  insertMemory(row: NewMemory): Promise<UserMemoryRow>;
  deleteMemory(id: string): Promise<boolean>;

  listStats(): Promise<StatsHourlyRow[]>;
  /** Replace all learned hourly stats (nightly recompute, FR7.2). */
  replaceStats(rows: NewStat[]): Promise<void>;

  insertMessage(row: NewMessage): Promise<MessageRow>;
  listRecentMessages(limit: number): Promise<MessageRow[]>;
  deleteMessagesBefore(iso: string): Promise<void>;

  insertUsage(row: NewUsage): Promise<void>;
  /** Token totals per provider/model, all time (null) or since an ISO time. */
  usageTotals(sinceIso: string | null): Promise<UsageTotalRow[]>;

  /** Newest week first (FR8.4). */
  listInsights(limit: number): Promise<InsightRow[]>;
  /** Insert or replace by (user, period_start) — idempotent weekly job. */
  upsertInsight(row: NewInsight): Promise<InsightRow>;
  updateInsight(id: string, patch: Pick<InsightRow, 'content'>): Promise<InsightRow>;

  /** FR9.4: delete the signed-in user's account and every row they own (FK cascade). */
  deleteMyAccount(): Promise<void>;
}
