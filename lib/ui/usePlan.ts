import { useCallback, useEffect, useMemo, useState } from 'react';
import { SupabaseRepo } from '../db/supabase-repo';
import type { ProfileRow } from '../db/schema';
import { parseSettings, type UserSettings } from '../planning/settings';
import { computeStats, type PeriodStats } from '../planning/stats';
import { expandWeeklyRules } from '../scheduler';
import { addLocalDays, expandOccurrences, localDateOf, zonedToUtc } from '../time';
import { onPlanChanged } from './bus';

export type PlanBlock = {
  id: string;
  taskId: string;
  title: string;
  category: string;
  start: number;
  end: number;
  status: 'planned' | 'active' | 'done' | 'partial' | 'skipped' | 'no_response' | 'moved';
  reasons: string[];
};

export type LaterItem = { key: string; kind: 'block' | 'free' | 'offline'; start: number; title: string };

export type PlanState = {
  loading: boolean;
  error: string | null;
  now: number;
  profile: ProfileRow | null;
  settings: UserSettings;
  timezone: string;
  blocks: PlanBlock[];
  current: PlanBlock | null;
  upNext: PlanBlock | null;
  laterToday: LaterItem[];
  /** Ended today without a final answer → catch-up card (FR4.8). */
  missed: PlanBlock[];
  stats: PeriodStats | null;
  /** Free time happening now (no check-ins). */
  inFreeTime: string | null;
  sleepAt: number | null;
};

let sharedRepo: SupabaseRepo | null = null;
export function useRepo(): SupabaseRepo {
  sharedRepo ??= new SupabaseRepo();
  return sharedRepo;
}

const OPEN = new Set(['planned', 'active']);

/** Today's plan for the side panel and popup. Refreshes on plan changes and every minute. */
export function usePlan(userId: string | null) {
  const repo = useRepo();
  const [now, setNow] = useState(() => Date.now());
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<Omit<PlanState, 'now' | 'current' | 'upNext' | 'laterToday' | 'missed' | 'inFreeTime' | 'sleepAt'> & {
    freeTime: { start: number; end: number; label: string }[];
    offTime: { start: number; end: number }[];
  }>({
    loading: true,
    error: null,
    profile: null,
    settings: parseSettings({}),
    timezone: 'Asia/Colombo',
    blocks: [],
    stats: null,
    freeTime: [],
    offTime: [],
  });

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    const off = onPlanChanged(refresh);
    const minute = setInterval(refresh, 60_000);
    return () => {
      clearInterval(t);
      clearInterval(minute);
      off();
    };
  }, [refresh]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    (async () => {
      try {
        const t = Date.now();
        const profile = await repo.getProfile();
        const tz = profile.timezone;
        const dayStart = zonedToUtc(localDateOf(t, tz), 0, tz);
        const dayEnd = zonedToUtc(addLocalDays(localDateOf(t, tz), 1), 0, tz);
        const range = { from: new Date(dayStart).toISOString(), to: new Date(dayEnd + 86_400_000).toISOString() };
        const [rows, tasks, prot, rules] = await Promise.all([
          repo.listBlocks(range),
          repo.listTasks(),
          repo.listProtected(range),
          repo.listRules(),
        ]);
        const checkins = await repo.listCheckins(rows.map((b) => b.id));
        const titles = new Map(tasks.map((x) => [x.id, x]));
        const blocks: PlanBlock[] = rows
          .filter((b) => b.status !== 'moved')
          .map((b) => ({
            id: b.id,
            taskId: b.task_id,
            title: titles.get(b.task_id)?.title ?? 'Task',
            category: titles.get(b.task_id)?.category ?? 'general',
            start: Date.parse(b.start_at),
            end: Date.parse(b.end_at),
            status: b.status,
            reasons: b.reasons,
          }));
        const window = { start: dayStart, end: dayEnd + 86_400_000 };
        const freeTime = prot
          .filter((p) => p.type === 'free_time')
          .flatMap((p) =>
            expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, tz, window).map((o) => ({
              ...o,
              label: p.label ?? 'Free time',
            })),
          );
        const offTime = expandWeeklyRules(
          rules.map((r) => ({ weekday: r.weekday, start: r.start_time, end: r.end_time, kind: r.kind })),
          'off',
          tz,
          window.start,
          window.end,
        );
        const stats = computeStats(rows, checkins, prot, { start: dayStart, end: dayEnd }, tz);
        if (active) {
          setData({
            loading: false,
            error: null,
            profile,
            settings: parseSettings(profile.settings),
            timezone: tz,
            blocks,
            stats,
            freeTime,
            offTime,
          });
          setNow(Date.now());
        }
      } catch (e) {
        if (active) setData((d) => ({ ...d, loading: false, error: e instanceof Error ? e.message : String(e) }));
      }
    })();
    return () => {
      active = false;
    };
  }, [userId, repo, version]);

  const derived = useMemo(() => {
    const tz = data.timezone;
    const dayEnd = zonedToUtc(addLocalDays(localDateOf(now, tz), 1), 0, tz);
    const dayStart = zonedToUtc(localDateOf(now, tz), 0, tz);
    const current = data.blocks.find((b) => OPEN.has(b.status) && now >= b.start && now < b.end) ?? null;
    const upNext = data.blocks.filter((b) => b.status === 'planned' && b.start > now).sort((a, b) => a.start - b.start)[0] ?? null;
    const sleepAt = data.offTime.filter((o) => o.start > now && o.start < dayEnd + 6 * 3_600_000).sort((a, b) => a.start - b.start)[0]?.start ?? null;
    const laterToday: LaterItem[] = [
      ...data.blocks
        .filter((b) => b.status === 'planned' && b.start > now && b.start < dayEnd && b.id !== current?.id)
        .map((b) => ({ key: b.id, kind: 'block' as const, start: b.start, title: b.title })),
      ...data.freeTime
        .filter((f) => f.start > now && f.start < dayEnd)
        .map((f) => ({ key: `f${f.start}`, kind: 'free' as const, start: f.start, title: `Free time · ${f.label}` })),
      ...(sleepAt && sleepAt < dayEnd + 6 * 3_600_000
        ? [{ key: 'offline', kind: 'offline' as const, start: sleepAt, title: 'Offline for the night' }]
        : []),
    ].sort((a, b) => a.start - b.start);
    const missed = data.blocks.filter((b) => OPEN.has(b.status) && b.end <= now && b.end > dayStart);
    const inFreeTime = data.freeTime.find((f) => now >= f.start && now < f.end)?.label ?? null;
    return { current, upNext, laterToday, missed, inFreeTime, sleepAt };
  }, [data.blocks, data.freeTime, data.offTime, data.timezone, now]);

  const state: PlanState = { ...data, now, ...derived };
  return { ...state, refresh, repo };
}
