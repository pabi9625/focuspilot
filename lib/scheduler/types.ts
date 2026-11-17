/**
 * Deterministic scheduler contract (REQUIREMENTS.md §3, §5, FR3, FR8.6).
 * All instants are UTC epoch milliseconds. Local rules ("09:00") are interpreted in `timezone`.
 *
 * Availability semantics (user decision, Phase 1): every awake minute is schedulable for any task.
 * Hard exclusions: `off` rules (sleep), off mode (`offUntil`), protected blocks, busy events, kept blocks.
 * `work` / `study` / `deep_work` rules are SOFT preferences used only for scoring and reasons.
 */

export type Ms = number;

export type TimeOfDay = 'morning' | 'afternoon' | 'evening';
export type WindowKind = 'work' | 'study' | 'deep_work';
export type RuleKind = WindowKind | 'off';
export type BlockStatus = 'planned' | 'active' | 'done' | 'partial' | 'skipped' | 'no_response' | 'moved';

export interface SchedulerTask {
  id: string;
  title: string;
  category: string;
  /** Minutes of work still to do (tasks.remaining_minutes). */
  remainingMinutes: number;
  deadline: Ms | null;
  /** 1 = highest … 5 = lowest. */
  priority: number;
  preferredTime: TimeOfDay | null;
  splittable: boolean;
  minChunkMinutes: number;
  createdAt: Ms;
  /** Shown first in reasons[], e.g. "Moved: you skipped 4:00 PM". */
  replanNote?: string | null;
  /** Don't start before this instant (e.g. the end of a block the user just skipped). */
  notBefore?: Ms | null;
}

export interface AvailabilityRule {
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  /** "HH:MM" local. If end <= start the window crosses midnight. */
  start: string;
  end: string;
  kind: RuleKind;
}

export interface BusyInterval {
  start: Ms;
  end: Ms;
  label: string | null;
}

export interface ProtectedInterval {
  id: string;
  start: Ms;
  end: Ms;
  rrule: string | null;
  type: 'free_time' | 'off' | 'other';
  label: string | null;
}

export interface ExistingBlock {
  id: string;
  taskId: string;
  start: Ms;
  end: Ms;
  status: BlockStatus;
  createdBy: 'ai' | 'user';
}

export interface HourStat {
  category: string;
  weekday: number;
  hour: number;
  plannedCount: number;
  doneCount: number;
  completionRate: number;
}

/**
 * A soft hour preference the user accepted from weekly insights (FR8.4 "Apply suggestions").
 * Never a hard rule: an "avoid" window is still used when nothing else fits (productivity bias, FR7.3).
 */
export interface HourPreference {
  /** null = every category. Matched case-insensitively. */
  category: string | null;
  /** 0 = Sunday … 6 = Saturday; null = every day. */
  weekdays: number[] | null;
  /** Local hours [fromHour, toHour). toHour <= fromHour wraps past midnight. */
  fromHour: number;
  toHour: number;
  effect: 'avoid' | 'prefer';
  /** Plain-language description, used in reasons[]. */
  label: string;
}

export interface SchedulerSettings {
  bufferMinutes: number;
  maxChunkMinutes: number;
  dailyCapMinutes: number;
  gridMinutes: number;
  /** Learned stats are ignored until a slot has this many planned blocks. */
  minStatSamples: number;
}

export const DEFAULT_SCHEDULER_SETTINGS: SchedulerSettings = {
  bufferMinutes: 10,
  maxChunkMinutes: 120,
  dailyCapMinutes: 360,
  gridMinutes: 5,
  minStatSamples: 3,
};

export interface ScheduleInput {
  now: Ms;
  timezone: string;
  horizonDays: number;
  /** Open tasks. */
  tasks: SchedulerTask[];
  rules: AvailabilityRule[];
  busy: BusyInterval[];
  protectedBlocks: ProtectedInterval[];
  existingBlocks: ExistingBlock[];
  stats: HourStat[];
  /** Soft preferences applied from weekly insights. */
  hourPreferences?: HourPreference[];
  /** Off mode until this instant (FR6.3/6.4), or null. */
  offUntil: Ms | null;
  /** Only (re)place these tasks; other tasks' blocks are kept. Undefined = all tasks. */
  taskIds?: string[];
  settings?: Partial<SchedulerSettings>;
}

export interface PlacedBlock {
  taskId: string;
  start: Ms;
  end: Ms;
  /** 2–4 plain-language reasons for the "Why this slot?" panel (FR8.6). */
  reasons: string[];
}

export interface Unscheduled {
  taskId: string;
  title: string;
  missingMinutes: number;
  cause: 'deadline' | 'horizon';
  suggestions: string[];
}

export interface ScheduleResult {
  /** New blocks to create. */
  blocks: PlacedBlock[];
  /** Existing blocks left as they are. */
  keptBlockIds: string[];
  /** Existing future AI-planned blocks that were replaced (delete or mark 'moved'). */
  removedBlockIds: string[];
  /** Work that doesn't fit (FR3.4) — never silently overbooked. */
  unscheduled: Unscheduled[];
  warnings: string[];
}
