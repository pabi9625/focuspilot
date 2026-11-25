import { z } from 'zod';

// Zod schemas for every Supabase row (REQUIREMENTS.md §8). Parse every row read from the DB.

const uuid = z.uuid();
const ts = z.string(); // timestamptz, ISO string from PostgREST
const tsNullable = ts.nullable();


export const ProfileRow = z.object({
  user_id: uuid,
  display_name: z.string().nullable(),
  timezone: z.string(),
  mode: z.enum(['on', 'off']),
  off_until: tsNullable.default(null),
  settings: z.record(z.string(), z.unknown()),
  created_at: ts,
});
export type ProfileRow = z.infer<typeof ProfileRow>;

export const CalendarAccountRow = z.object({
  id: uuid,
  user_id: uuid,
  provider: z.enum(['google', 'microsoft']),
  email: z.string(),
  is_primary: z.boolean(),
  focuspilot_calendar_id: z.string().nullable(),
  last_synced_at: tsNullable,
});
export type CalendarAccountRow = z.infer<typeof CalendarAccountRow>;

export const ExternalEventRow = z.object({
  id: uuid,
  user_id: uuid,
  account_id: uuid,
  provider_event_id: z.string(),
  title: z.string().nullable(),
  start_at: ts,
  end_at: ts,
  is_all_day: z.boolean(),
  is_busy: z.boolean(),
  updated_at: ts,
});
export type ExternalEventRow = z.infer<typeof ExternalEventRow>;

export const TaskStatus = z.enum(['open', 'done', 'dropped']);
export const TaskRow = z.object({
  id: uuid,
  user_id: uuid,
  title: z.string(),
  category: z.string(),
  est_minutes: z.number().int().positive(),
  remaining_minutes: z.number().int().nonnegative(),
  deadline_at: tsNullable,
  priority: z.number().int().min(1).max(5),
  preferred_time: z.string().nullable(),
  splittable: z.boolean(),
  min_chunk_minutes: z.number().int().positive(),
  status: TaskStatus,
  created_at: ts,
});
export type TaskRow = z.infer<typeof TaskRow>;

export const BlockStatus = z.enum(['planned', 'active', 'done', 'partial', 'skipped', 'no_response', 'moved']);
export const ScheduleBlockRow = z.object({
  id: uuid,
  user_id: uuid,
  task_id: uuid,
  start_at: ts,
  end_at: ts,
  status: BlockStatus,
  google_event_id: z.string().nullable(),
  created_by: z.enum(['ai', 'user']),
  reasons: z.array(z.string()).default([]),
});
export type ScheduleBlockRow = z.infer<typeof ScheduleBlockRow>;

export const ProtectedBlockRow = z.object({
  id: uuid,
  user_id: uuid,
  type: z.enum(['free_time', 'off', 'other']),
  label: z.string().nullable(),
  start_at: ts,
  end_at: ts,
  rrule: z.string().nullable(),
});
export type ProtectedBlockRow = z.infer<typeof ProtectedBlockRow>;

export const AvailabilityRuleRow = z.object({
  id: uuid,
  user_id: uuid,
  weekday: z.number().int().min(0).max(6), // 0 = Sunday
  start_time: z.string(),
  end_time: z.string(),
  kind: z.enum(['work', 'study', 'deep_work', 'off']),
});
export type AvailabilityRuleRow = z.infer<typeof AvailabilityRuleRow>;

export const CheckinStatus = z.enum(['on_it', 'done', 'partial', 'not_doing', 'something_else', 'no_response']);
export type CheckinStatus = z.infer<typeof CheckinStatus>;

export const CheckinRow = z.object({
  id: uuid,
  user_id: uuid,
  block_id: uuid,
  slot_at: ts,
  asked_at: tsNullable,
  answered_at: tsNullable,
  status: CheckinStatus.nullable(),
  note: z.string().nullable(),
  actual_minutes: z.number().int().nonnegative().nullable(),
  followup_at: tsNullable.default(null),
});
export type CheckinRow = z.infer<typeof CheckinRow>;

export const UserMemoryRow = z.object({
  id: uuid,
  user_id: uuid,
  category: z.string(),
  fact: z.string(),
  created_at: ts,
  updated_at: ts,
});
export type UserMemoryRow = z.infer<typeof UserMemoryRow>;

export const StatsHourlyRow = z.object({
  user_id: uuid,
  category: z.string(),
  weekday: z.number().int().min(0).max(6),
  hour: z.number().int().min(0).max(23),
  planned_count: z.number().int().nonnegative(),
  done_count: z.number().int().nonnegative(),
  completion_rate: z.number().min(0).max(1),
  updated_at: ts,
});
export type StatsHourlyRow = z.infer<typeof StatsHourlyRow>;

export const MessageRow = z.object({
  id: uuid,
  user_id: uuid,
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  content: z.string(),
  tool_calls: z.unknown().nullable(),
  /** Tokens used by the AI turn that produced this assistant message (null for user messages). */
  prompt_tokens: z.number().int().nonnegative().nullable().optional(),
  completion_tokens: z.number().int().nonnegative().nullable().optional(),
  created_at: ts,
});
export type MessageRow = z.infer<typeof MessageRow>;

export const InsightRow = z.object({
  id: uuid,
  user_id: uuid,
  period_start: z.string(),
  period_end: z.string(),
  content: z.string(),
  created_at: ts,
});
export type InsightRow = z.infer<typeof InsightRow>;

export const LlmUsageRow = z.object({
  id: uuid,
  user_id: uuid,
  provider: z.string(),
  model: z.string(),
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  created_at: ts,
});
export type LlmUsageRow = z.infer<typeof LlmUsageRow>;

/** One row of the usage_totals() RPC. bigint may arrive as a string, so coerce. */
export const UsageTotalRow = z.object({
  provider: z.string(),
  model: z.string(),
  prompt_tokens: z.coerce.number().int().nonnegative(),
  completion_tokens: z.coerce.number().int().nonnegative(),
  calls: z.coerce.number().int().nonnegative(),
});
export type UsageTotalRow = z.infer<typeof UsageTotalRow>;
