import { z } from 'zod';
import type { Repo } from '../db/repo';
import { parseSettings } from '../planning/settings';
import { expandWeeklyRules } from '../scheduler';
import { DAY, expandOccurrences } from '../time';
import type { KV } from '../local/kv';
import { KV_KEYS } from './state';

const Interval = z.object({ start: z.number(), end: z.number() });

/** Today's schedule cached on the device so check-ins work offline (§8). */
export const ScheduleCache = z.object({
  fetchedAt: z.number(),
  timezone: z.string(),
  mode: z.enum(['on', 'off']),
  offUntil: z.number().nullable(),
  intervalMinutes: z.number(),
  noResponseMinutes: z.number(),
  blocks: z.array(
    z.object({
      id: z.string(),
      taskId: z.string(),
      title: z.string(),
      category: z.string(),
      start: z.number(),
      end: z.number(),
      status: z.enum(['planned', 'active', 'done', 'partial', 'skipped', 'no_response', 'moved']),
    }),
  ),
  offTime: z.array(Interval),
  protectedTime: z.array(Interval),
});
export type ScheduleCache = z.infer<typeof ScheduleCache>;

export const CACHE_MAX_AGE_MS = 5 * 60_000;

export async function buildCache(repo: Repo, now: number): Promise<ScheduleCache> {
  const from = now - DAY;
  const to = now + 2 * DAY;
  const range = { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  const [profile, blocks, tasks, rules, prot] = await Promise.all([
    repo.getProfile(),
    repo.listBlocks(range),
    repo.listTasks(),
    repo.listRules(),
    repo.listProtected(range),
  ]);
  const settings = parseSettings(profile.settings);
  const tz = profile.timezone;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return {
    fetchedAt: now,
    timezone: tz,
    mode: profile.mode,
    offUntil: profile.off_until ? Date.parse(profile.off_until) : null,
    intervalMinutes: settings.checkinIntervalMinutes,
    noResponseMinutes: settings.noResponseMinutes,
    blocks: blocks.map((b) => ({
      id: b.id,
      taskId: b.task_id,
      title: byId.get(b.task_id)?.title ?? 'Task',
      category: byId.get(b.task_id)?.category ?? 'general',
      start: Date.parse(b.start_at),
      end: Date.parse(b.end_at),
      status: b.status,
    })),
    offTime: expandWeeklyRules(
      rules.map((r) => ({ weekday: r.weekday, start: r.start_time, end: r.end_time, kind: r.kind })),
      'off',
      tz,
      from,
      to,
    ),
    protectedTime: prot.flatMap((p) =>
      expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, tz, { start: from, end: to }),
    ),
  };
}

export async function loadCache(kv: KV): Promise<ScheduleCache | null> {
  const parsed = ScheduleCache.safeParse(await kv.get(KV_KEYS.cache));
  return parsed.success ? parsed.data : null;
}

export async function refreshCache(repo: Repo, kv: KV, now: number): Promise<ScheduleCache> {
  const cache = await buildCache(repo, now);
  await kv.set(KV_KEYS.cache, cache);
  return cache;
}
