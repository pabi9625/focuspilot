import { nextWake } from '../checkins/engine';
import type { Repo } from '../db/repo';
import { expandWeeklyRules } from '../scheduler';
import { DAY } from '../time';
import { replan, type PlanSummary } from './replan';

/** Next wake-up time from the user's off (sleep) rules, or null if none. */
export async function nextWakeFor(repo: Repo, now: number, timezone: string): Promise<number | null> {
  const rules = await repo.listRules();
  const off = expandWeeklyRules(
    rules.map((r) => ({ weekday: r.weekday, start: r.start_time, end: r.end_time, kind: r.kind })),
    'off',
    timezone,
    now - DAY,
    now + 3 * DAY,
  );
  return nextWake(off, now);
}

/**
 * FR6.4: switch on/off from chat, the popup or the side panel.
 * Off defaults to "until the next wake-up"; work inside the off period is moved out.
 */
export async function setMode(
  repo: Repo,
  now: number,
  mode: 'on' | 'off',
  until?: number | null,
): Promise<{ mode: 'on' | 'off'; until: number | null; summary: PlanSummary & { timezone: string } }> {
  const profile = await repo.getProfile();
  let offUntil: number | null = null;
  if (mode === 'off') offUntil = until ?? (await nextWakeFor(repo, now, profile.timezone));
  await repo.updateProfile({ mode, off_until: offUntil ? new Date(offUntil).toISOString() : null });
  const summary = await replan(repo, now, { taskIds: [] });
  return { mode, until: offUntil, summary };
}
