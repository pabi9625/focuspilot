import type { NewRule } from '../db/repo';
import type { AvailabilityRuleRow } from '../db/schema';
import { formatHHMM, parseHHMM } from '../time';

/** The hours form used by onboarding and Settings (FR6.1). Local "HH:MM" times. */
export type HoursForm = {
  wake: string;
  sleep: string;
  /** 0 = Sunday … 6 = Saturday */
  workDays: number[];
  workStart: string | null;
  workEnd: string | null;
  deepWork: 'morning' | 'afternoon' | 'evening' | null;
};

export const DEFAULT_HOURS: HoursForm = {
  wake: '06:30',
  sleep: '23:30',
  workDays: [1, 2, 3, 4, 5],
  workStart: '09:00',
  workEnd: '17:00',
  deepWork: 'morning',
};

export const HOURS_KINDS: AvailabilityRuleRow['kind'][] = ['off', 'work', 'deep_work'];

const hhmm = (v: string) => formatHHMM(parseHHMM(v) % 1440);

/** Deep-work preference → a daily soft window inside waking hours. */
function deepWindow(pref: NonNullable<HoursForm['deepWork']>, wake: number, sleep: number): [number, number] | null {
  const awakeEnd = sleep > wake ? sleep : 1440;
  const ranges: Record<typeof pref, [number, number]> = {
    morning: [wake, 12 * 60],
    afternoon: [13 * 60, 17 * 60],
    evening: [18 * 60, awakeEnd],
  };
  const [s, e] = ranges[pref];
  const start = Math.max(s, wake);
  const end = Math.min(e, awakeEnd);
  return end - start >= 30 ? [start, end] : null;
}

/** Form → rules for kinds off / work / deep_work (replaces those kinds). */
export function hoursToRules(form: HoursForm): NewRule[] {
  const wake = parseHHMM(form.wake);
  const sleep = parseHHMM(form.sleep);
  if (wake === sleep) throw new Error('Wake and sleep times must differ.');
  const rules: NewRule[] = [];
  for (let d = 0; d < 7; d++) {
    rules.push({ weekday: d, start_time: hhmm(form.sleep), end_time: hhmm(form.wake), kind: 'off' });
  }
  if (form.workStart && form.workEnd) {
    if (parseHHMM(form.workEnd) <= parseHHMM(form.workStart)) throw new Error('Work hours must end after they start.');
    for (const d of [...new Set(form.workDays)].sort()) {
      rules.push({ weekday: d, start_time: hhmm(form.workStart), end_time: hhmm(form.workEnd), kind: 'work' });
    }
  }
  if (form.deepWork) {
    const w = deepWindow(form.deepWork, wake, sleep);
    if (w) {
      // A window that runs to midnight ends at 23:59 (rules are within one day).
      const end = formatHHMM(Math.min(w[1], 1439));
      for (let d = 0; d < 7; d++) rules.push({ weekday: d, start_time: formatHHMM(w[0]), end_time: end, kind: 'deep_work' });
    }
  }
  return rules;
}

function mostCommon<T>(values: T[]): T | undefined {
  const counts = new Map<string, { v: T; n: number }>();
  for (const v of values) {
    const k = JSON.stringify(v);
    counts.set(k, { v, n: (counts.get(k)?.n ?? 0) + 1 });
  }
  return [...counts.values()].sort((a, b) => b.n - a.n)[0]?.v;
}

/** Rules → form (most common values; weekend exceptions set by chat stay in the DB). */
export function rulesToHours(rules: AvailabilityRuleRow[], deepWork: HoursForm['deepWork']): HoursForm {
  const off = rules.filter((r) => r.kind === 'off');
  const work = rules.filter((r) => r.kind === 'work');
  const sleepWake = mostCommon(off.map((r) => [hhmm(r.start_time), hhmm(r.end_time)] as const));
  const workTimes = mostCommon(work.map((r) => [hhmm(r.start_time), hhmm(r.end_time)] as const));
  return {
    wake: sleepWake?.[1] ?? DEFAULT_HOURS.wake,
    sleep: sleepWake?.[0] ?? DEFAULT_HOURS.sleep,
    workDays: work.length ? [...new Set(work.map((r) => r.weekday))].sort() : [],
    workStart: workTimes?.[0] ?? null,
    workEnd: workTimes?.[1] ?? null,
    deepWork,
  };
}
