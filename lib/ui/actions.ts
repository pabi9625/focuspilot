import { recordCheckin, type CheckinOutcome } from '../checkins/answer';
import { markActivity, markAnswered } from '../background/state';
import type { CheckinStatus } from '../db/schema';
import type { Repo } from '../db/repo';
import { idbKV } from '../local/kv';
import { setMode } from '../planning/mode';
import { formatDayTime } from '../time';
import { notifyPlanChanged } from './bus';

async function clearBlockNotifications(blockId: string) {
  try {
    const all = await chrome.notifications.getAll();
    await Promise.all(Object.keys(all).filter((id) => id.startsWith(`ci|${blockId}|`)).map((id) => chrome.notifications.clear(id)));
  } catch {
    // notifications API unavailable in this context
  }
}

/** Answer a check-in from a page (side panel / catch-up card). Stops follow-ups for that block. */
export async function answerCheckin(
  repo: Repo,
  blockId: string,
  status: CheckinStatus,
  extra: { note?: string; actualMinutes?: number } = {},
): Promise<CheckinOutcome> {
  const now = Date.now();
  await markAnswered(idbKV, blockId, now).catch(() => undefined);
  await clearBlockNotifications(blockId);
  const out = await recordCheckin(repo, now, {
    blockId,
    status,
    note: extra.note ?? null,
    actualMinutes: extra.actualMinutes ?? null,
  });
  const first = out.replanned?.placed[0];
  if (first && out.replanned) {
    // Tell the user where the work moved (FR4.7), as a chat message with a change card.
    await repo
      .insertMessage({
        role: 'assistant',
        content: `Moved “${first.title}” to ${formatDayTime(first.start, out.replanned.timezone, now, true)}.`,
        tool_calls: null,
      })
      .catch(() => undefined);
  }
  notifyPlanChanged();
  return out;
}

export async function changeMode(repo: Repo, mode: 'on' | 'off'): Promise<void> {
  await setMode(repo, Date.now(), mode);
  await markActivity(idbKV, Date.now()).catch(() => undefined);
  notifyPlanChanged();
}

export async function noteActivity(): Promise<void> {
  await markActivity(idbKV, Date.now()).catch(() => undefined);
}
