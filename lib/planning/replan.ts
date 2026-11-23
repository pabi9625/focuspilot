import type { Repo } from '../db/repo';
import type { ProfileRow, TaskRow } from '../db/schema';
import {
  schedule,
  type ExistingBlock,
  type ScheduleInput,
  type ScheduleResult,
  type SchedulerTask,
  type TimeOfDay,
  type Unscheduled,
} from '../scheduler';
import { DAY, formatDayTime, formatDuration } from '../time';
import { withLock } from './lock';
import { parseSettings, type UserSettings } from './settings';

export type PlanOptions = {
  /** Only (re)place these tasks (other tasks' AI blocks are kept unless they hit new free/off time). */
  taskIds?: string[];
  horizonDays?: number;
  /** First reason shown on the task's new blocks, e.g. "Moved: you skipped 4:00 PM". */
  notes?: Record<string, string>;
  /** Earliest start per task, e.g. the end of the block that was just skipped. */
  notBefore?: Record<string, number>;
};

export type PlacedSummary = { blockId: string; taskId: string; title: string; start: number; end: number; reasons: string[] };

export type PlanSummary = {
  placed: PlacedSummary[];
  removedBlockIds: string[];
  unscheduled: Unscheduled[];
  warnings: string[];
};

const TIMES_OF_DAY = ['morning', 'afternoon', 'evening'] as const;

export function toSchedulerTask(t: TaskRow, note?: string, notBefore?: number): SchedulerTask {
  return {
    id: t.id,
    title: t.title,
    category: t.category,
    remainingMinutes: t.remaining_minutes,
    deadline: t.deadline_at ? Date.parse(t.deadline_at) : null,
    priority: t.priority,
    preferredTime: (TIMES_OF_DAY as readonly string[]).includes(t.preferred_time ?? '')
      ? (t.preferred_time as TimeOfDay)
      : null,
    splittable: t.splittable,
    minChunkMinutes: t.min_chunk_minutes,
    createdAt: Date.parse(t.created_at),
    replanNote: note ?? null,
    notBefore: notBefore ?? null,
  };
}

/** Off-mode end for the scheduler: null when on; open-ended off blocks the whole horizon. */
export function offUntilOf(profile: ProfileRow, now: number, horizonEnd: number): number | null {
  if (profile.mode !== 'off') return null;
  const until = profile.off_until ? Date.parse(profile.off_until) : horizonEnd;
  return until > now ? until : null;
}

export async function loadScheduleInput(
  repo: Repo,
  now: number,
  opts: PlanOptions = {},
): Promise<{ input: ScheduleInput; profile: ProfileRow; settings: UserSettings; tasks: TaskRow[] }> {
  const profile = await repo.getProfile();
  const settings = parseSettings(profile.settings);
  const horizonDays = opts.horizonDays ?? settings.horizonDays;
  const horizonEnd = now + horizonDays * DAY;
  const range = { from: new Date(now - DAY).toISOString(), to: new Date(horizonEnd + DAY).toISOString() };

  const [tasks, blocks, protectedRows, rules, events, stats] = await Promise.all([
    repo.listTasks(['open']),
    repo.listBlocks(range),
    repo.listProtected(range),
    repo.listRules(),
    repo.listExternalEvents(range),
    repo.listStats(),
  ]);

  const existingBlocks: ExistingBlock[] = blocks.map((b) => ({
    id: b.id,
    taskId: b.task_id,
    start: Date.parse(b.start_at),
    end: Date.parse(b.end_at),
    status: b.status,
    createdBy: b.created_by,
  }));

  const input: ScheduleInput = {
    now,
    timezone: profile.timezone,
    horizonDays,
    tasks: tasks.map((t) => toSchedulerTask(t, opts.notes?.[t.id], opts.notBefore?.[t.id])),
    rules: rules.map((r) => ({ weekday: r.weekday, start: r.start_time, end: r.end_time, kind: r.kind })),
    busy: events
      .filter((e) => e.is_busy)
      // Labels end up in reasons[] (which the agent reads) — respect FR9.2.
      .map((e) => ({ start: Date.parse(e.start_at), end: Date.parse(e.end_at), label: settings.sendEventTitles ? (e.title ?? 'Busy') : 'Busy' })),
    protectedBlocks: protectedRows.map((p) => ({
      id: p.id,
      start: Date.parse(p.start_at),
      end: Date.parse(p.end_at),
      rrule: p.rrule,
      type: p.type,
      label: p.label,
    })),
    existingBlocks,
    stats: stats.map((s) => ({
      category: s.category,
      weekday: s.weekday,
      hour: s.hour,
      plannedCount: s.planned_count,
      doneCount: s.done_count,
      completionRate: s.completion_rate,
    })),
    hourPreferences: settings.hourPreferences.map((h) => ({
      category: h.category,
      weekdays: h.weekdays,
      fromHour: h.fromHour,
      toHour: h.toHour % 24,
      effect: h.effect,
      label: h.label,
    })),
    offUntil: offUntilOf(profile, now, horizonEnd),
    ...(opts.taskIds ? { taskIds: opts.taskIds } : {}),
    settings: { bufferMinutes: settings.bufferMinutes, dailyCapMinutes: settings.dailyCapMinutes },
  };
  return { input, profile, settings, tasks };
}

/** Write a scheduler result: delete replaced AI blocks, insert new ones with their reasons. */
export async function applySchedule(repo: Repo, result: ScheduleResult, tasks: TaskRow[]): Promise<PlanSummary> {
  await repo.deleteBlocks(result.removedBlockIds);
  const inserted = await repo.insertBlocks(
    result.blocks.map((b) => ({
      task_id: b.taskId,
      start_at: new Date(b.start).toISOString(),
      end_at: new Date(b.end).toISOString(),
      status: 'planned' as const,
      google_event_id: null,
      created_by: 'ai' as const,
      reasons: b.reasons,
    })),
  );
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  return {
    placed: inserted.map((b) => ({
      blockId: b.id,
      taskId: b.task_id,
      title: titles.get(b.task_id) ?? 'Task',
      start: Date.parse(b.start_at),
      end: Date.parse(b.end_at),
      reasons: b.reasons,
    })),
    removedBlockIds: result.removedBlockIds,
    unscheduled: result.unscheduled,
    warnings: result.warnings,
  };
}

/** Load → schedule (deterministic) → apply. The single re-plan path (FR3.3). */
export async function replan(repo: Repo, now: number, opts: PlanOptions = {}): Promise<PlanSummary & { timezone: string }> {
  // Serialized: two concurrent runs would read the same blocks and both fill the same free time.
  return withLock('replan', async () => {
    const { input, profile, tasks } = await loadScheduleInput(repo, now, opts);
    const result = schedule(input);
    const summary = await applySchedule(repo, result, tasks);
    return { ...summary, timezone: profile.timezone };
  });
}

/** Short human lines, e.g. "Tomorrow 7:00 AM · CA study (1h)". */
export function describePlaced(summary: PlanSummary, tz: string, now: number): string[] {
  return summary.placed.map(
    (p) => `${formatDayTime(p.start, tz, now, true)} · ${p.title} (${formatDuration((p.end - p.start) / 60_000)})`,
  );
}
