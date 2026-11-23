import { z } from 'zod';
import { recordCheckin } from '../checkins/answer';
import type { Repo } from '../db/repo';
import { CheckinStatus, type ScheduleBlockRow, type TaskRow } from '../db/schema';
import { defineTool, safeErrorMessage, type ToolSet } from '../llm';
import { paddedEstimate } from '../learning/learn';
import { readLearning } from '../learning/run';
import { completeTask, moveBlock } from '../planning/actions';
import { setMode } from '../planning/mode';
import { parseSettings } from '../planning/settings';
import { replan, type PlanSummary } from '../planning/replan';
import { computeStats } from '../planning/stats';
import {
  addLocalDays,
  DAY,
  expandOccurrences,
  localDateOf,
  parseDateTime,
  parseHHMM,
  parseRRule,
  startOfLocalDay,
  toLocalIso,
  zonedToUtc,

} from '../time';

/**
 * Agent tools (REQUIREMENTS.md §7). Arguments are validated with Zod; errors go back to the model
 * as short messages. Times are local "YYYY-MM-DDTHH:MM" in the user's timezone.
 * The LLM never picks block times itself — schedule_tasks runs the deterministic scheduler.
 */

export type AgentContext = {
  repo: Repo;
  now: () => number;
};

/** What changed in the plan — rendered as a list card in the chat (sidepanel.dc.html). */
export type ChangeItem = { kind: 'block' | 'free' | 'busy'; start: string; end: string; title: string };

export const UNCOUNTED_TOOLS = ['suggest_replies'];

const LocalDateTime = z.string().describe('Local date-time "YYYY-MM-DDTHH:MM" (user timezone)');
const HHMM = z.string().regex(/^\d{1,2}:\d{2}$/).describe('"HH:MM", 24h');
const TimeOfDayEnum = z.enum(['morning', 'afternoon', 'evening']);
const ProtectInput = z.object({
  start: LocalDateTime,
  end: LocalDateTime,
  label: z.string().min(1).max(60),
  rrule: z.string().optional().describe('e.g. "FREQ=WEEKLY;BYDAY=SA" for every Saturday'),
});

async function guard<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (e) {
    return { error: safeErrorMessage(e) };
  }
}

export function buildTools(ctx: AgentContext): ToolSet {
  const { repo } = ctx;
  const tz = async () => (await repo.getProfile()).timezone;

  const toLocal = (iso: string, zone: string) => toLocalIso(Date.parse(iso), zone);

  const changesFrom = (summary: PlanSummary, zone: string): ChangeItem[] =>
    summary.placed.map((p) => ({ kind: 'block', start: toLocalIso(p.start, zone), end: toLocalIso(p.end, zone), title: p.title }));

  const planResult = (summary: PlanSummary, zone: string) => ({
    placed: summary.placed.map((p) => ({
      block_id: p.blockId,
      task: p.title,
      start: toLocalIso(p.start, zone),
      end: toLocalIso(p.end, zone),
      reasons: p.reasons,
    })),
    unscheduled: summary.unscheduled.map((u) => ({
      task_id: u.taskId,
      task: u.title,
      missing_minutes: u.missingMinutes,
      cause: u.cause,
      suggestions: u.suggestions,
    })),
    warnings: summary.warnings,
    changes: changesFrom(summary, zone),
  });

  const deadlineIso = (value: string | null | undefined, zone: string): string | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const p = parseDateTime(value, zone);
    // A date-only deadline means "by the end of that day".
    return new Date(p.dateOnly ? p.ms + DAY - 60_000 : p.ms).toISOString();
  };

  /** Save free time or busy time, then move AI work out of it. */
  const protect = async (type: 'free_time' | 'other', args: z.infer<typeof ProtectInput>) => {
    const zone = await tz();
    const start = parseDateTime(args.start, zone).ms;
    const end = parseDateTime(args.end, zone).ms;
    if (end <= start) throw new Error('End must be after start.');
    if (args.rrule) parseRRule(args.rrule);
    const row = await repo.insertProtected({
      type,
      label: args.label,
      start_at: new Date(start).toISOString(),
      end_at: new Date(end).toISOString(),
      rrule: args.rrule ?? null,
    });
    const summary = await replan(repo, ctx.now(), { taskIds: [] });
    const saved = { id: row.id, label: row.label, start: toLocalIso(start, zone), end: toLocalIso(end, zone), recurring: !!row.rrule };
    const free = type === 'free_time';
    return {
      [free ? 'free_time' : 'busy_time']: saved,
      ...planResult(summary, zone),
      changes: [
        {
          kind: free ? 'free' : 'busy',
          start: saved.start,
          end: saved.end,
          title: `${free ? 'Free time' : 'Busy'} · ${args.label}`,
        } satisfies ChangeItem,
        ...changesFrom(summary, zone),
      ],
    };
  };

  const blockView = (b: ScheduleBlockRow, title: string | undefined, zone: string) => ({
    block_id: b.id,
    task_id: b.task_id,
    task: title ?? 'Task',
    start: toLocal(b.start_at, zone),
    end: toLocal(b.end_at, zone),
    status: b.status,
  });

  return {
    get_schedule: defineTool({
      description: 'Get planned blocks, free/busy time and calendar events for one or more days.',
      inputSchema: z.object({
        from: z.string().optional().describe('First day "YYYY-MM-DD" (default today)'),
        days: z.number().int().min(1).max(14).default(1),
      }),
      execute: (args) =>
        guard(async () => {
          const zone = await tz();
          const start = args.from ? parseDateTime(args.from, zone).ms : startOfLocalDay(ctx.now(), zone);
          const end = zonedToUtc(addLocalDays(localDateOf(start, zone), args.days), 0, zone);
          const range = { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
          const [blocks, tasks, prot, events, profile] = await Promise.all([
            repo.listBlocks(range),
            repo.listTasks(),
            repo.listProtected(range),
            repo.listExternalEvents(range),
            repo.getProfile(),
          ]);
          const titles = new Map(tasks.map((t) => [t.id, t.title]));
          return {
            mode: profile.mode,
            blocks: blocks.filter((b) => b.status !== 'moved').map((b) => blockView(b, titles.get(b.task_id), zone)),
            // type "free_time" = rest (add_free_time), "other" = busy (add_busy_time). The id works with remove_protected_time.
            free_time: prot.flatMap((p) =>
              expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, zone, {
                start,
                end,
              }).map((o) => ({ id: p.id, label: p.label, type: p.type === 'other' ? 'busy' : p.type, start: toLocalIso(o.start, zone), end: toLocalIso(o.end, zone), recurring: !!p.rrule })),
            ),
            // FR9.2: only send event titles to the AI when the user allows it.
            events: events
              .filter((e) => e.is_busy)
              .map((e) => ({
                title: parseSettings(profile.settings).sendEventTitles ? (e.title ?? 'Busy') : 'Busy',
                start: toLocal(e.start_at, zone),
                end: toLocal(e.end_at, zone),
              })),
          };
        }),
    }),

    create_task: defineTool({
      description:
        'Create one or more tasks (not scheduled yet — call schedule_tasks afterwards). Use defaults when unsure and say so.',
      inputSchema: z.object({
        tasks: z
          .array(
            z.object({
              title: z.string().min(1).max(200),
              category: z.string().min(1).max(40).default('general'),
              est_minutes: z.number().int().min(5).max(6000),
              deadline: LocalDateTime.nullable().optional().describe('"YYYY-MM-DDTHH:MM" or "YYYY-MM-DD" (end of that day)'),
              priority: z.number().int().min(1).max(5).default(3).describe('1 = highest'),
              preferred_time: TimeOfDayEnum.nullable().optional(),
              splittable: z.boolean().default(true),
              min_chunk_minutes: z.number().int().min(15).max(240).default(30),
            }),
          )
          .min(1)
          .max(10),
      }),
      execute: (args) =>
        guard(async () => {
          const profile = await repo.getProfile();
          const zone = profile.timezone;
          const learning = readLearning(profile.settings);
          const created: { task: TaskRow; paddedFrom: number | null; factor: number | null }[] = [];
          for (const t of args.tasks) {
            // FR7.2: pad estimates for categories that usually take longer than planned.
            const pad = paddedEstimate(t.est_minutes, t.category, learning, parseSettings(profile.settings).estimatePads);
            const task = await repo.insertTask({
              title: t.title,
              category: t.category,
              est_minutes: pad.minutes,
              remaining_minutes: pad.minutes,
              deadline_at: deadlineIso(t.deadline ?? null, zone) ?? null,
              priority: t.priority,
              preferred_time: t.preferred_time ?? null,
              splittable: t.splittable,
              min_chunk_minutes: Math.min(t.min_chunk_minutes, pad.minutes),
            });
            created.push({ task, paddedFrom: pad.factor ? t.est_minutes : null, factor: pad.factor });
          }
          return {
            created: created.map(({ task: t, paddedFrom, factor }) => ({
              task_id: t.id,
              title: t.title,
              est_minutes: t.est_minutes,
              ...(paddedFrom ? { padded_from: paddedFrom, note: `${t.category} tasks usually take ${factor}× the estimate — padded. Tell the user.` } : {}),
              deadline: t.deadline_at ? toLocal(t.deadline_at, zone) : null,
              priority: t.priority,
            })),
            next: 'Call schedule_tasks to place these tasks.',
          };
        }),
    }),

    update_task: defineTool({
      description: 'Change a task (estimate, remaining time, deadline, priority, preferred time, drop it…).',
      inputSchema: z.object({
        task_id: z.string(),
        title: z.string().min(1).max(200).optional(),
        category: z.string().min(1).max(40).optional(),
        est_minutes: z.number().int().min(5).max(6000).optional(),
        remaining_minutes: z.number().int().min(0).max(6000).optional(),
        deadline: LocalDateTime.nullable().optional(),
        priority: z.number().int().min(1).max(5).optional(),
        preferred_time: TimeOfDayEnum.nullable().optional(),
        splittable: z.boolean().optional(),
        min_chunk_minutes: z.number().int().min(15).max(240).optional(),
        status: z.enum(['open', 'dropped']).optional(),
      }),
      execute: (args) =>
        guard(async () => {
          const zone = await tz();
          const existing = await repo.getTask(args.task_id);
          if (!existing) throw new Error('Task not found.');
          const { task_id, deadline, ...rest } = args;
          const patch = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
          const dl = deadlineIso(deadline, zone);
          const t = await repo.updateTask(task_id, { ...patch, ...(dl !== undefined ? { deadline_at: dl } : {}) });
          return { task_id: t.id, title: t.title, remaining_minutes: t.remaining_minutes, status: t.status, next: 'Call schedule_tasks if timing should change.' };
        }),
    }),

    complete_task: defineTool({
      description: 'Mark a whole task as finished. Removes its future planned blocks.',
      inputSchema: z.object({ task_id: z.string() }),
      execute: ({ task_id }) =>
        guard(async () => {
          const r = await completeTask(repo, ctx.now(), task_id);
          return { task: r.task.title, status: 'done', removed_blocks: r.removedBlocks };
        }),
    }),

    schedule_tasks: defineTool({
      description:
        'Run the deterministic scheduler. Places open tasks into free time and returns the blocks with reasons, plus any work that does not fit.',
      inputSchema: z.object({
        task_ids: z.array(z.string()).optional().describe('Only these tasks (default: all open tasks)'),
        horizon_days: z.number().int().min(1).max(14).optional(),
      }),
      execute: (args) =>
        guard(async () => {
          const summary = await replan(repo, ctx.now(), {
            ...(args.task_ids ? { taskIds: args.task_ids } : {}),
            ...(args.horizon_days ? { horizonDays: args.horizon_days } : {}),
          });
          return planResult(summary, summary.timezone);
        }),
    }),

    move_block: defineTool({
      description: 'Move a block to a time the user asked for (keeps its length). Other AI blocks re-plan around it.',
      inputSchema: z.object({ block_id: z.string(), new_start: LocalDateTime }),
      execute: (args) =>
        guard(async () => {
          const zone = await tz();
          const { block, task, summary } = await moveBlock(repo, ctx.now(), args.block_id, parseDateTime(args.new_start, zone).ms);
          const start = Date.parse(block.start_at);
          const end = Date.parse(block.end_at);
          return {
            moved: { block_id: block.id, task: task?.title, start: toLocalIso(start, zone), end: toLocalIso(end, zone) },
            ...planResult(summary, zone),
            changes: [{ kind: 'block', start: toLocalIso(start, zone), end: toLocalIso(end, zone), title: task?.title ?? 'Task' }, ...changesFrom(summary, zone)],
          };
        }),
    }),

    delete_block: defineTool({
      description: 'Remove a planned block. Its task keeps its remaining time and is re-planned elsewhere.',
      inputSchema: z.object({ block_id: z.string() }),
      execute: ({ block_id }) =>
        guard(async () => {
          const block = await repo.getBlock(block_id);
          if (!block) throw new Error('Block not found.');
          await repo.deleteBlocks([block_id]);
          const summary = await replan(repo, ctx.now(), {
            taskIds: [block.task_id],
            notBefore: { [block.task_id]: Math.max(ctx.now(), Date.parse(block.end_at)) },
          });
          return { deleted: block_id, ...planResult(summary, summary.timezone) };
        }),
    }),

    add_free_time: defineTool({
      description:
        'Protect free time for rest or fun (FR5): no work and no check-ins. Work is moved out of it. Optional weekly repeat. ' +
        'Not for meetings, classes or appointments — use add_busy_time for those.',
      inputSchema: ProtectInput,
      execute: (args) => guard(() => protect('free_time', args)),
    }),

    add_busy_time: defineTool({
      description:
        'Mark time as busy for something not in a connected calendar (a meeting, class, appointment). ' +
        'Work is planned around it. Optional weekly repeat.',
      inputSchema: ProtectInput,
      execute: (args) => guard(() => protect('other', args)),
    }),

    remove_protected_time: defineTool({
      description:
        'Remove free time or busy time by its id (from get_schedule). A repeating one is removed for every week. Only when the user asks.',
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) =>
        guard(async () => {
          await repo.deleteProtected(id);
          const summary = await replan(repo, ctx.now(), { taskIds: [] });
          return { removed: id, ...planResult(summary, summary.timezone) };
        }),
    }),

    set_availability: defineTool({
      description:
        'Set weekly hours. Replaces ALL existing rules of each kind you send (send every day for that kind). ' +
        'kind "off" = sleep/offline (weekday = the day the off time starts; may cross midnight, e.g. 23:30→06:30). ' +
        '"work", "study", "deep_work" are soft preferences — any task can still use any awake time.',
      inputSchema: z.object({
        rules: z
          .array(
            z.object({
              weekdays: z.array(z.number().int().min(0).max(6)).min(1).describe('0 = Sunday … 6 = Saturday'),
              start: HHMM,
              end: HHMM,
              kind: z.enum(['work', 'study', 'deep_work', 'off']),
            }),
          )
          .max(30),
        clear_kinds: z.array(z.enum(['work', 'study', 'deep_work', 'off'])).optional().describe('Kinds to remove entirely'),
      }),
      execute: (args) =>
        guard(async () => {
          const rows = args.rules.flatMap((r) => {
            parseHHMM(r.start);
            parseHHMM(r.end);
            return r.weekdays.map((weekday) => ({ weekday, start_time: r.start, end_time: r.end, kind: r.kind }));
          });
          const kinds = [...new Set([...args.rules.map((r) => r.kind), ...(args.clear_kinds ?? [])])];
          const saved = await repo.replaceRules(kinds, rows);
          const summary = await replan(repo, ctx.now(), { taskIds: [] });
          return { rules_saved: saved.filter((r) => kinds.includes(r.kind)).length, ...planResult(summary, summary.timezone) };
        }),
    }),

    set_mode: defineTool({
      description: 'Turn FocusPilot on or off ("I\'m off now" / "I\'m back"). Off = no check-ins and no work scheduled.',
      inputSchema: z.object({
        mode: z.enum(['on', 'off']),
        until: LocalDateTime.optional().describe('When to switch back on (default: next wake-up time)'),
      }),
      execute: (args) =>
        guard(async () => {
          const zone = await tz();
          const until = args.until ? parseDateTime(args.until, zone).ms : null;
          const r = await setMode(repo, ctx.now(), args.mode, until);
          return { mode: r.mode, until: r.until ? toLocalIso(r.until, zone) : null, ...planResult(r.summary, zone) };
        }),
    }),

    log_checkin: defineTool({
      description:
        'Record a check-in answer for a block: on_it, done, partial, not_doing, something_else. Skipped work is re-planned automatically.',
      inputSchema: z.object({
        block_id: z.string(),
        status: CheckinStatus.exclude(['no_response']),
        note: z.string().max(300).optional(),
        actual_minutes: z.number().int().min(0).max(600).optional(),
      }),
      execute: (args) =>
        guard(async () => {
          const out = await recordCheckin(repo, ctx.now(), {
            blockId: args.block_id,
            status: args.status,
            note: args.note ?? null,
            actualMinutes: args.actual_minutes ?? null,
          });
          const zone = await tz();
          return {
            block: out.block.status,
            task: out.task ? { title: out.task.title, remaining_minutes: out.task.remaining_minutes, status: out.task.status } : null,
            ...(out.replanned ? planResult(out.replanned, zone) : { changes: [] }),
          };
        }),
    }),

    remember: defineTool({
      description: 'Save a lasting preference the user states (e.g. "I focus best in the morning").',
      inputSchema: z.object({ fact: z.string().min(3).max(300), category: z.string().min(1).max(40).default('preference') }),
      execute: (args) =>
        guard(async () => {
          const m = await repo.insertMemory({ fact: args.fact, category: args.category });
          return { memory_id: m.id, saved: m.fact };
        }),
    }),

    forget: defineTool({
      description: 'Delete a saved memory by id.',
      inputSchema: z.object({ memory_id: z.string() }),
      execute: ({ memory_id }) =>
        guard(async () => {
          if (!(await repo.deleteMemory(memory_id))) throw new Error('Memory not found.');
          return { deleted: memory_id };
        }),
    }),

    get_stats: defineTool({
      description: 'How the user did: blocks done/skipped, focus hours, rest honored.',
      inputSchema: z.object({ period: z.enum(['today', 'week', 'month']).default('week') }),
      execute: ({ period }) =>
        guard(async () => {
          const zone = await tz();
          const now = ctx.now();
          const days = period === 'today' ? 1 : period === 'week' ? 7 : 30;
          const end = zonedToUtc(addLocalDays(localDateOf(now, zone), 1), 0, zone);
          const start = zonedToUtc(addLocalDays(localDateOf(now, zone), 1 - days), 0, zone);
          const range = { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
          const [blocks, prot] = await Promise.all([repo.listBlocks(range), repo.listProtected(range)]);
          const checkins = await repo.listCheckins(blocks.map((b) => b.id));
          const s = computeStats(blocks, checkins, prot, { start, end }, zone);
          return {
            period,
            ...s,
            completionRate: s.completionRate === null ? null : Math.round(s.completionRate * 100) / 100,
          };
        }),
    }),

    suggest_replies: defineTool({
      description: 'Offer up to 3 short quick-reply buttons for the user (e.g. "Looks good").',
      inputSchema: z.object({ options: z.array(z.string().min(1).max(40)).min(1).max(3) }),
      execute: async ({ options }) => ({ shown: options.length }),
    }),
  };
}

