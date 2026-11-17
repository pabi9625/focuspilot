import type { Repo } from '../db/repo';
import type { ScheduleBlockRow, TaskRow } from '../db/schema';
import { expandWeeklyRules } from '../scheduler';
import { DAY, expandOccurrences, type Interval } from '../time';
import { replan, type PlanSummary } from './replan';

/** User actions shared by chat tools and the dashboard/calendar UI (one behaviour everywhere). */

async function quiet(repo: Repo, tz: string, window: Interval) {
  const range = { from: new Date(window.start - DAY).toISOString(), to: new Date(window.end + DAY).toISOString() };
  const [rules, prot] = await Promise.all([repo.listRules(), repo.listProtected(range)]);
  const off = expandWeeklyRules(
    rules.map((r) => ({ weekday: r.weekday, start: r.start_time, end: r.end_time, kind: r.kind })),
    'off',
    tz,
    window.start - DAY,
    window.end + DAY,
  );
  const free = prot.flatMap((p) =>
    expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, tz, window).map((o) => ({ ...o, label: p.label })),
  );
  return { off, free };
}

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;

/**
 * Move a block to a time the user chose (keeps its length). It becomes user-owned so re-plans keep it;
 * other AI blocks re-plan around it. Never into off time or protected free time.
 */
export async function moveBlock(
  repo: Repo,
  now: number,
  blockId: string,
  start: number,
): Promise<{ block: ScheduleBlockRow; task: TaskRow | null; summary: PlanSummary & { timezone: string } }> {
  const block = await repo.getBlock(blockId);
  if (!block) throw new Error('Block not found.');
  const tz = (await repo.getProfile()).timezone;
  const target = { start, end: start + (Date.parse(block.end_at) - Date.parse(block.start_at)) };
  if (start < now) throw new Error('That time is in the past.');
  const q = await quiet(repo, tz, target);
  if (q.off.some((o) => overlaps(o, target))) throw new Error('That time is during your off/sleep time. Pick another time.');
  const hit = q.free.find((o) => overlaps(o, target));
  if (hit) throw new Error(`That time overlaps your free time${hit.label ? ` (${hit.label})` : ''}.`);
  const moved = await repo.updateBlock(block.id, {
    start_at: new Date(target.start).toISOString(),
    end_at: new Date(target.end).toISOString(),
    created_by: 'user',
    status: 'planned',
    reasons: ['Moved here by you'],
  });
  const summary = await replan(repo, now, { taskIds: [] });
  return { block: moved, task: await repo.getTask(block.task_id), summary };
}

/** "Keep" in "Why this slot?": pin the block so re-plans don't move it. */
export async function keepBlock(repo: Repo, blockId: string): Promise<ScheduleBlockRow> {
  const block = await repo.getBlock(blockId);
  if (!block) throw new Error('Block not found.');
  const reasons = block.reasons.includes('Kept here by you') ? block.reasons : [...block.reasons, 'Kept here by you'].slice(-4);
  return repo.updateBlock(blockId, { created_by: 'user', reasons });
}

async function removeFuturePlanned(repo: Repo, taskId: string, now: number): Promise<number> {
  const future = await repo.listBlocks({ from: new Date(now).toISOString(), to: new Date(now + 60 * DAY).toISOString() });
  const remove = future.filter((b) => b.task_id === taskId && b.status === 'planned' && Date.parse(b.start_at) >= now);
  await repo.deleteBlocks(remove.map((b) => b.id));
  return remove.length;
}

/** Whole task finished: remaining 0, future planned blocks removed. */
export async function completeTask(repo: Repo, now: number, taskId: string): Promise<{ task: TaskRow; removedBlocks: number }> {
  const t = await repo.getTask(taskId);
  if (!t) throw new Error('Task not found.');
  const task = await repo.updateTask(taskId, { status: 'done', remaining_minutes: 0 });
  return { task, removedBlocks: await removeFuturePlanned(repo, taskId, now) };
}

/** The user decided not to do a task (explicit — never automatic, FR7.3). */
export async function dropTask(repo: Repo, now: number, taskId: string): Promise<{ task: TaskRow; removedBlocks: number }> {
  const t = await repo.getTask(taskId);
  if (!t) throw new Error('Task not found.');
  const task = await repo.updateTask(taskId, { status: 'dropped' });
  return { task, removedBlocks: await removeFuturePlanned(repo, taskId, now) };
}

/** Re-plan up to the end of the visible week (Calendar "Re-plan week", FR8.6). */
export async function replanUntil(repo: Repo, now: number, until: number) {
  const days = Math.min(14, Math.max(7, Math.ceil((until - now) / DAY)));
  return replan(repo, now, { horizonDays: days });
}
