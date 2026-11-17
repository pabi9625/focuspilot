import { z } from 'zod';
import type { NewStat } from '../db/repo';
import type { CheckinRow, ScheduleBlockRow, StatsHourlyRow, TaskRow } from '../db/schema';
import { DAY, localParts } from '../time';

/** Learned values kept in profiles.settings.learning (not secret, small). */
export const Learning = z.object({
  /** actual ÷ planned per category (FR7.2) — pads future estimates. */
  estimateFactors: z.record(z.string(), z.object({ factor: z.number(), samples: z.number().int() })).default({}),
  skipReasons: z.array(z.object({ reason: z.string(), count: z.number().int() })).default([]),
  updatedAt: z.number().nullable().default(null),
});
export type Learning = z.infer<typeof Learning>;

export const LEARNING_WINDOW_DAYS = 60;
const FINISHED = new Set(['done', 'partial', 'skipped', 'no_response']);
const MIN_FACTOR_SAMPLES = 2;

const key = (s: string) => s.trim().toLowerCase();

/** Completion rate per category × weekday × hour of block start (FR7.2). Pure. */
export function computeHourlyStats(
  blocks: ScheduleBlockRow[],
  tasks: TaskRow[],
  tz: string,
  now: number,
  windowDays = LEARNING_WINDOW_DAYS,
): NewStat[] {
  const category = new Map(tasks.map((t) => [t.id, t.category]));
  const since = now - windowDays * DAY;
  const acc = new Map<string, { category: string; weekday: number; hour: number; planned: number; done: number; score: number }>();
  for (const b of blocks) {
    const start = Date.parse(b.start_at);
    if (!FINISHED.has(b.status) || Date.parse(b.end_at) > now || start < since) continue;
    const cat = category.get(b.task_id);
    if (!cat) continue;
    const p = localParts(start, tz);
    const k = `${key(cat)}|${p.weekday}|${p.hour}`;
    const row = acc.get(k) ?? { category: cat, weekday: p.weekday, hour: p.hour, planned: 0, done: 0, score: 0 };
    row.planned++;
    if (b.status === 'done') {
      row.done++;
      row.score += 1;
    } else if (b.status === 'partial') row.score += 0.5;
    acc.set(k, row);
  }
  return [...acc.values()]
    .sort((a, b) => a.category.localeCompare(b.category) || a.weekday - b.weekday || a.hour - b.hour)
    .map((r) => ({
      category: r.category,
      weekday: r.weekday,
      hour: r.hour,
      planned_count: r.planned,
      done_count: r.done,
      completion_rate: Math.round((r.score / r.planned) * 1000) / 1000,
    }));
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Actual ÷ estimated minutes per category, from finished tasks with logged actual time. Pure. */
export function estimateFactors(
  tasks: TaskRow[],
  blocks: ScheduleBlockRow[],
  checkins: CheckinRow[],
): Learning['estimateFactors'] {
  const blockTask = new Map(blocks.map((b) => [b.id, b.task_id]));
  // Latest done/partial answer per block.
  const perBlock = new Map<string, { at: number; minutes: number }>();
  for (const c of checkins) {
    if ((c.status !== 'done' && c.status !== 'partial') || c.actual_minutes === null) continue;
    const at = Date.parse(c.slot_at);
    const prev = perBlock.get(c.block_id);
    if (!prev || at > prev.at) perBlock.set(c.block_id, { at, minutes: c.actual_minutes });
  }
  const actualByTask = new Map<string, number>();
  for (const [blockId, v] of perBlock) {
    const taskId = blockTask.get(blockId);
    if (taskId) actualByTask.set(taskId, (actualByTask.get(taskId) ?? 0) + v.minutes);
  }
  const ratios = new Map<string, { label: string; values: number[] }>();
  for (const t of tasks) {
    const actual = actualByTask.get(t.id);
    if (t.status !== 'done' || !actual || t.est_minutes <= 0) continue;
    const r = ratios.get(key(t.category)) ?? { label: t.category, values: [] };
    r.values.push(actual / t.est_minutes);
    ratios.set(key(t.category), r);
  }
  const out: Learning['estimateFactors'] = {};
  for (const [k, r] of ratios) {
    if (r.values.length < MIN_FACTOR_SAMPLES) continue;
    out[k] = { factor: Math.round(Math.min(2.5, Math.max(0.5, median(r.values))) * 100) / 100, samples: r.values.length };
  }
  return out;
}

/** Most common reasons the user gave for skipping (last 30 days). Pure. */
export function skipReasons(checkins: CheckinRow[], now: number, days = 30): Learning['skipReasons'] {
  const counts = new Map<string, { reason: string; count: number }>();
  for (const c of checkins) {
    if (c.status !== 'not_doing' && c.status !== 'something_else') continue;
    if (Date.parse(c.slot_at) < now - days * DAY) continue;
    const note = c.note?.trim();
    if (!note) continue;
    const k = key(note).replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').slice(0, 60);
    if (!k) continue;
    const entry = counts.get(k) ?? { reason: note.slice(0, 60), count: 0 };
    entry.count++;
    counts.set(k, entry);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, 3);
}

/** Estimate padded by what we learned (FR7.2). Only pads up (≥ 1.1×), never shrinks the user's estimate. */
export function paddedEstimate(
  minutes: number,
  category: string,
  learning: Learning | null,
  /** Factors the user applied from weekly insights (lower-cased category → factor). */
  pads: Record<string, number> = {},
): { minutes: number; factor: number | null } {
  const f = learning?.estimateFactors[key(category)];
  const learned = f && f.samples >= MIN_FACTOR_SAMPLES && f.factor >= 1.1 ? f.factor : null;
  const chosen = pads[key(category)] ?? null;
  const factor = Math.max(learned ?? 0, chosen ?? 0);
  if (factor < 1.1) return { minutes, factor: null };
  return { minutes: Math.round((minutes * factor) / 5) * 5, factor };
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Compact lines for the agent prompt (FR7.4). */
export function learnedSummary(learning: Learning | null, stats: StatsHourlyRow[], maxChars = 900): string {
  const lines: string[] = [];
  const byCat = new Map<string, StatsHourlyRow[]>();
  for (const s of stats) if (s.planned_count >= 3) byCat.set(s.category, [...(byCat.get(s.category) ?? []), s]);
  for (const [cat, rows] of byCat) {
    const sorted = [...rows].sort((a, b) => b.completion_rate - a.completion_rate);
    const best = sorted.slice(0, 2).map((r) => `${WEEKDAYS[r.weekday]} ${r.hour}:00 (${Math.round(r.completion_rate * 100)}%)`);
    const worst = sorted.at(-1);
    let line = `- ${cat}: best ${best.join(', ')}`;
    if (worst && worst.completion_rate < 0.5) line += `; weak ${WEEKDAYS[worst.weekday]} ${worst.hour}:00 (${Math.round(worst.completion_rate * 100)}%)`;
    lines.push(line);
  }
  for (const [cat, f] of Object.entries(learning?.estimateFactors ?? {})) {
    if (f.factor >= 1.1 || f.factor <= 0.9) lines.push(`- ${cat} tasks take about ${f.factor}× the estimate`);
  }
  const reasons = learning?.skipReasons ?? [];
  if (reasons.length) lines.push(`- common skip reasons: ${reasons.map((r) => `"${r.reason}" (${r.count})`).join(', ')}`);
  let out = '';
  for (const l of lines) {
    if (out.length + l.length + 1 > maxChars) break;
    out += (out ? '\n' : '') + l;
  }
  return out || '- not enough check-ins yet';
}
