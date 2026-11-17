import { periodRange, type Range } from '../dashboard/metrics';
import type { CheckinRow, ProtectedBlockRow, ScheduleBlockRow, TaskRow } from '../db/schema';
import type { Learning } from '../learning/learn';
import { computeStats } from '../planning/stats';
import type { UserSettings } from '../planning/settings';
import { DAY, expandOccurrences, localDateKey, localDateOf, localParts, type LocalDate } from '../time';

/**
 * Deterministic facts about one week (FR8.4). Computed in code from check-ins; the insights model
 * only turns them into 3–5 bullets + optional suggestions. No calendar event titles are included.
 */

export type WeekFacts = {
  label: string;
  completionRate: number | null;
  previousCompletionRate: number | null;
  plannedHours: number;
  doneHours: number;
  blocks: { planned: number; done: number; partial: number; skipped: number; missed: number };
  restHours: number;
  freeTimeLabels: string[];
  days: { day: string; plannedHours: number; doneHours: number; rate: number | null }[];
  categories: { name: string; plannedHours: number; doneHours: number; rate: number | null; skipped: number }[];
  /** Last 4 weeks: completion by category × part of day (≥ 3 finished blocks). */
  timeOfDay: { category: string; part: string; rate: number; samples: number }[];
  estimateFactors: { category: string; factor: number; samples: number }[];
  skipReasons: { reason: string; count: number }[];
  settings: { dailyCapHours: number; bufferMinutes: number; preferences: string[] };
};

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const h1 = (min: number) => Math.round((min / 60) * 10) / 10;
const dayLabel = (d: LocalDate, weekday: number) => `${DOW[weekday]} ${d.day} ${MONTHS[d.month - 1]}`;

export function partOfDay(hour: number): string {
  if (hour >= 5 && hour < 12) return 'morning (5–12)';
  if (hour >= 12 && hour < 17) return 'afternoon (12–17)';
  if (hour >= 17 && hour < 22) return 'evening (17–22)';
  return 'late night (22–5)';
}

/** The Mon–Sun week an insight generated at `now` covers: this week from Sunday 18:00, else last week. */
export function insightWeek(now: number, tz: string): Range {
  const p = localParts(now, tz);
  return periodRange('week', now, tz, p.weekday === 0 && p.hour >= 18 ? 0 : -1);
}

export function weekFacts(
  input: {
    blocks: ScheduleBlockRow[];
    tasks: TaskRow[];
    checkins: CheckinRow[];
    protectedRows: ProtectedBlockRow[];
    learning: Learning | null;
    settings: Pick<UserSettings, 'dailyCapMinutes' | 'bufferMinutes' | 'hourPreferences'>;
  },
  week: Range,
  tz: string,
): WeekFacts {
  const { blocks, tasks, checkins, protectedRows } = input;
  const prev = { start: week.start - 7 * DAY, end: week.start };
  const cur = computeStats(blocks, checkins, protectedRows, week, tz);
  const before = computeStats(blocks, checkins, protectedRows, prev, tz);
  const catOf = new Map(tasks.map((t) => [t.id, t.category.trim()]));

  // Weeks run Mon–Sun, so day i has weekday (i + 1) % 7.
  const days = week.days.map((d, i) => {
    const key = localDateKey(d);
    const dayBlocks = blocks.filter((b) => localDateKey(localDateOf(Date.parse(b.start_at), tz)) === key);
    const s = computeStats(dayBlocks, checkins, [], week, tz);
    return { day: dayLabel(d, (i + 1) % 7), plannedHours: h1(s.focusMinutesPlanned), doneHours: h1(s.focusMinutesDone), rate: s.completionRate };
  });

  const inWeek = blocks.filter((b) => Date.parse(b.start_at) >= week.start && Date.parse(b.start_at) < week.end);
  const catNames = [...new Set(inWeek.map((b) => catOf.get(b.task_id)).filter((c): c is string => !!c))];
  const categories = catNames
    .map((name) => {
      const rows = inWeek.filter((b) => catOf.get(b.task_id)?.toLowerCase() === name.toLowerCase());
      const s = computeStats(rows, checkins, [], week, tz);
      return {
        name,
        plannedHours: h1(s.focusMinutesPlanned),
        doneHours: h1(s.focusMinutesDone),
        rate: s.completionRate,
        skipped: s.blocksSkipped + s.blocksMissed,
      };
    })
    .sort((a, b) => b.plannedHours - a.plannedHours);

  // Completion by part of day over the last 4 weeks (finished blocks only).
  const since = week.end - 28 * DAY;
  const buckets = new Map<string, { category: string; part: string; score: number; n: number }>();
  for (const b of blocks) {
    const start = Date.parse(b.start_at);
    if (start < since || start >= week.end) continue;
    const score = b.status === 'done' ? 1 : b.status === 'partial' ? 0.5 : b.status === 'skipped' || b.status === 'no_response' ? 0 : null;
    const category = catOf.get(b.task_id);
    if (score === null || !category) continue;
    const part = partOfDay(localParts(start, tz).hour);
    const k = `${category.toLowerCase()}|${part}`;
    const cell = buckets.get(k) ?? { category, part, score: 0, n: 0 };
    cell.score += score;
    cell.n++;
    buckets.set(k, cell);
  }
  const timeOfDay = [...buckets.values()]
    .filter((c) => c.n >= 3)
    .map((c) => ({ category: c.category, part: c.part, rate: Math.round((c.score / c.n) * 100) / 100, samples: c.n }))
    .sort((a, b) => a.category.localeCompare(b.category) || b.rate - a.rate);

  const freeTimeLabels = [
    ...new Set(
      protectedRows
        .filter((p) => p.type === 'free_time' && expandOccurrences({ start: Date.parse(p.start_at), end: Date.parse(p.end_at) }, p.rrule, tz, week).length)
        .map((p) => p.label ?? 'Free time'),
    ),
  ];

  const first = week.days[0]!;
  const last = week.days[week.days.length - 1]!;
  return {
    label: `${dayLabel(first, 1)} – ${dayLabel(last, 0)} ${last.year}`,
    completionRate: cur.completionRate,
    previousCompletionRate: before.completionRate,
    plannedHours: h1(cur.focusMinutesPlanned),
    doneHours: h1(cur.focusMinutesDone),
    blocks: { planned: cur.blocksPlanned, done: cur.blocksDone, partial: cur.blocksPartial, skipped: cur.blocksSkipped, missed: cur.blocksMissed },
    restHours: h1(cur.restMinutesHonored),
    freeTimeLabels,
    days,
    categories,
    timeOfDay,
    estimateFactors: Object.entries(input.learning?.estimateFactors ?? {})
      .filter(([, f]) => f.samples >= 2)
      .map(([category, f]) => ({ category, factor: Math.round(f.factor * 100) / 100, samples: f.samples })),
    skipReasons: input.learning?.skipReasons ?? [],
    settings: {
      dailyCapHours: h1(input.settings.dailyCapMinutes),
      bufferMinutes: input.settings.bufferMinutes,
      preferences: input.settings.hourPreferences.map((p) => p.label),
    },
  };
}

const pct = (r: number | null) => (r === null ? 'n/a' : `${Math.round(r * 100)}%`);

/** Compact plain-text facts for the insights prompt. */
export function factsText(f: WeekFacts): string {
  const lines = [
    `Week: ${f.label}`,
    `Completion: ${pct(f.completionRate)} (previous week ${pct(f.previousCompletionRate)}). Focus hours done ${f.doneHours}h of ${f.plannedHours}h planned.`,
    `Blocks: ${f.blocks.planned} planned, ${f.blocks.done} done, ${f.blocks.partial} partly, ${f.blocks.skipped} skipped (re-planned), ${f.blocks.missed} no reply.`,
    `Free time honored: ${f.restHours}h${f.freeTimeLabels.length ? ` (${f.freeTimeLabels.join(', ')})` : ''}.`,
    'Per day (planned → done, completion):',
    ...f.days.map((d) => `- ${d.day}: ${d.plannedHours}h → ${d.doneHours}h, ${pct(d.rate)}`),
    'Per category (planned → done, completion, skipped):',
    ...(f.categories.length ? f.categories.map((c) => `- ${c.name}: ${c.plannedHours}h → ${c.doneHours}h, ${pct(c.rate)}, ${c.skipped} skipped`) : ['- none']),
    'Completion by part of day, last 4 weeks:',
    ...(f.timeOfDay.length ? f.timeOfDay.map((t) => `- ${t.category}, ${t.part}: ${pct(t.rate)} of ${t.samples} blocks`) : ['- not enough data yet']),
    `Actual ÷ estimated time: ${f.estimateFactors.length ? f.estimateFactors.map((e) => `${e.category} ×${e.factor} (${e.samples} tasks)`).join(', ') : 'not enough data'}.`,
    `Common skip reasons: ${f.skipReasons.length ? f.skipReasons.map((s) => `"${s.reason}" ×${s.count}`).join(', ') : 'none recorded'}.`,
    `Current settings: daily focus cap ${f.settings.dailyCapHours}h, ${f.settings.bufferMinutes} min buffer between blocks.`,
    `Preferences already applied: ${f.settings.preferences.length ? f.settings.preferences.join('; ') : 'none'}.`,
  ];
  return lines.join('\n');
}
