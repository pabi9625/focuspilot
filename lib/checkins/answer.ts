import type { Repo } from '../db/repo';
import type { CheckinRow, CheckinStatus, ScheduleBlockRow, TaskRow } from '../db/schema';
import { replan, type PlanSummary } from '../planning/replan';
import { formatTime } from '../time';

export type CheckinAnswer = {
  blockId: string;
  status: CheckinStatus;
  note?: string | null;
  actualMinutes?: number | null;
  /** The check-in slot being answered; defaults to the open (asked, unanswered) one, else now. */
  slotAt?: string;
};

export type CheckinOutcome = {
  checkin: CheckinRow;
  block: ScheduleBlockRow;
  task: TaskRow | null;
  /** Set when the block's work was re-planned (FR4.7). */
  replanned: (PlanSummary & { timezone: string }) | null;
};

const minuteIso = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000).toISOString();

/**
 * Record a check-in answer and apply its effects:
 * - on_it → block active
 * - done → block done, task minutes reduced (task done at 0)
 * - partial → block partial, minutes reduced, remaining work re-planned
 * - not_doing / something_else / no_response → block skipped/no_response, work re-planned (never dropped, FR7.3)
 */
export async function recordCheckin(repo: Repo, now: number, answer: CheckinAnswer): Promise<CheckinOutcome> {
  const block = await repo.getBlock(answer.blockId);
  if (!block) throw new Error('That block no longer exists.');
  const task = await repo.getTask(block.task_id);
  const profile = await repo.getProfile();
  const tz = profile.timezone;

  const existing = await repo.listCheckins([block.id]);
  const open = existing
    .filter((c) => c.asked_at && !c.answered_at)
    .sort((a, b) => Date.parse(b.slot_at) - Date.parse(a.slot_at))[0];
  const slotAt = answer.slotAt ?? open?.slot_at ?? minuteIso(now);
  const prior = existing.find((c) => c.slot_at === slotAt || Date.parse(c.slot_at) === Date.parse(slotAt));

  const blockMinutes = Math.round((Date.parse(block.end_at) - Date.parse(block.start_at)) / 60_000);
  let actual = answer.actualMinutes ?? null;
  if (actual === null && answer.status === 'done') actual = blockMinutes;
  if (actual === null && answer.status === 'partial') actual = Math.round(blockMinutes / 2);

  const answered = answer.status !== 'no_response';
  const checkin = await repo.upsertCheckin({
    block_id: block.id,
    slot_at: slotAt,
    asked_at: prior?.asked_at ?? new Date(now).toISOString(),
    answered_at: answered ? new Date(now).toISOString() : null,
    status: answer.status,
    note: answer.note ?? prior?.note ?? null,
    actual_minutes: actual,
    followup_at: prior?.followup_at ?? null,
  });

  let updatedBlock = block;
  let updatedTask = task;
  let note: string | null = null;
  const at = formatTime(Date.parse(block.start_at), tz);

  switch (answer.status) {
    case 'on_it':
      if (block.status === 'planned') updatedBlock = await repo.updateBlock(block.id, { status: 'active' });
      break;
    case 'done':
    case 'partial': {
      updatedBlock = await repo.updateBlock(block.id, { status: answer.status });
      if (task && actual) {
        const remaining = Math.max(0, task.remaining_minutes - actual);
        updatedTask = await repo.updateTask(task.id, {
          remaining_minutes: remaining,
          ...(remaining === 0 ? { status: 'done' as const } : {}),
        });
      }
      if (answer.status === 'partial') note = `Moved: partly done at ${at}`;
      break;
    }
    case 'not_doing':
    case 'something_else':
      updatedBlock = await repo.updateBlock(block.id, { status: 'skipped' });
      note = `Moved: you skipped ${at}`;
      break;
    case 'no_response':
      updatedBlock = await repo.updateBlock(block.id, { status: 'no_response' });
      note = `Moved: no reply to the ${at} check-in`;
      break;
  }

  let replanned: CheckinOutcome['replanned'] = null;
  if (note && updatedTask && updatedTask.status === 'open' && updatedTask.remaining_minutes > 0) {
    // Don't put skipped work back into the block the user just said no to.
    const notBefore = Math.max(now, Date.parse(block.end_at));
    replanned = await replan(repo, now, {
      taskIds: [updatedTask.id],
      notes: { [updatedTask.id]: note },
      notBefore: { [updatedTask.id]: notBefore },
    });
  }
  return { checkin, block: updatedBlock, task: updatedTask, replanned };
}
