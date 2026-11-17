import type { CheckinRow, ProtectedBlockRow, ScheduleBlockRow } from '../db/schema';
import { expandOccurrences, type Interval } from '../time';

export type PeriodStats = {
  blocksPlanned: number;
  blocksDone: number;
  blocksPartial: number;
  blocksSkipped: number;
  blocksMissed: number;
  /** done + 0.5 × partial over finished blocks (0–1), null when nothing finished yet. */
  completionRate: number | null;
  focusMinutesPlanned: number;
  focusMinutesDone: number;
  /** Protected free time in the period — shown as "rest honored", not lost productivity (FR5.3). */
  restMinutesHonored: number;
};

const minutes = (b: { start_at: string; end_at: string }) => (Date.parse(b.end_at) - Date.parse(b.start_at)) / 60_000;

/** Stats for blocks starting inside [range.start, range.end). Pure. */
export function computeStats(
  blocks: ScheduleBlockRow[],
  checkins: CheckinRow[],
  protectedRows: ProtectedBlockRow[],
  range: Interval,
  tz: string,
): PeriodStats {
  const inRange = blocks.filter((b) => {
    const s = Date.parse(b.start_at);
    return s >= range.start && s < range.end && b.status !== 'moved';
  });
  const actualFor = (blockId: string) =>
    checkins
      .filter((c) => c.block_id === blockId && (c.status === 'done' || c.status === 'partial') && c.actual_minutes !== null)
      .sort((a, b) => Date.parse(b.slot_at) - Date.parse(a.slot_at))[0]?.actual_minutes ?? null;

  let done = 0;
  let partial = 0;
  let skipped = 0;
  let missed = 0;
  let focusDone = 0;
  for (const b of inRange) {
    if (b.status === 'done') {
      done++;
      focusDone += actualFor(b.id) ?? minutes(b);
    } else if (b.status === 'partial') {
      partial++;
      focusDone += actualFor(b.id) ?? minutes(b) / 2;
    } else if (b.status === 'skipped') skipped++;
    else if (b.status === 'no_response') missed++;
  }
  const finished = done + partial + skipped + missed;

  let rest = 0;
  for (const p of protectedRows) {
    if (p.type !== 'free_time') continue;
    for (const o of expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, tz, range)) {
      rest += (Math.min(o.end, range.end) - Math.max(o.start, range.start)) / 60_000;
    }
  }

  return {
    blocksPlanned: inRange.length,
    blocksDone: done,
    blocksPartial: partial,
    blocksSkipped: skipped,
    blocksMissed: missed,
    completionRate: finished ? (done + 0.5 * partial) / finished : null,
    focusMinutesPlanned: inRange.reduce((s, b) => s + minutes(b), 0),
    focusMinutesDone: Math.round(focusDone),
    restMinutesHonored: Math.round(rest),
  };
}
