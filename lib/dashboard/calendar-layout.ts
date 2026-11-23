import type { ExternalEventRow, ProtectedBlockRow, ScheduleBlockRow, TaskRow } from '../db/schema';
import type { UserSettings } from '../planning/settings';
import { addLocalDays, expandOccurrences, formatDuration, localDateOf, localParts, zonedToUtc, type Interval, type LocalDate } from '../time';

/** Calendar view geometry (calendar.dc.html): 6:00–24:00, 52px per hour. */
export const HOUR_PX = 52;
export const DAY_START_H = 6;
export const DAY_END_H = 24;
export const GRID_PX = (DAY_END_H - DAY_START_H) * HOUR_PX;

export type CalState = 'event' | 'planned' | 'now' | 'done' | 'partly' | 'skipped' | 'free';

export type CalItem = {
  key: string;
  kind: 'event' | 'block' | 'free' | 'busy';
  state: CalState;
  title: string;
  start: number;
  end: number;
  blockId?: string;
  taskId?: string;
  reasons?: string[];
};

export type PositionedItem = CalItem & { top: number; height: number; lane: number; lanes: number };

const PREFIX: Partial<Record<CalState, string>> = { now: '● ', done: '✓ ', partly: '◐ ', skipped: '✕ ' };
export const labelFor = (item: CalItem) => `${PREFIX[item.state] ?? ''}${item.title}${item.state === 'skipped' ? ' → moved' : ''}`;

/** Block → calendar state (docs/ui/README.md "Calendar block states"). */
export function blockState(b: Pick<ScheduleBlockRow, 'status' | 'start_at' | 'end_at'>, now: number): CalState {
  switch (b.status) {
    case 'done':
      return 'done';
    case 'partial':
      return 'partly';
    case 'skipped':
    case 'no_response':
      return 'skipped';
    default: {
      const s = Date.parse(b.start_at);
      const e = Date.parse(b.end_at);
      return b.status === 'active' || (now >= s && now < e) ? 'now' : 'planned';
    }
  }
}

export function collectItems(
  blocks: ScheduleBlockRow[],
  tasks: TaskRow[],
  events: ExternalEventRow[],
  protectedRows: ProtectedBlockRow[],
  range: Interval,
  tz: string,
  now: number,
  /** Off-time intervals (sleep etc.); free time isn't drawn on top of them. */
  off: Interval[] = [],
): CalItem[] {
  const title = new Map(tasks.map((t) => [t.id, t.title]));
  const items: CalItem[] = [];
  for (const e of events) {
    if (e.is_all_day) continue;
    items.push({ key: `e-${e.id}`, kind: 'event', state: 'event', title: e.title ?? 'Busy', start: Date.parse(e.start_at), end: Date.parse(e.end_at) });
  }
  for (const b of blocks) {
    if (b.status === 'moved') continue;
    items.push({
      key: `b-${b.id}`,
      kind: 'block',
      state: blockState(b, now),
      title: title.get(b.task_id) ?? 'Task',
      start: Date.parse(b.start_at),
      end: Date.parse(b.end_at),
      blockId: b.id,
      taskId: b.task_id,
      reasons: b.reasons,
    });
  }
  for (const p of protectedRows) {
    const occurrences = expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, tz, range);
    if (p.type === 'other') {
      // Busy time the user told FocusPilot about (a meeting, class…): looks like a calendar event.
      for (const o of occurrences) {
        items.push({ key: `p-${p.id}-${o.start}`, kind: 'busy', state: 'event', title: p.label ?? 'Busy', start: o.start, end: o.end });
      }
      continue;
    }
    if (p.type !== 'free_time') continue;
    // Off time is already striped; free time is only drawn where it adds something.
    for (const o of occurrences) {
      for (const piece of subtractAll(o, off)) {
        items.push({ key: `f-${p.id}-${piece.start}`, kind: 'free', state: 'free', title: p.label ?? 'Free time', start: piece.start, end: piece.end });
      }
    }
  }
  return items.filter((i) => i.start < range.end && i.end > range.start);
}

/** `span` minus every interval in `cuts` (cuts may overlap and be unsorted). */
export function subtractAll(span: Interval, cuts: Interval[]): Interval[] {
  let out: Interval[] = [span];
  for (const c of cuts) {
    out = out.flatMap((s) => {
      if (c.end <= s.start || c.start >= s.end) return [s];
      const parts: Interval[] = [];
      if (c.start > s.start) parts.push({ start: s.start, end: c.start });
      if (c.end < s.end) parts.push({ start: c.end, end: s.end });
      return parts;
    });
  }
  return out;
}

function dayWindow(date: LocalDate, tz: string): Interval {
  return { start: zonedToUtc(date, DAY_START_H * 60, tz), end: zonedToUtc(addLocalDays(date, 1), 0, tz) };
}

function px(ms: number, window: Interval): number {
  return ((ms - window.start) / 3_600_000) * HOUR_PX;
}

/** Position items in one day column; overlapping items share the width in lanes. */
export function layoutDay(items: CalItem[], date: LocalDate, tz: string): PositionedItem[] {
  const w = dayWindow(date, tz);
  const visible = items
    .filter((i) => i.start < w.end && i.end > w.start)
    .sort((a, b) => a.start - b.start || b.end - a.end || a.key.localeCompare(b.key));
  const out: PositionedItem[] = [];
  let cluster: PositionedItem[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map((c) => c.lane + 1));
    for (const c of cluster) c.lanes = lanes;
    out.push(...cluster);
    cluster = [];
  };
  for (const i of visible) {
    if (i.start >= clusterEnd) {
      flush();
      clusterEnd = -Infinity;
    }
    const s = Math.max(i.start, w.start);
    const e = Math.min(i.end, w.end);
    const used = new Set(cluster.filter((c) => c.end > i.start).map((c) => c.lane));
    let lane = 0;
    while (used.has(lane)) lane++;
    cluster.push({ ...i, top: px(s, w) + 1, height: Math.max(14, px(e, w) - px(s, w) - 3), lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, i.end);
  }
  flush();
  return out;
}

/** Striped off-time bands inside the visible 6:00–24:00 window. */
export function offBands(off: Interval[], date: LocalDate, tz: string): { top: number; height: number }[] {
  const w = dayWindow(date, tz);
  return off
    .filter((o) => o.start < w.end && o.end > w.start)
    .map((o) => {
      const s = Math.max(o.start, w.start);
      const e = Math.min(o.end, w.end);
      return { top: px(s, w), height: px(e, w) - px(s, w) };
    });
}

export function nowLineTop(now: number, date: LocalDate, tz: string): number | null {
  const w = dayWindow(date, tz);
  return now >= w.start && now < w.end ? px(now, w) : null;
}

export function hourLabels(): { top: number; label: string }[] {
  const out: { top: number; label: string }[] = [];
  for (let h = DAY_START_H + 1; h < DAY_END_H; h++) {
    const ap = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    out.push({ top: (h - DAY_START_H) * HOUR_PX - 7, label: `${h12}${ap}` });
  }
  return out;
}

export type WorkRow = { taskId: string; name: string; plannedMinutes: number; neededMinutes: number; note: string };

const TIME_WORD = (hour: number) => (hour < 12 ? 'mornings' : hour < 17 ? 'afternoons' : 'evenings');

/** "This week's work": planned vs needed hours per task, with a short note (FR8.6). */
export function weekWork(
  blocks: ScheduleBlockRow[],
  tasks: TaskRow[],
  week: Interval,
  tz: string,
  now: number,
  actualByBlock: Map<string, number>,
): WorkRow[] {
  const rows: WorkRow[] = [];
  for (const t of tasks) {
    const mine = blocks.filter((b) => b.task_id === t.id && b.status !== 'moved' && Date.parse(b.start_at) >= week.start && Date.parse(b.start_at) < week.end);
    const deadlineInWeek = t.deadline_at && Date.parse(t.deadline_at) >= week.start && Date.parse(t.deadline_at) < week.end;
    if (!mine.length && !(t.status === 'open' && deadlineInWeek)) continue;
    const done = mine
      .filter((b) => b.status === 'done' || b.status === 'partial')
      .reduce((s, b) => s + (actualByBlock.get(b.id) ?? (Date.parse(b.end_at) - Date.parse(b.start_at)) / 60_000 / (b.status === 'partial' ? 2 : 1)), 0);
    const upcoming = mine
      .filter((b) => (b.status === 'planned' || b.status === 'active') && Date.parse(b.end_at) > now)
      .reduce((s, b) => s + (Date.parse(b.end_at) - Date.parse(b.start_at)) / 60_000, 0);
    const planned = Math.round(done + upcoming);
    const needed = Math.round(done + (t.status === 'open' ? t.remaining_minutes : 0));
    let note: string;
    if (t.deadline_at) {
      const deadline = Date.parse(t.deadline_at);
      const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][localParts(deadline, tz).weekday];
      const last = Math.max(0, ...mine.map((b) => Date.parse(b.end_at)));
      if (planned < needed) note = `Deadline ${day} · ${formatDuration(needed - planned)} doesn't fit yet`;
      else {
        const spare = Math.floor((deadline - last) / 86_400_000);
        note = spare >= 1 ? `Deadline ${day} · fits with ${spare} day${spare === 1 ? '' : 's'} spare` : `Deadline ${day} · fits`;
      }
    } else if (mine.length) {
      const days = new Set(mine.map((b) => localDateOf(Date.parse(b.start_at), tz).day)).size;
      const words = mine.map((b) => TIME_WORD(localParts(Date.parse(b.start_at), tz).hour));
      const most = [...new Set(words)].sort((a, b) => words.filter((w) => w === b).length - words.filter((w) => w === a).length)[0];
      note = `Spread over ${days} day${days === 1 ? '' : 's'}, mostly ${most}`;
    } else note = 'Not planned this week yet';
    rows.push({ taskId: t.id, name: t.title, plannedMinutes: planned, neededMinutes: Math.max(needed, planned), note });
  }
  return rows.sort((a, b) => b.neededMinutes - a.neededMinutes || a.name.localeCompare(b.name));
}

/** "Rules used" panel — the scheduler's actual rules for this user. */
export function rulesUsed(settings: UserSettings, hasLearnedStats: boolean): string[] {
  const rules = [
    'No work in off time or protected free time',
    `${settings.bufferMinutes}-min buffer between blocks`,
    `Max ${formatDuration(settings.dailyCapMinutes)} focused work per day`,
    'Earliest deadline first, then priority',
    'Skipped work is re-planned, never dropped',
  ];
  if (hasLearnedStats) rules.push('Prefers the hours you usually finish work');
  return rules;
}
