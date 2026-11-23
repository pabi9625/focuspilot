import {
  addLocalDays,
  ceilToMinutes,
  DAY,
  expandOccurrences,
  localDateKey,
  localDateOf,
  localParts,
  MINUTE,
  parseHHMM,
  weekdayOf,
  zonedToUtc,
  type Interval,
  type LocalDate,
} from '../time';
import {
  DEFAULT_SCHEDULER_SETTINGS,
  type ExistingBlock,
  type HourPreference,
  type HourStat,
  type Ms,
  type PlacedBlock,
  type ScheduleInput,
  type ScheduleResult,
  type SchedulerSettings,
  type SchedulerTask,
  type TimeOfDay,
  type Unscheduled,
  type WindowKind,
} from './types';

// ---------------------------------------------------------------------------
// Scoring weights (soft preferences). Hard rules are never traded for score.
// ---------------------------------------------------------------------------
const W_DAY = -0.75; // per local day later — bias toward getting work done sooner
const W_TIME_OF_DAY = 3;
const W_WINDOW = 2;
const W_DEEP_WORK = 2;
const W_STATS = 4; // × (completionRate − 0.5)
const W_LENGTH = 1; // × len / maxChunk — prefer full chunks over fragments
/** Applied insight preferences: "avoid" outweighs every other soft signal (and ~2 weeks of delay). */
const W_PREF_AVOID = -12;
const W_PREF_PREFER = 3;

const OCCUPYING: ExistingBlock['status'][] = ['planned', 'active', 'done', 'partial'];
const COMMITTED: ExistingBlock['status'][] = ['planned', 'active'];

const WORK_RE = /\b(intern(ship)?|work|job|office|client)\b/i;
const STUDY_RE = /\b(study|studies|learn(ing)?|course|exam|class|revision|revise|read(ing)?|homework|lecture)\b/i;

/** Which soft availability window a task belongs to, from its category. */
export function windowKindForTask(task: Pick<SchedulerTask, 'category' | 'priority'>): WindowKind | null {
  if (WORK_RE.test(task.category)) return 'work';
  if (STUDY_RE.test(task.category)) return 'study';
  return null;
}

type Labeled = Interval & { label: string | null };

/** Does an insight hour preference cover this category at this local weekday/hour? */
export function hourPreferenceMatches(pref: HourPreference, category: string, weekday: number, hour: number): boolean {
  if (pref.category !== null && pref.category.trim().toLowerCase() !== category.trim().toLowerCase()) return false;
  const wraps = pref.toHour <= pref.fromHour;
  const inHours = wraps ? hour >= pref.fromHour || hour < pref.toHour : hour >= pref.fromHour && hour < pref.toHour;
  if (!inHours) return false;
  // A wrapped window belongs to the day it starts on ("Fri 22–02" covers Sat 01:00).
  const day = wraps && hour < pref.toHour ? (weekday + 6) % 7 : weekday;
  return pref.weekdays === null || pref.weekdays.includes(day);
}

function timeOfDay(minuteOfDay: number): TimeOfDay | null {
  if (minuteOfDay >= 5 * 60 && minuteOfDay < 12 * 60) return 'morning';
  if (minuteOfDay >= 12 * 60 && minuteOfDay < 17 * 60) return 'afternoon';
  if (minuteOfDay >= 17 * 60) return 'evening';
  return null;
}

/** Subtract `cut` from a sorted, non-overlapping interval list. */
function subtract(free: Interval[], cut: Interval): Interval[] {
  if (cut.end <= cut.start) return free;
  const out: Interval[] = [];
  for (const f of free) {
    if (cut.end <= f.start || cut.start >= f.end) {
      out.push(f);
      continue;
    }
    if (cut.start > f.start) out.push({ start: f.start, end: cut.start });
    if (cut.end < f.end) out.push({ start: cut.end, end: f.end });
  }
  return out;
}

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;

function formatWhen(ms: Ms, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(
    new Date(ms),
  );
}

function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h && m) return `${h}h ${m}m`;
  return h ? `${h}h` : `${m} min`;
}

/** Expand weekly local rules of one kind into UTC intervals overlapping [from, to]. */
export function expandWeeklyRules(
  allRules: ScheduleInput['rules'],
  kind: string,
  tz: string,
  from: Ms,
  to: Ms,
): Interval[] {
  const rules = allRules.filter((r) => r.kind === kind);
  if (!rules.length) return [];
  const out: Interval[] = [];
  const first = addLocalDays(localDateOf(from, tz), -1);
  const last = localDateOf(to, tz);
  for (let date: LocalDate = first; localDateKey(date) <= localDateKey(last); date = addLocalDays(date, 1)) {
    const wd = weekdayOf(date);
    for (const r of rules) {
      if (r.weekday !== wd) continue;
      const s = parseHHMM(r.start);
      let e = parseHHMM(r.end);
      if (e <= s) e += 1440; // crosses midnight
      const interval = { start: zonedToUtc(date, s, tz), end: zonedToUtc(date, e, tz) };
      if (interval.end > from && interval.start < to) out.push(interval);
    }
  }
  return out;
}

export function schedule(input: ScheduleInput): ScheduleResult {
  const s: SchedulerSettings = { ...DEFAULT_SCHEDULER_SETTINGS, ...input.settings };
  const tz = input.timezone;
  const grid = s.gridMinutes;
  const buffer = s.bufferMinutes * MINUTE;
  const horizonStart = ceilToMinutes(input.now, grid);
  const horizonEnd = input.now + input.horizonDays * DAY;
  const tasksById = new Map(input.tasks.map((t) => [t.id, t]));
  const warnings: string[] = [];

  // ---- Hard exclusions --------------------------------------------------
  const lookback = input.now - 2 * DAY;
  const hard: Labeled[] = [
    ...expandWeeklyRules(input.rules, 'off', tz, lookback, horizonEnd).map((i) => ({ ...i, label: 'off time' })),
    ...input.protectedBlocks.flatMap((p) =>
      expandOccurrences(p, p.rrule, tz, { start: lookback, end: horizonEnd }).map((i) => ({
        ...i,
        label: p.label ?? (p.type === 'free_time' ? 'free time' : p.type === 'other' ? 'busy time' : 'off time'),
      })),
    ),
  ];
  if (input.offUntil && input.offUntil > input.now) hard.push({ start: input.now, end: input.offUntil, label: 'off mode' });

  // ---- Existing blocks: keep or replace ----------------------------------
  const keptBlockIds: string[] = [];
  const removedBlockIds: string[] = [];
  const replaceTasks = new Set<string>(input.taskIds ?? input.tasks.map((t) => t.id));
  const kept: ExistingBlock[] = [];
  const sortedExisting = [...input.existingBlocks]
    .filter((b) => b.status !== 'moved')
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const busyLabeled = input.busy.map((e) => ({ ...e, label: e.label ?? 'a calendar event' }));
  // Clashes with off/free time or a busy calendar event (e.g. a meeting added later) move the block.
  const hardHit = (b: ExistingBlock) =>
    b.start >= input.now ? (hard.find((h) => overlaps(b, h)) ?? busyLabeled.find((e) => overlaps(b, e))) : undefined;
  const replaceable = (b: ExistingBlock) => b.createdBy === 'ai' && b.status === 'planned' && b.start >= input.now;
  /** Time already taken by kept blocks: a re-placeable AI block never stays on top of one. */
  const taken: Interval[] = [];
  // Blocks the scheduler can't move (yours, in progress, done, past) go first so AI blocks yield to them.
  for (const b of sortedExisting.filter((x) => !replaceable(x))) {
    kept.push(b);
    keptBlockIds.push(b.id);
    if (OCCUPYING.includes(b.status)) taken.push(b);
    const hit = hardHit(b);
    if (hit) {
      const title = tasksById.get(b.taskId)?.title ?? 'A block';
      warnings.push(`"${title}" at ${formatWhen(b.start, tz)} overlaps ${hit.label}.`);
    }
  }
  for (const b of sortedExisting.filter(replaceable)) {
    const clash = hardHit(b) ?? taken.find((t) => overlaps(b, t));
    if (input.taskIds === undefined || input.taskIds.includes(b.taskId) || clash) {
      removedBlockIds.push(b.id);
      replaceTasks.add(b.taskId);
      continue;
    }
    kept.push(b);
    keptBlockIds.push(b.id);
    taken.push(b);
  }

  // ---- Free time ---------------------------------------------------------
  let free: Interval[] = horizonStart < horizonEnd ? [{ start: horizonStart, end: horizonEnd }] : [];
  for (const h of hard) free = subtract(free, h);
  const obstacles: Labeled[] = []; // for "buffer after X" reasons
  for (const b of input.busy) {
    free = subtract(free, { start: b.start - buffer, end: b.end + buffer });
    obstacles.push({ start: b.start, end: b.end, label: b.label });
  }
  for (const b of kept) {
    if (!OCCUPYING.includes(b.status) || b.end <= input.now) continue;
    free = subtract(free, { start: b.start - buffer, end: b.end + buffer });
    obstacles.push({ start: b.start, end: b.end, label: tasksById.get(b.taskId)?.title ?? null });
  }

  // ---- Daily load (for the cap) -------------------------------------------
  const dayKey = (ms: Ms) => localDateKey(localDateOf(ms, tz));
  const load = new Map<string, number>();
  for (const b of kept) {
    if (!OCCUPYING.includes(b.status)) continue;
    load.set(dayKey(b.start), (load.get(dayKey(b.start)) ?? 0) + (b.end - b.start) / MINUTE);
  }

  // ---- Committed minutes per task ------------------------------------------
  const committed = new Map<string, number>();
  for (const b of kept) {
    if (!COMMITTED.includes(b.status) || b.end <= input.now) continue;
    committed.set(b.taskId, (committed.get(b.taskId) ?? 0) + (b.end - b.start) / MINUTE);
  }

  // ---- Soft windows & stats ------------------------------------------------
  const windows: Record<WindowKind, Interval[]> = {
    work: expandWeeklyRules(input.rules, 'work', tz, horizonStart, horizonEnd),
    study: expandWeeklyRules(input.rules, 'study', tz, horizonStart, horizonEnd),
    deep_work: expandWeeklyRules(input.rules, 'deep_work', tz, horizonStart, horizonEnd),
  };
  const inWindow = (kind: WindowKind, ms: Ms) => windows[kind].some((w) => ms >= w.start && ms < w.end);
  const prefs = input.hourPreferences ?? [];
  const statsByKey = new Map<string, HourStat>();
  for (const st of input.stats) statsByKey.set(`${st.category.toLowerCase()}|${st.weekday}|${st.hour}`, st);
  const todayIndex = Math.floor(Date.UTC(...dateTuple(localDateOf(input.now, tz))) / DAY);

  // ---- Order: earliest deadline first, then priority ------------------------
  const order = input.tasks
    .filter((t) => replaceTasks.has(t.id))
    .map((t) => ({ task: t, toPlace: Math.max(0, t.remainingMinutes - (committed.get(t.id) ?? 0)) }))
    .filter((x) => x.toPlace > 0)
    .sort(
      (a, b) =>
        (a.task.deadline ?? Infinity) - (b.task.deadline ?? Infinity) ||
        a.task.priority - b.task.priority ||
        a.task.createdAt - b.task.createdAt ||
        a.task.id.localeCompare(b.task.id),
    );

  const placed: PlacedBlock[] = [];
  const unscheduled: Unscheduled[] = [];

  for (const { task, toPlace } of order) {
    let rem = toPlace;
    const minChunk = task.splittable ? task.minChunkMinutes : rem;
    const kind = windowKindForTask(task);
    const limit = Math.min(task.deadline ?? Infinity, horizonEnd);
    let capLimited = false;

    while (rem > 0) {
      let target: number;
      let minLen: number;
      if (!task.splittable) {
        target = rem;
        minLen = rem;
      } else {
        if (rem <= s.maxChunkMinutes) target = rem;
        else if (rem - s.maxChunkMinutes < minChunk) target = rem - minChunk;
        else target = s.maxChunkMinutes;
        minLen = Math.min(minChunk, rem);
      }

      let best: { start: Ms; len: number; score: number } | null = null;
      const earliest = task.notBefore ? ceilToMinutes(task.notBefore, grid) : 0;
      for (const f of free) {
        const end = Math.min(f.end, limit);
        for (let st = ceilToMinutes(Math.max(f.start, earliest), grid); st + minLen * MINUTE <= end; st += grid * MINUTE) {
          let len = Math.min(target, Math.floor((end - st) / MINUTE / grid) * grid);
          const capLeft = s.dailyCapMinutes - (load.get(dayKey(st)) ?? 0);
          if (capLeft < len) {
            capLimited = true;
            len = Math.floor(capLeft / grid) * grid;
          }
          if (task.splittable && rem - len > 0 && rem - len < minChunk) len = rem - minChunk;
          if (len < minLen || len <= 0) continue;

          const score = scoreSlot(st, len);
          if (!best || score > best.score + 1e-9) best = { start: st, len, score };
        }
      }
      if (!best) break;

      const block = { start: best.start, end: best.start + best.len * MINUTE };
      placed.push({ taskId: task.id, ...block, reasons: reasonsFor(task, block) });
      free = subtract(free, { start: block.start - buffer, end: block.end + buffer });
      obstacles.push({ ...block, label: task.title });
      load.set(dayKey(block.start), (load.get(dayKey(block.start)) ?? 0) + best.len);
      rem -= best.len;
    }

    if (rem > 0) {
      const cause: Unscheduled['cause'] = task.deadline !== null && task.deadline <= horizonEnd ? 'deadline' : 'horizon';
      unscheduled.push({
        taskId: task.id,
        title: task.title,
        missingMinutes: rem,
        cause,
        suggestions: suggestionsFor(task, cause, capLimited),
      });
    }

    // ---- helpers bound to this task ----
    function scoreSlot(st: Ms, len: number): number {
      const p = localParts(st, tz);
      const dayIdx = Math.floor(Date.UTC(p.year, p.month - 1, p.day) / DAY) - todayIndex;
      let score = W_DAY * dayIdx + (W_LENGTH * len) / s.maxChunkMinutes;
      if (task.preferredTime && timeOfDay(p.hour * 60 + p.minute) === task.preferredTime) score += W_TIME_OF_DAY;
      if (kind && inWindow(kind, st)) score += W_WINDOW;
      if (task.priority <= 2 && inWindow('deep_work', st)) score += W_DEEP_WORK;
      const stat = statFor(st);
      if (stat) score += W_STATS * (stat.completionRate - 0.5);
      for (const pref of prefsAt(st)) score += pref.effect === 'avoid' ? W_PREF_AVOID : W_PREF_PREFER;
      return score;
    }

    function prefsAt(st: Ms): HourPreference[] {
      if (!prefs.length) return [];
      const p = localParts(st, tz);
      return prefs.filter((pref) => hourPreferenceMatches(pref, task.category, p.weekday, p.hour));
    }

    function statFor(st: Ms): HourStat | undefined {
      const p = localParts(st, tz);
      const stat = statsByKey.get(`${task.category.toLowerCase()}|${p.weekday}|${p.hour}`);
      return stat && stat.plannedCount >= s.minStatSamples ? stat : undefined;
    }

    function reasonsFor(t: SchedulerTask, block: Interval): string[] {
      const reasons: string[] = [];
      if (t.replanNote) reasons.push(t.replanNote);
      if (t.deadline !== null) reasons.push(`Deadline ${formatWhen(t.deadline, tz)} — earliest deadline goes first`);
      let soft = false;
      if (kind && inWindow(kind, block.start)) {
        reasons.push(kind === 'work' ? 'During your work hours' : 'Inside your study hours');
        soft = true;
      }
      if (t.priority <= 2 && inWindow('deep_work', block.start)) {
        reasons.push('In your deep-work hours');
        soft = true;
      }
      const p = localParts(block.start, tz);
      if (t.preferredTime && timeOfDay(p.hour * 60 + p.minute) === t.preferredTime) {
        reasons.push(`You prefer ${t.preferredTime}s for this`);
        soft = true;
      }
      const stat = statFor(block.start);
      if (stat && stat.completionRate > 0.5) {
        reasons.push(`Good hour for ${t.category}: ${Math.round(stat.completionRate * 100)}% done here before`);
        soft = true;
      }
      for (const pref of prefsAt(block.start)) {
        reasons.push(pref.effect === 'prefer' ? `You chose: ${pref.label}` : `No better free slot, so this breaks “${pref.label}”`);
        soft ||= pref.effect === 'prefer';
      }
      const before = obstacles.find((o) => o.label && o.end + buffer === block.start);
      if (before && buffer > 0) reasons.push(`${s.bufferMinutes} min buffer after ${before.label}`);
      if (!soft) reasons.push('First free slot that fits');
      if (reasons.length < 2) reasons.push(`Within your ${formatMinutes(s.dailyCapMinutes)} daily focus cap`);
      return reasons.slice(0, 4);
    }

    function suggestionsFor(t: SchedulerTask, cause: Unscheduled['cause'], cap: boolean): string[] {
      const out: string[] = [];
      if (!t.splittable) out.push(`Allow "${t.title}" to be split into chunks`);
      if (cause === 'deadline') out.push(`Move the deadline for "${t.title}" later`);
      // Lower-priority work already occupying time before the deadline.
      const until = t.deadline ?? horizonEnd;
      const minutesByTask = new Map<string, number>();
      const occupying = [
        ...placed.map((b) => ({ taskId: b.taskId, start: b.start, end: b.end })),
        ...kept.filter((b) => COMMITTED.includes(b.status) && b.end > input.now),
      ];
      for (const b of occupying) {
        if (b.taskId === t.id || b.start >= until) continue;
        const other = tasksById.get(b.taskId);
        if (!other || other.priority <= t.priority) continue;
        minutesByTask.set(b.taskId, (minutesByTask.get(b.taskId) ?? 0) + (Math.min(b.end, until) - b.start) / MINUTE);
      }
      const drop = [...minutesByTask.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      if (drop) {
        const other = tasksById.get(drop[0])!;
        const when = t.deadline !== null ? ` before ${formatWhen(t.deadline, tz)}` : '';
        out.push(`Drop or postpone "${other.title}" (${formatMinutes(drop[1])}${when})`);
      }
      if (cap) out.push(`Raise your daily focus cap (now ${formatMinutes(s.dailyCapMinutes)})`);
      if (cause === 'horizon') out.push(`Plan further ahead than ${input.horizonDays} days`);
      return out.slice(0, 3);
    }
  }

  placed.sort((a, b) => a.start - b.start || a.taskId.localeCompare(b.taskId));
  return { blocks: placed, keptBlockIds, removedBlockIds, unscheduled, warnings };
}

function dateTuple(d: LocalDate): [number, number, number] {
  return [d.year, d.month - 1, d.day];
}
